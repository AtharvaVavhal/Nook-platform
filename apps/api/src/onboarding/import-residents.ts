// Controlled onboarding of existing residents from CSV. Every write goes through the ordinary HTTP API as a signed-in
// OWNER, so authorization, validation, tenant scoping and booking rules are the application's own. Nothing here writes
// to the database, and nothing here creates invoices, payments, deposits or balances.
import { createHash } from 'node:crypto';

export const COLUMNS = [
  'external_ref',
  'first_name',
  'last_name',
  'phone',
  'email',
  'gender',
  'date_of_birth',
  'emergency_contact_name',
  'emergency_contact_phone',
  'property_code',
  'room',
  'bed',
  'monthly_rent',
  'admission_date',
  'check_in_date',
  'booking_end_date',
  'opening_balance',
  'deposit_held',
  'notes',
] as const;
type Column = (typeof COLUMNS)[number];
const REQUIRED: Column[] = [
  'first_name',
  'last_name',
  'phone',
  'property_code',
  'room',
  'bed',
  'monthly_rent',
  'admission_date',
  'booking_end_date',
  'opening_balance',
];
export const MAX_ROWS = 500;

export interface Problem {
  line: number;
  field: string;
  message: string;
}
export interface Row {
  line: number;
  externalRef: string;
  firstName: string;
  lastName: string;
  phone: string;
  optional: Record<string, string>;
  propertyCode: string;
  room: string;
  bed: string;
  monthlyRent: string;
  admissionDate: string;
  checkInDate: string;
  endDate: string;
  openingBalance: string;
  depositHeld: string;
  notes: string;
}

/** RFC 4180 records: quoted fields, doubled quotes, CRLF or LF, optional byte-order mark. */
export function parseCsv(text: string): string[][] {
  const input = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (input[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      record.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i += 1;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += c;
  }
  if (quoted) throw new Error('the file ends inside a quoted field');
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** Same accepted spellings as the application's resident phone rule (resident-auth/phone.ts). */
export function normalizeIndianMobile(value: string): string | null {
  let digits = value.replace(/[\s().-]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

const isDate = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  !Number.isNaN(Date.parse(v)) &&
  new Date(v).toISOString().startsWith(v);
const isMoney = (v: string) => /^\d{1,8}(\.\d{1,2})?$/.test(v);
const key = (...parts: string[]) => parts.map((p) => p.trim().toLowerCase()).join('|');
export const bedKey = (property: string, room: string, bed: string) => key(property, room, bed);

/** Offline checks: columns, formats, and duplicates inside the file. `today` is the Asia/Kolkata date. */
export function validateFile(text: string, today: string): { rows: Row[]; problems: Problem[] } {
  const problems: Problem[] = [];
  const rows: Row[] = [];
  let records: string[][];
  try {
    records = parseCsv(text);
  } catch (error) {
    return { rows, problems: [{ line: 0, field: 'file', message: (error as Error).message }] };
  }
  const header = (records[0] ?? []).map((h) => h.trim().toLowerCase());
  for (const column of COLUMNS)
    if (!header.includes(column))
      problems.push({ line: 1, field: column, message: 'column missing' });
  for (const [i, h] of header.entries())
    if (!(COLUMNS as readonly string[]).includes(h) || header.indexOf(h) !== i)
      problems.push({ line: 1, field: h || '(blank)', message: 'unknown or repeated column' });
  if (problems.length) return { rows, problems };
  const body = records.slice(1).map((r, i) => ({ r, line: i + 2 }));
  const used = body.filter(({ r }) => r.some((v) => v.trim() !== ''));
  if (!used.length)
    return { rows, problems: [{ line: 0, field: 'file', message: 'no data rows' }] };
  if (used.length > MAX_ROWS)
    return {
      rows,
      problems: [{ line: 0, field: 'file', message: `more than ${MAX_ROWS} rows` }],
    };

  const seen = new Map<string, number>();
  const once = (kind: string, value: string, line: number, field: string) => {
    if (!value) return;
    const k = `${kind}:${value}`;
    const first = seen.get(k);
    if (first === undefined) seen.set(k, line);
    else problems.push({ line, field, message: `same ${kind} as line ${first}` });
  };

  for (const { r, line } of used) {
    const bad = (field: string, message: string) => problems.push({ line, field, message });
    if (r.length !== header.length) {
      bad('row', `expected ${header.length} fields, found ${r.length}`);
      continue;
    }
    const v = Object.fromEntries(header.map((h, i) => [h, r[i]!.trim()])) as Record<Column, string>;
    for (const column of REQUIRED) if (!v[column]) bad(column, 'required');
    for (const [column, value] of Object.entries(v)) {
      if (value.length > 500) bad(column, 'longer than 500 characters');
      // A spreadsheet would execute these if the report or an export were opened in it.
      if (/^[=+@\t]/.test(value) && !column.endsWith('phone'))
        bad(column, 'must not start with =, + or @');
    }
    const phone = v.phone ? normalizeIndianMobile(v.phone) : null;
    if (v.phone && !phone) bad('phone', 'not a valid Indian mobile number');
    if (v.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) bad('email', 'not an e-mail');
    for (const column of [
      'date_of_birth',
      'admission_date',
      'check_in_date',
      'booking_end_date',
    ] as const)
      if (v[column] && !isDate(v[column])) bad(column, 'use YYYY-MM-DD');
    const checkInDate = v.check_in_date || v.admission_date;
    if (isDate(checkInDate) && isDate(v.admission_date) && isDate(v.booking_end_date)) {
      if (checkInDate < v.admission_date) bad('check_in_date', 'before the admission date');
      if (checkInDate > today) bad('check_in_date', 'in the future; add this resident later');
      if (v.booking_end_date <= checkInDate) bad('booking_end_date', 'not after the check-in date');
      if (v.booking_end_date <= today) bad('booking_end_date', 'booking has already ended');
    }
    if (v.monthly_rent && (!isMoney(v.monthly_rent) || Number(v.monthly_rent) <= 0))
      bad('monthly_rent', 'a positive amount without commas or symbols');
    // Balances are never inferred: blank is an error, 0 must be written.
    if (v.opening_balance && !isMoney(v.opening_balance))
      bad('opening_balance', 'an amount of 0 or more without commas or symbols');
    if (v.deposit_held && !isMoney(v.deposit_held))
      bad('deposit_held', 'an amount of 0 or more without commas or symbols');

    once('phone number', phone ?? '', line, 'phone');
    once('external reference', v.external_ref.toLowerCase(), line, 'external_ref');
    if (v.property_code && v.room && v.bed)
      once('bed', bedKey(v.property_code, v.room, v.bed), line, 'bed');

    const optional: Record<string, string> = {};
    for (const [column, field] of [
      ['email', 'email'],
      ['gender', 'gender'],
      ['date_of_birth', 'dateOfBirth'],
      ['emergency_contact_name', 'emergencyContactName'],
      ['emergency_contact_phone', 'emergencyContactPhone'],
    ] as const)
      if (v[column]) optional[field] = v[column];
    rows.push({
      line,
      externalRef: v.external_ref,
      firstName: v.first_name,
      lastName: v.last_name,
      phone: phone ?? '',
      optional,
      propertyCode: v.property_code,
      room: v.room,
      bed: v.bed,
      monthlyRent: v.monthly_rent,
      admissionDate: v.admission_date,
      checkInDate,
      endDate: v.booking_end_date,
      openingBalance: v.opening_balance,
      depositHeld: v.deposit_held,
      notes: v.notes,
    });
  }
  return { rows, problems };
}

export interface Existing {
  /** bedKey -> bed id, only for beds that are in service. */
  beds: Map<string, string>;
  /** "start|end" -> ids of beds free for that period. */
  free: Map<string, Set<string>>;
  phones: Set<string>;
  names: Set<string>;
}
export type Step = 'resident' | 'booking' | 'admission' | 'admitted' | 'checkin';
export type Journal = Map<number, Partial<Record<Step, string>>>;

export function checkAgainstHostel(rows: Row[], existing: Existing, journal: Journal) {
  const problems: Problem[] = [];
  const warnings: Problem[] = [];
  for (const row of rows) {
    if (journal.has(row.line)) continue; // already (partly) written by this import
    const bed = existing.beds.get(bedKey(row.propertyCode, row.room, row.bed));
    if (!bed) problems.push({ line: row.line, field: 'bed', message: 'no such in-service bed' });
    else if (!existing.free.get(`${row.checkInDate}|${row.endDate}`)?.has(bed))
      problems.push({ line: row.line, field: 'bed', message: 'already booked or occupied' });
    if (existing.phones.has(row.phone))
      problems.push({
        line: row.line,
        field: 'phone',
        message: 'a resident already has this number',
      });
    else if (existing.names.has(key(row.firstName, row.lastName)))
      warnings.push({
        line: row.line,
        field: 'first_name',
        message: 'a resident has the same name',
      });
  }
  return { problems, warnings };
}
export const nameKey = (first: string, last: string) => key(first, last);

export const planId = (fileText: string, api: string, organizationId: string) =>
  createHash('sha256').update(`${api}\n${organizationId}\n${fileText}`).digest('hex').slice(0, 16);

export function summarize(rows: Row[]) {
  const sum = (pick: (r: Row) => string) =>
    (rows.reduce((total, r) => total + Math.round(Number(pick(r) || 0) * 100), 0) / 100).toFixed(2);
  return {
    residents: rows.length,
    monthlyRentTotal: sum((r) => r.monthlyRent),
    openingBalanceTotal: sum((r) => r.openingBalance),
    withOpeningBalance: rows.filter((r) => Number(r.openingBalance) > 0).length,
    depositHeldTotal: sum((r) => r.depositHeld),
  };
}

/** Quoted CSV that a spreadsheet will not execute. A plain +91 number is left as written. */
export function toCsv(records: string[][]): string {
  const cell = (value: string) => {
    const safe = /^[=+\-@\t\r]/.test(value) && !/^\+\d+$/.test(value) ? `'${value}` : value;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return records.map((record) => `${record.map(cell).join(',')}\n`).join('');
}

/** Money Nook cannot store at cut-over, per resident, for the hostel's own record. */
export const balancesOutsideNook = (rows: Row[]): string[][] => [
  ['line', 'external_ref', 'name', 'phone', 'room', 'bed', 'opening_balance', 'deposit_held'],
  ...rows
    .filter((r) => Number(r.openingBalance) > 0 || Number(r.depositHeld) > 0)
    .map((r) => [
      String(r.line),
      r.externalRef,
      `${r.firstName} ${r.lastName}`,
      r.phone,
      r.room,
      r.bed,
      r.openingBalance,
      r.depositHeld || '0',
    ]),
];

export type Call = (method: string, path: string, body?: unknown) => Promise<unknown>;
const idOf = (value: unknown) => {
  const id = (value as { id?: unknown } | null)?.id;
  if (typeof id !== 'string') throw new Error('the server answer had no id');
  return id;
};

/** One resident at a time; every completed step is recorded before the next, so a re-run resumes instead of repeating. */
export async function commitRows(
  rows: Row[],
  beds: Existing['beds'],
  call: Call,
  journal: Journal,
  record: (line: number, step: Step, id: string) => void,
): Promise<{
  imported: number;
  skipped: number;
  failed: { line: number; message: string } | null;
}> {
  let imported = 0;
  let skipped = 0;
  for (const row of rows) {
    const done = { ...journal.get(row.line) };
    if (done.checkin) {
      skipped += 1;
      continue;
    }
    const step = async (name: Step, run: () => Promise<string>) => {
      if (done[name]) return done[name]!;
      const id = await run();
      done[name] = id;
      journal.set(row.line, { ...done });
      record(row.line, name, id);
      return id;
    };
    try {
      const bedId = beds.get(bedKey(row.propertyCode, row.room, row.bed))!;
      const residentId = await step('resident', async () => {
        const created = await call('POST', '/residents', {
          firstName: row.firstName,
          lastName: row.lastName,
          phone: row.phone,
          ...row.optional,
        });
        return idOf(created);
      });
      const bookingId = await step('booking', async () => {
        const created = await call('POST', '/bookings', {
          residentId,
          bedId,
          startDate: row.checkInDate < row.admissionDate ? row.checkInDate : row.admissionDate,
          endDate: row.endDate,
          monthlyPrice: Number(row.monthlyRent),
          notes: row.notes || undefined,
        });
        return idOf(created);
      });
      const admissionId = await step('admission', async () => {
        const created = await call('POST', '/admissions', {
          bookingId,
          admissionDate: row.admissionDate,
        });
        return idOf(created);
      });
      await step('admitted', async () => {
        await call('PUT', `/admissions/${admissionId}`, { status: 'ADMITTED' });
        return admissionId;
      });
      await step('checkin', async () => {
        const created = await call('POST', '/check-ins', {
          admissionId,
          checkInAt: `${row.checkInDate}T00:00:00+05:30`,
        });
        return idOf(created);
      });
      imported += 1;
    } catch (error) {
      return { imported, skipped, failed: { line: row.line, message: (error as Error).message } };
    }
  }
  return { imported, skipped, failed: null };
}
