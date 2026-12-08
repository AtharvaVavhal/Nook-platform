#!/usr/bin/env node
// Bulk financial setup for residents already in Nook. Reads the prefilled sheet, checks every row against the live
// booking, and (only with `apply`) saves it through the same API calls as the staff form. It never creates an invoice
// or a rent payment.
//
//   node scripts/ops/financial-setup-import.mjs plan  --file sheet.csv --out /private/dir --organization-id ID
//   node scripts/ops/financial-setup-import.mjs apply --file sheet.csv --out /private/dir --organization-id ID \
//        --confirm-plan PLAN --authorize-billing [--only BOOKING_ID]
//
// Sign in with --session-file, or NOOK_IMPORT_EMAIL and NOOK_IMPORT_PASSWORD. Plain `plan` writes nothing to Nook.
import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ApiClient,
  cents,
  csv,
  digest,
  money,
  parseCsv,
  todayIst,
} from './existing-resident-onboarding.mjs';
import { atomicPrivateWrite, privateRead } from './onboard-existing-residents.mjs';

export const IDENTITY = ['booking_id', 'resident_id', 'resident_name', 'floor', 'room', 'bed'];
const AMOUNTS = ['monthly_rent', 'deposit_required', 'deposit_held', 'opening_dues'];
export const FILL = [
  ...AMOUNTS,
  'opening_balance_date',
  'dues_reference',
  'first_billing_month',
  'rent_due_day',
  'no_rent_collected_from_first_month',
];
export const COLUMNS = [...IDENTITY, ...FILL];
const REQUIRED = [
  ...AMOUNTS,
  'opening_balance_date',
  'first_billing_month',
  'no_rent_collected_from_first_month',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

// Spreadsheet programs rewrite what was typed, so the common rewrites are accepted.
function month(value) {
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value;
  const named = /^([a-z]{3})[a-z]*[ -](\d{2}|\d{4})$/i.exec(value);
  const index = named ? MONTHS.indexOf(named[1].toLowerCase()) : -1;
  if (index < 0) return null;
  const year = named[2].length === 2 ? `20${named[2]}` : named[2];
  return `${year}-${String(index + 1).padStart(2, '0')}`;
}
function date(value) {
  const indian = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value);
  const iso = indian
    ? `${indian[3]}-${indian[2].padStart(2, '0')}-${indian[1].padStart(2, '0')}`
    : value;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
    !Number.isNaN(Date.parse(iso)) &&
    new Date(iso).toISOString().slice(0, 10) === iso
    ? iso
    : null;
}

/** Checks one filled row. A blank required value leaves the resident pending; it is never read as zero. */
export function checkRow(row, today = todayIst()) {
  const missing = REQUIRED.filter((name) => !row[name]);
  const problems = [];
  const amount = {};
  for (const name of AMOUNTS) {
    if (!row[name]) continue;
    try {
      amount[name] = money(cents(row[name], 9999999999n));
    } catch (error) {
      problems.push(`${name}: ${error.message}`);
    }
  }
  if (amount.monthly_rent === '0.00') problems.push('monthly_rent: must be more than zero');
  if (
    amount.deposit_held &&
    amount.deposit_required &&
    cents(amount.deposit_held) > cents(amount.deposit_required)
  )
    problems.push('deposit_held: more than deposit_required');
  const first = row.first_billing_month ? month(row.first_billing_month) : null;
  const latest = `${Number(today.slice(0, 4)) + 1}${today.slice(4, 7)}`;
  if (row.first_billing_month && !first) problems.push('first_billing_month: use YYYY-MM');
  else if (first && (first < today.slice(0, 7) || first > latest))
    problems.push('first_billing_month: this month or one in the next 12 months');
  const asOf = row.opening_balance_date ? date(row.opening_balance_date) : null;
  if (row.opening_balance_date && !asOf)
    problems.push('opening_balance_date: use YYYY-MM-DD or DD-MM-YYYY');
  else if (asOf && asOf > today) problems.push('opening_balance_date: is in the future');
  else if (asOf && first && asOf >= `${first}-01`)
    problems.push('opening_balance_date: must be before the first billing month starts');
  const day = row.rent_due_day ? Number(row.rent_due_day) : 5;
  if (!/^\d{0,2}$/.test(row.rent_due_day) || day < 1 || day > 28)
    problems.push('rent_due_day: a day from 1 to 28, or blank for the 5th');
  const confirmed = row.no_rent_collected_from_first_month.toUpperCase();
  if (confirmed && confirmed !== 'YES')
    problems.push(
      'no_rent_collected_from_first_month: only YES allows import; leave blank if unsure',
    );
  if (amount.opening_dues && amount.opening_dues !== '0.00' && row.dues_reference.length < 3)
    problems.push('dues_reference: required when opening_dues is more than zero');
  if (row.dues_reference.length > 500) problems.push('dues_reference: over 500 characters');

  if (problems.length) return { state: 'INVALID', reason: problems.join('; ') };
  if (missing.length) return { state: 'INCOMPLETE', reason: `blank: ${missing.join(', ')}` };
  return {
    state: 'FILLED',
    request: {
      monthlyRent: amount.monthly_rent,
      billingFromMonth: first,
      rentDueDay: day,
      depositRequired: amount.deposit_required,
      openingCollected: amount.deposit_held,
      openingDeducted: '0.00',
      openingRefunded: '0.00',
      openingHeld: amount.deposit_held,
      outstandingRent: amount.opening_dues,
      historicalArrearsVerified: true,
      arrearsReference: row.dues_reference,
      rentBalanceAsOf: asOf,
      authorizeBilling: true,
    },
  };
}

export function readSheet(text) {
  const [header, ...records] = parseCsv(text);
  if (!header || header.join(',') !== COLUMNS.join(','))
    throw new Error(`The header must be exactly: ${COLUMNS.join(',')}`);
  const rows = records
    .filter((record) => record.some((value) => value.trim()))
    .map((record, index) => {
      if (record.length !== COLUMNS.length)
        throw new Error(`Row ${index + 2} has the wrong number of columns`);
      return Object.fromEntries(COLUMNS.map((name, i) => [name, record[i].trim()]));
    });
  for (const name of ['booking_id', 'resident_id']) {
    const seen = new Set();
    for (const row of rows) {
      if (!UUID.test(row[name])) throw new Error(`Every row needs a valid ${name}`);
      const id = row[name].toLowerCase();
      if (seen.has(id)) throw new Error(`The same ${name} appears twice: ${row[name]}`);
      seen.add(id);
    }
  }
  return rows;
}

const plain = (value) =>
  String(value ?? '')
    .replace(/^'/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
const same = (a, b) => cents(a) === cents(b);

/** Read-only: decides what, if anything, may be written for one row. */
export async function inspectRow(api, row, checked, current) {
  if (checked.state !== 'FILLED') return checked;
  const stop = (state, reason) => ({ state, reason });
  let booking;
  try {
    booking = await api.get(`/bookings/${row.booking_id}`);
  } catch (error) {
    if (error.status === 404) return stop('MISMATCH', 'booking not found in this organization');
    throw error;
  }
  if (
    booking.residentId !== row.resident_id ||
    plain(`${booking.resident?.firstName} ${booking.resident?.lastName}`) !==
      plain(row.resident_name)
  )
    return stop('MISMATCH', 'resident does not match this booking');
  // The sheet shows where the resident is now, which differs from the booked bed after a transfer.
  const where = current?.get(row.booking_id);
  if (
    plain(where ? where.roomLabel : booking.bed?.room?.label) !== plain(row.room) ||
    plain(where ? where.bedLabel : booking.bed?.label) !== plain(row.bed)
  )
    return stop('MISMATCH', 'room or bed has changed since the sheet was made');
  if (booking.status !== 'CONFIRMED') return stop('MISMATCH', 'booking is not confirmed');

  const wanted = checked.request;
  if (!booking.financialSetupPending) {
    const saved = { rentDueDay: 5, ...booking.financialSetup };
    // Deduction and refund totals may come from the ledger, so compare what the sheet states.
    const unchanged = [
      'monthlyRent',
      'billingFromMonth',
      'rentDueDay',
      'depositRequired',
      'openingHeld',
      'outstandingRent',
      'arrearsReference',
      'rentBalanceAsOf',
    ].every((key) => saved[key] === wanted[key]);
    return unchanged
      ? stop('ALREADY_DONE', 'saved earlier with the same values')
      : stop('CONFLICT', 'already set up with different values');
  }

  const { deposit } = await api.get(`/bookings/${row.booking_id}/deposit`);
  const moved =
    deposit &&
    [deposit.collectedAmount, deposit.deductedAmount, deposit.refundedAmount].some(
      (value) => cents(value) !== 0n,
    );
  if (moved) {
    if (
      !same(deposit.requiredAmount, wanted.depositRequired) ||
      !same(deposit.heldBalance, wanted.openingHeld)
    )
      return stop('CONFLICT', 'a different deposit is already recorded');
    return {
      state: 'READY',
      reason: 'deposit already recorded; setup only',
      request: {
        ...wanted,
        openingCollected: deposit.collectedAmount,
        openingDeducted: deposit.deductedAmount,
        openingRefunded: deposit.refundedAmount,
      },
      recordDeposit: false,
    };
  }
  return {
    state: 'READY',
    reason: '',
    request: wanted,
    recordDeposit: true,
    entries: deposit?.transactions?.length ?? 0,
  };
}

/** Current beds by booking. An API without the tracker answers 404; the booked bed is then used. */
async function currentBeds(api) {
  try {
    const beds = new Map();
    for (let page = 1; ; page += 1) {
      const data = await api.get(`/residents/financial-setup?page=${page}&limit=100`);
      for (const item of data?.items ?? []) beds.set(item.bookingId, item);
      if (!data?.totalPages || page >= data.totalPages) return beds;
    }
  } catch (error) {
    if ([400, 404].includes(error.status)) return new Map();
    throw error;
  }
}

export async function makePlan(api, context, rows, today = todayIst()) {
  const items = [];
  const current = await currentBeds(api);
  for (const row of rows)
    items.push({ row, ...(await inspectRow(api, row, checkRow(row, today), current)) });
  const ready = items.filter((item) => item.state === 'READY');
  return {
    items,
    blocked: items.filter((item) => ['INVALID', 'MISMATCH', 'CONFLICT'].includes(item.state)),
    id: digest({
      api: context.api,
      organization: context.organizationId,
      ready: ready.map((item) => [item.row.booking_id, item.request, item.recordDeposit]),
    }).slice(0, 24),
  };
}

export async function applyPlan(api, plan, only) {
  if (plan.blocked.length) throw new Error('Fix every INVALID, MISMATCH and CONFLICT row first');
  const ready = plan.items.filter(
    (item) => item.state === 'READY' && (!only || item.row.booking_id === only),
  );
  if (only && ready.length !== 1) throw new Error('--only does not name a READY booking');
  api.allowWrites = true;
  const done = [];
  try {
    for (const item of ready) {
      const id = item.row.booking_id;
      if (item.recordDeposit) {
        const deposit = await api.write('PUT', `/bookings/${id}/deposit`, {
          requiredAmount: item.request.depositRequired,
        });
        const held = item.request.openingHeld;
        if (held !== '0.00')
          await api.write(
            'POST',
            `/deposits/${deposit.id}/opening-balance`,
            {
              collectedAmount: held,
              deductedAmount: '0.00',
              refundedAmount: '0.00',
              heldBalance: held,
              effectiveDate: item.request.rentBalanceAsOf,
            },
            { 'Idempotency-Key': `financial-setup:${deposit.id}:${item.entries}` },
          );
      }
      await api.write('PUT', `/bookings/${id}/financial-setup`, item.request);
      done.push(id);
    }
  } catch (error) {
    throw new Error(
      `${error.message}. ${done.length} resident(s) were saved before this. Run plan again; saved rows are not repeated.`,
    );
  } finally {
    api.allowWrites = false;
  }
  return done;
}

const report = (plan) =>
  csv([
    [...IDENTITY, 'state', 'reason'],
    ...plan.items.map((item) => [
      ...IDENTITY.map((name) => item.row[name]),
      item.state,
      item.reason,
    ]),
  ]);

async function main() {
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      file: { type: 'string' },
      out: { type: 'string' },
      api: { type: 'string', default: 'https://api.trynook.in/api/v1' },
      origin: { type: 'string', default: 'https://app.trynook.in' },
      'session-file': { type: 'string' },
      'organization-id': { type: 'string' },
      'confirm-plan': { type: 'string' },
      'authorize-billing': { type: 'boolean', default: false },
      only: { type: 'string' },
    },
  });
  const mode = positionals[0];
  if (!['plan', 'apply'].includes(mode) || !args.file || !args.out || !args['organization-id'])
    throw new Error('Use: plan|apply --file sheet.csv --out DIR --organization-id ID');
  if (mode === 'apply' && (!args['confirm-plan'] || !args['authorize-billing']))
    throw new Error('apply needs --confirm-plan from a dry run and --authorize-billing');
  const rows = readSheet(readFileSync(resolve(args.file), 'utf8'));
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const stat = lstatSync(out);
  if (!stat.isDirectory() || stat.mode & 0o077)
    throw new Error('--out must be a private mode-700 directory');

  let cookie = '';
  let credentials;
  if (args['session-file']) {
    const session = JSON.parse(privateRead(resolve(args['session-file'])));
    if (session.api !== args.api || session.origin !== args.origin)
      throw new Error('The session file is for a different API or portal');
    cookie = session.cookie;
  } else {
    const { NOOK_IMPORT_EMAIL: email, NOOK_IMPORT_PASSWORD: password } = process.env;
    if (!email || !password)
      throw new Error('Provide --session-file or NOOK_IMPORT_EMAIL and NOOK_IMPORT_PASSWORD');
    credentials = { email, password };
  }
  const api = new ApiClient({ api: args.api, origin: args.origin, cookie });
  try {
    const context = await api.context(credentials);
    if (context.organizationId !== args['organization-id'])
      throw new Error('Signed in to a different organization; nothing was read or written');
    const plan = await makePlan(api, context, rows);
    atomicPrivateWrite(join(out, 'financial-plan.csv'), report(plan));
    const counts = {};
    for (const item of plan.items) counts[item.state] = (counts[item.state] ?? 0) + 1;
    console.log(`Organization: ${context.organizationName}`);
    console.log(`Rows: ${plan.items.length} ${JSON.stringify(counts)}`);
    console.log(`Details: ${join(out, 'financial-plan.csv')}`);
    if (mode === 'plan') {
      console.log(`DRY RUN, nothing written. Plan: ${plan.id}`);
      if (plan.blocked.length) process.exitCode = 2;
      return;
    }
    if (args['confirm-plan'] !== plan.id)
      throw new Error('The sheet or the records changed since the dry run; run plan again');
    const done = await applyPlan(api, plan, args.only);
    console.log(`Saved financial setup for ${done.length} resident(s). No invoice was created.`);
  } finally {
    if (credentials && api.cookies.size)
      await api.request('POST', '/auth/logout', {}).catch(() => {});
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((error) => {
    console.error(`STOP: ${error.message}`);
    process.exitCode = 2;
  });
