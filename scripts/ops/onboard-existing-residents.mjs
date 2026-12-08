#!/usr/bin/env node
// Operational client only. Does not deploy or change the API.
import {
  constants,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  ApiClient,
  RELEASE,
  applyPlan,
  csv,
  digest,
  inventory,
  inventoryExports,
  makePlan,
  stateFor,
  validateCsv,
} from './existing-resident-onboarding.mjs';

const HELP = `Nook existing-resident onboarding (API contract ${RELEASE})

  node scripts/ops/onboard-existing-residents.mjs validate --file residents.csv
  node scripts/ops/onboard-existing-residents.mjs inventory --out /private/import [--session-file /secure/session.json]
  node scripts/ops/onboard-existing-residents.mjs plan --file residents.csv --out /private/import
  node scripts/ops/onboard-existing-residents.mjs apply --file residents.csv --out /private/import --confirm-plan ID --pilot REF
  node scripts/ops/onboard-existing-residents.mjs apply --file residents.csv --out /private/import --confirm-plan ID --remaining --approve-pilot REF

Modes: --operational-only admits with unknown financial values; --financial-update --billing-from-month YYYY-MM --authorize-billing applies verified finance to the same journal IDs. Positive arrears need --acknowledge-external-rent and an external-ledger reference in notes.
Default is a dry-run plan. No production resident is imported without apply and exact plan approval.
Authentication: NOOK_IMPORT_EMAIL + NOOK_IMPORT_PASSWORD, or a private --session-file.
Session JSON: {"api":"https://api.trynook.in/api/v1","origin":"https://app.trynook.in","cookie":"nook_session=..."}
Nonzero outstanding rent requires --acknowledge-external-rent; it is NEVER written to Nook.
Preserve the same --out directory across pilot, remaining residents and retries.
Options: --api URL --origin ORIGIN --organization-id UUID --expected-inventory 2,9,39,131 --help
`;

export function atomicPrivateWrite(path, text) {
  const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  const fd = openSync(
    temporary,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temporary, path);
  const directory = openSync(dirname(path), constants.O_RDONLY);
  try {
    fsyncSync(directory);
  } finally {
    closeSync(directory);
  }
}
export function privateRead(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.mode & 0o077)
      throw new Error(`${path} must be a regular mode-600 private file`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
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
      'expected-inventory': { type: 'string', default: '2,9,39,131' },
      'confirm-plan': { type: 'string' },
      pilot: { type: 'string' },
      remaining: { type: 'boolean', default: false },
      'approve-pilot': { type: 'string' },
      'acknowledge-external-rent': { type: 'boolean', default: false },
      'operational-only': { type: 'boolean', default: false },
      'financial-update': { type: 'boolean', default: false },
      'billing-from-month': { type: 'string' },
      'authorize-billing': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (args.help) {
    console.log(HELP);
    return;
  }
  const mode = positionals[0] ?? 'plan';
  if (positionals.length > 1 || !['validate', 'inventory', 'plan', 'apply'].includes(mode))
    throw new Error('Choose validate, inventory, plan or apply; see --help');
  let rows;
  if (mode !== 'inventory') {
    if (!args.file) throw new Error('--file is required');
    const parsed = validateCsv(readFileSync(resolve(args.file), 'utf8'), undefined, {
      operationalOnly: args['operational-only'],
      financialUpdate: args['financial-update'],
      billingFromMonth: args['billing-from-month'],
      authorizeBilling: args['authorize-billing'],
    });
    if (parsed.problems.length) {
      for (const p of parsed.problems) console.error(`line ${p.line}: ${p.field}: ${p.message}`);
      process.exitCode = 2;
      return;
    }
    rows = parsed.rows;
    if (mode === 'validate') {
      console.log(
        `VALID: ${rows.length} resident row(s); ${parsed.skippedRows} blank resident bed row(s) skipped; no network requests made`,
      );
      return;
    }
  }
  if (!args.out) throw new Error('--out is required for private plans and durable retry state');
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true, mode: 0o700 });
  const outStat = lstatSync(out);
  if (!outStat.isDirectory() || outStat.isSymbolicLink() || outStat.mode & 0o077)
    throw new Error('--out must be a real private mode-700 directory');
  const write = (name, value) =>
    atomicPrivateWrite(
      join(out, name),
      typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n',
    );
  const expected = args['expected-inventory'].split(',').map(Number);
  if (expected.length !== 4 || expected.some((v) => !Number.isInteger(v) || v < 0))
    throw new Error('--expected-inventory needs properties,floors,rooms,active-beds counts');
  let cookie = '',
    credentials;
  if (args['session-file']) {
    const session = JSON.parse(privateRead(resolve(args['session-file'])));
    if (
      session.api !== args.api ||
      session.origin !== args.origin ||
      typeof session.cookie !== 'string' ||
      !session.cookie.includes('nook_session=')
    )
      throw new Error(
        'Session file must name this exact API/origin and contain a Nook session cookie',
      );
    cookie = session.cookie;
  } else {
    if (!process.env.NOOK_IMPORT_EMAIL || !process.env.NOOK_IMPORT_PASSWORD)
      throw new Error(
        'Provide --session-file or NOOK_IMPORT_EMAIL and NOOK_IMPORT_PASSWORD; no credentials belong in command arguments',
      );
    credentials = {
      email: process.env.NOOK_IMPORT_EMAIL,
      password: process.env.NOOK_IMPORT_PASSWORD,
    };
  }
  const lock = join(tmpdir(), `nook-onboarding-${digest(args.api).slice(0, 24)}.lock`);
  let lockFd;
  try {
    lockFd = openSync(
      lock,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600,
    );
  } catch {
    throw new Error(
      `Another importer may be running. Inspect ${lock} and its PID before removing a stale lock; never run concurrent importers`,
    );
  }
  writeSync(lockFd, String(process.pid));
  closeSync(lockFd);
  const releaseLock = () => rmSync(lock, { force: true });
  process.once('exit', releaseLock);
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
  const api = new ApiClient({ api: args.api, origin: args.origin, cookie });
  try {
    const context = await api.context(credentials);
    if (args['organization-id'] && context.organizationId !== args['organization-id'])
      throw new Error(
        'Authenticated organization differs from --organization-id; no inventory or resident operations performed',
      );
    if (mode === 'inventory') {
      const inv = await inventory(api, expected);
      const exports = await inventoryExports(api, inv);
      // Never replace a filled resident template during a later inventory refresh.
      for (const property of exports.properties) {
        try {
          readFileSync(join(out, property.file));
          throw new Error(
            `Resident template ${property.file} already exists; use a fresh --out directory to preserve completed work`,
          );
        } catch (e) {
          if (e.code !== 'ENOENT') throw e;
        }
      }
      write('inventory.json', {
        release: RELEASE,
        at: exports.fetchedAt,
        context,
        ...inv,
        templates: exports.properties,
        availability: exports.availability,
      });
      for (const [name, content] of Object.entries(exports.files)) write(name, content);
      console.log(
        `Inventory verified: ${inv.counts.join('/')} properties/floors/rooms/active beds; ${exports.availability.availableBeds} available bed rows; exports in ${out}`,
      );
      return;
    }
    let state;
    try {
      state = JSON.parse(privateRead(join(out, 'journal.json')));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      state = stateFor(context);
    }
    const plan = await makePlan({ api, context, rows, state, expectedInventory: expected });
    write(`plan-${plan.id}.json`, plan);
    for (const kind of ['problems', 'warnings'])
      write(
        `${kind}.csv`,
        csv([['line', 'field', 'message'], ...plan[kind].map((p) => [p.line, p.field, p.message])]),
      );
    write(
      'preview.csv',
      csv([
        [
          'external_ref',
          'name',
          'phone',
          'property',
          'floor',
          'room',
          'bed',
          'bed_id',
          'monthly_rent',
          'joining_date',
          'check_in_date',
          'deposit_required',
          'opening_deposit_held',
          'unsupported_outstanding_rent',
          'status',
        ],
        ...plan.rows.map((r) => [
          r.external_ref,
          `${r.first_name} ${r.last_name}`,
          r.phone,
          r.property_code,
          r.floorLabel,
          r.room,
          r.bed,
          r.bedId,
          r.monthly_rent,
          r.joining_date,
          r.check_in_date,
          r.deposit_required,
          r.opening_deposit_held,
          r.outstanding_rent,
          state.entries[r.external_ref]?.complete ? 'already completed' : 'awaiting approval',
        ]),
      ]),
    );
    write(
      'unsupported-rent-balances.csv',
      csv([
        ['external_ref', 'amount', 'as_of', 'status'],
        ...plan.rows
          .filter((r) => r.operationalOnly || r.outstanding_rent !== '0.00')
          .map((r) => [
            r.external_ref,
            r.outstanding_rent,
            r.rent_balance_as_of,
            r.operationalOnly
              ? 'UNRESOLVED: financial information pending'
              : 'EXTERNAL: not written to the rent ledger',
          ]),
      ]),
    );
    console.log(
      `Target: ${context.organizationName}; inventory ${plan.inventoryCounts.join('/')}; plan ${plan.id}; errors ${plan.problems.length}; warnings ${plan.warnings.length}`,
    );
    console.log(JSON.stringify(plan.totals));
    if (plan.problems.length) {
      process.exitCode = 2;
      return;
    }
    if (mode === 'plan') {
      console.log(
        `DRY RUN: no resident, booking, admission, check-in or money writes. Review ${out}/preview.csv`,
      );
      return;
    }
    const result = await applyPlan({
      api,
      plan,
      context,
      state,
      save: (s) => write('journal.json', s),
      confirmPlan: args['confirm-plan'],
      pilot: args.pilot,
      remaining: args.remaining,
      approvePilot: args['approve-pilot'],
      acknowledgeExternalRent: args['acknowledge-external-rent'],
    });
    write(`result-${plan.id}.json`, { at: new Date().toISOString(), ...result });
    // Write portal provisioning results
    if (result.portalResults?.length) {
      write(
        'portal-results.csv',
        csv([
          ['external_ref', 'name', 'phone', 'portal_status', 'account_id', 'error'],
          ...result.portalResults.map((r) => [
            r.external_ref,
            `${r.first_name} ${r.last_name}`,
            r.phone,
            r.status || (r.success ? 'PROVISIONED' : 'FAILED'),
            r.accountId || '',
            r.error || '',
          ]),
        ]),
      );
    }
    console.log(
      `Imported ${result.imported.length}; already complete ${result.skipped.length}; stopped ${result.stopped ? result.stopped.externalRef : 'none'}`,
    );
    if (result.portalResults) {
      const portalOk = result.portalResults.filter(
        (r) => r.success && r.status !== 'FAILED',
      ).length;
      const portalFailed = result.portalResults.filter(
        (r) => !r.success || r.status === 'FAILED',
      ).length;
      const portalSkipped = result.portalResults.filter(
        (r) => r.status === 'SKIPPED_ACTIVE',
      ).length;
      const portalSuspended = result.portalResults.filter((r) => r.status === 'SUSPENDED').length;
      console.log(
        `Portal: provisioned ${portalOk}; skipped active ${portalSkipped}; suspended ${portalSuspended}; failed ${portalFailed}`,
      );
    }
    if (result.stopped) {
      console.error(result.stopped.message);
      process.exitCode = 1;
    }
    if (
      result.portalResults &&
      result.portalResults.some((r) => !r.success || r.status === 'FAILED')
    ) {
      process.exitCode = 1;
    }
  } finally {
    // A supplied browser session belongs to its owner; only sign out a session created by this invocation.
    if (credentials && api.cookies.size)
      await api.request('POST', '/auth/logout', {}).catch(() => {});
    releaseLock();
    process.removeListener('exit', releaseLock);
  }
}
if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e) => {
    console.error(`STOP: ${e.message}`);
    process.exitCode = 2;
  });
