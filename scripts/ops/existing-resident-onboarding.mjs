// API-only onboarding for release 40ee0d8. No SQL, inventory writes, invoices or cash collections.
import { createHash } from 'node:crypto';

export const RELEASE = 'operational-onboarding-v1';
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
  'floor',
  'room',
  'bed',
  'bed_id',
  'monthly_rent',
  'joining_date',
  'check_in_date',
  'booking_end_date',
  'deposit_required',
  'opening_deposit_collected',
  'opening_deposit_deducted',
  'opening_deposit_refunded',
  'opening_deposit_held',
  'deposit_effective_date',
  'deposit_collection_date',
  'deposit_reason',
  'outstanding_rent',
  'rent_balance_as_of',
  'notes',
];
const REQUIRED = [
  'external_ref',
  'first_name',
  'last_name',
  'phone',
  'property_code',
  'room',
  'bed',
  'monthly_rent',
  'joining_date',
  'booking_end_date',
  'deposit_required',
  'opening_deposit_collected',
  'opening_deposit_deducted',
  'opening_deposit_refunded',
  'opening_deposit_held',
  'outstanding_rent',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const digest = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
export const todayIst = (now = new Date()) =>
  new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
export const istInstant = (date) => `${date}T00:00:00+05:30`;
const availabilityPath = (start, end) =>
  `/bookings/beds/available?startDate=${encodeURIComponent(istInstant(start))}${end ? `&endDate=${encodeURIComponent(istInstant(end))}` : ''}`;
const key = (...parts) => parts.map((x) => String(x).trim().toLowerCase()).join('|');
export const marker = (row) => `[nook-onboard:v1:${digest(row.external_ref).slice(0, 24)}]`;
const note = (row) => `${marker(row)}${row.notes ? ` ${row.notes}` : ''}`;
const dateValid = (d) =>
  /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  !Number.isNaN(Date.parse(d)) &&
  new Date(d).toISOString().slice(0, 10) === d;
const sameInstant = (a, b) => Number.isFinite(Date.parse(a)) && Date.parse(a) === Date.parse(b);
export function phone(value) {
  let p = String(value ?? '').replace(/[\s().-]/g, '');
  if (p.startsWith('0091')) p = p.slice(4);
  else if (p.startsWith('+91')) p = p.slice(3);
  else if (p.length === 12 && p.startsWith('91')) p = p.slice(2);
  else if (p.length === 11 && p.startsWith('0')) p = p.slice(1);
  return /^[6-9]\d{9}$/.test(p) ? `+91${p}` : null;
}
export function cents(value, max = 999999999999n) {
  if (typeof value !== 'string' || !/^\d{1,10}(\.\d{1,2})?$/.test(value))
    throw new Error('Use a nonnegative decimal amount, without currency symbols or commas');
  const [whole, fraction = ''] = value.split('.');
  const amount = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  if (amount > max) throw new Error('Amount exceeds the supported database limit');
  return amount;
}
export const money = (value) => {
  const n = typeof value === 'bigint' ? value : cents(String(value));
  return `${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
};

export function parseCsv(text) {
  const input = text.replace(/^\uFEFF/, '');
  const records = [];
  let row = [],
    field = '',
    quoted = false,
    closed = false;
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (input[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ',' || c === '\r' || c === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (c !== ',') {
        records.push(row);
        row = [];
        if (c === '\r' && input[i + 1] === '\n') i++;
      }
    } else if (c === '"' && field === '' && !closed) quoted = true;
    else {
      if (closed || c === '"') throw new Error('Malformed quoted CSV field');
      field += c;
    }
  }
  if (quoted) throw new Error('Unterminated quoted CSV field');
  if (field || row.length || closed) records.push([...row, field]);
  return records;
}
export function csv(records) {
  return (
    records
      .map((r) =>
        r
          .map((v) => {
            const s = String(v ?? '');
            const safe = /^[\t\r\n]|^\s*[=+\-@＝＋－＠]/.test(s) ? `'${s}` : s;
            return `"${safe.replaceAll('"', '""')}"`;
          })
          .join(','),
      )
      .join('\r\n') + '\r\n'
  );
}
export function validateCsv(text, today = todayIst(), options = {}) {
  const problems = [],
    rows = [];
  let skippedRows = 0;
  let records;
  try {
    records = parseCsv(text);
  } catch (e) {
    return { rows, problems: [{ line: 0, field: 'file', message: e.message }] };
  }
  const header = records.shift()?.map((x) => x.trim()) ?? [];
  for (const column of COLUMNS)
    if (!header.includes(column))
      problems.push({ line: 1, field: column, message: 'Missing column' });
  for (const column of header)
    if (!COLUMNS.includes(column) || header.indexOf(column) !== header.lastIndexOf(column))
      problems.push({ line: 1, field: column, message: 'Unknown or duplicated column' });
  if (problems.length) return { rows, problems };
  const seen = new Map();
  for (const [index, values] of records.entries()) {
    if (values.every((v) => !v.trim())) continue;
    const line = index + 2,
      bad = (field, message) => problems.push({ line, field, message });
    if (values.length !== header.length) {
      bad('row', `Expected ${header.length} fields`);
      continue;
    }
    const row = Object.fromEntries(header.map((h, i) => [h, values[i].trim()]));
    // A bed template is not a resident. Any entered resident/financial value
    // makes this a real row and requires the full validation below.
    if (
      COLUMNS.filter((c) => !['property_code', 'floor', 'room', 'bed', 'bed_id'].includes(c)).every(
        (c) => row[c] === '',
      )
    ) {
      skippedRows++;
      continue;
    }
    row.line = line;
    row.operationalOnly = options.operationalOnly === true;
    row.financialUpdate = options.financialUpdate === true;
    row.billingFromMonth = options.billingFromMonth ?? '';
    if (row.operationalOnly && row.financialUpdate)
      bad('mode', 'Choose operational-only or financial-update');
    if (
      row.financialUpdate &&
      (!options.authorizeBilling || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.billingFromMonth))
    )
      bad(
        'billingFromMonth',
        'Explicit authorization and a current/future first billing month are required',
      );
    if (
      row.operationalOnly &&
      [
        'monthly_rent',
        'deposit_required',
        'opening_deposit_collected',
        'opening_deposit_deducted',
        'opening_deposit_refunded',
        'opening_deposit_held',
        'outstanding_rent',
        'deposit_effective_date',
        'deposit_collection_date',
        'deposit_reason',
        'rent_balance_as_of',
      ].some((f) => row[f] !== '')
    )
      bad(
        'finance',
        'Operational-only mode requires financial inputs to remain blank; use a reviewed finance stage for verified amounts',
      );
    for (const field of REQUIRED.filter(
      (f) =>
        f !== 'booking_end_date' &&
        (!row.operationalOnly ||
          ![
            'monthly_rent',
            'deposit_required',
            'opening_deposit_collected',
            'opening_deposit_deducted',
            'opening_deposit_refunded',
            'opening_deposit_held',
            'outstanding_rent',
          ].includes(f)),
    ))
      if (!row[field]) bad(field, 'Required; write 0 explicitly for a zero balance');
    for (const field of COLUMNS)
      if (row[field].length > 500 || [...row[field]].some((c) => c.charCodeAt(0) < 32))
        bad(field, 'At most 500 characters, without control characters');
    if (
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(row.external_ref) ||
      /^example/i.test(row.external_ref)
    )
      bad(
        'external_ref',
        'Use a stable unique reference (1–64 letters/digits/._-); replace example rows',
      );
    const normalized = phone(row.phone);
    if (!normalized) bad('phone', 'Use an Indian mobile number');
    else row.phone = normalized;
    if (row.emergency_contact_phone && !phone(row.emergency_contact_phone))
      bad('emergency_contact_phone', 'Use an Indian mobile number');
    if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) bad('email', 'Invalid email');
    row.check_in_date ||= row.joining_date;
    for (const field of [
      'joining_date',
      'check_in_date',
      'booking_end_date',
      'date_of_birth',
      'deposit_effective_date',
      'deposit_collection_date',
      'rent_balance_as_of',
    ]) {
      if (row[field] && !dateValid(row[field])) bad(field, 'Use a real YYYY-MM-DD calendar date');
      if (row[field] && dateValid(row[field]) && field !== 'booking_end_date' && row[field] > today)
        bad(field, 'Cannot be in the future');
    }
    if (row.check_in_date < row.joining_date) bad('check_in_date', 'Cannot be before joining_date');
    if (
      row.booking_end_date &&
      (row.booking_end_date <= today || row.booking_end_date <= row.check_in_date)
    )
      bad('booking_end_date', 'Must be after today and check-in; end date is exclusive');
    if (row.bed_id && !UUID.test(row.bed_id)) bad('bed_id', 'Use an inventory UUID or leave blank');
    for (const field of [
      'monthly_rent',
      'deposit_required',
      'opening_deposit_collected',
      'opening_deposit_deducted',
      'opening_deposit_refunded',
      'opening_deposit_held',
      'outstanding_rent',
    ]) {
      try {
        if (row.operationalOnly) continue;
        const n = cents(row[field], field === 'monthly_rent' ? 9999999999n : 999999999999n);
        if (field === 'monthly_rent' && n === 0n) throw new Error('Monthly rent must be positive');
        row[field] = money(n);
      } catch (e) {
        bad(field, e.message);
      }
    }
    try {
      const [required, collected, deducted, refunded, held] = [
        'deposit_required',
        'opening_deposit_collected',
        'opening_deposit_deducted',
        'opening_deposit_refunded',
        'opening_deposit_held',
      ].map((f) => cents(row[f]));
      if (collected > required) bad('opening_deposit_collected', 'Cannot exceed deposit_required');
      if (collected - deducted - refunded !== held)
        bad('opening_deposit_held', 'Must equal collected minus deducted minus refunded');
      if (collected > 0n && !row.deposit_effective_date)
        bad('deposit_effective_date', 'Required for a nonzero opening deposit');
      if ((deducted > 0n || refunded > 0n) && row.deposit_reason.length < 3)
        bad('deposit_reason', 'A reason of 3–500 characters is required for deductions/refunds');
      if (row.deposit_collection_date && row.deposit_collection_date > row.deposit_effective_date)
        bad('deposit_collection_date', 'Cannot be after deposit_effective_date');
      if (row.deposit_effective_date && row.deposit_effective_date < row.joining_date)
        bad(
          'deposit_effective_date',
          'Cannot predate this booking; review the opening record separately',
        );
      if (cents(row.outstanding_rent) > 0n && !row.rent_balance_as_of)
        bad(
          'rent_balance_as_of',
          'Required when outstanding rent is nonzero (external report only)',
        );
    } catch {
      /* Individual amount errors are reported above. */
    }
    if (note(row).length > 500)
      bad('notes', 'Too long after the stable onboarding reference is added');
    for (const [kind, value] of [
      ['external_ref', row.external_ref.toLowerCase()],
      ['phone', row.phone],
      ['bed', key(row.property_code, row.room, row.bed)],
    ]) {
      if (seen.has(`${kind}:${value}`))
        bad(kind, `Duplicates line ${seen.get(`${kind}:${value}`)}`);
      else seen.set(`${kind}:${value}`, line);
    }
    row.operationalIdentity = digest(
      COLUMNS.filter(
        (c) =>
          ![
            'monthly_rent',
            'deposit_required',
            'opening_deposit_collected',
            'opening_deposit_deducted',
            'opening_deposit_refunded',
            'opening_deposit_held',
            'outstanding_rent',
            'deposit_effective_date',
            'deposit_collection_date',
            'deposit_reason',
            'rent_balance_as_of',
            'notes',
          ].includes(c),
      ).map((c) => [c, row[c]]),
    );
    row.hash =
      !row.operationalOnly && !row.financialUpdate
        ? digest(COLUMNS.map((c) => [c, row[c]]))
        : digest([
            COLUMNS.map((c) => [c, row[c]]),
            row.operationalOnly,
            row.financialUpdate,
            row.billingFromMonth,
          ]);
    rows.push(row);
  }
  if (rows.length > 500) problems.push({ line: 0, field: 'file', message: 'At most 500 rows' });
  return { rows, problems, skippedRows };
}

export class ApiError extends Error {
  constructor(method, path, status, uncertain = false) {
    super(
      `${method} ${path.split('?')[0]}: ${status || 'network/timeout failure'}${uncertain ? '; outcome may be unknown' : ''}`,
    );
    this.status = status;
    this.uncertain = uncertain;
  }
}
export class ApiClient {
  constructor({
    api,
    origin,
    cookie = '',
    fetchImpl = fetch,
    timeout = 20000,
    delay = (ms) => new Promise((r) => setTimeout(r, ms)),
  }) {
    this.api = api.replace(/\/$/, '');
    this.origin = origin;
    this.fetch = fetchImpl;
    this.timeout = timeout;
    this.delay = delay;
    this.cookies = new Map();
    this.csrf = '';
    this.allowWrites = false;
    const u = new URL(this.api),
      o = new URL(origin);
    if (
      (u.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !u.pathname.endsWith('/api/v1')
    )
      throw new Error('API must be an HTTPS /api/v1 endpoint (HTTP only for localhost)');
    if (o.origin !== origin || !['https:', 'http:'].includes(o.protocol))
      throw new Error('Origin must be an exact portal origin');
    for (const c of cookie.split(';')) {
      const i = c.indexOf('=');
      if (i > 0) this.cookies.set(c.slice(0, i).trim(), c.slice(i + 1).trim());
    }
  }
  async request(method, path, body, extra = {}) {
    const auth = ['/auth/login', '/auth/logout'].includes(path);
    const allowed =
      method === 'GET' ||
      auth ||
      (this.allowWrites &&
        ((method === 'POST' &&
          ['/residents', '/bookings', '/admissions', '/check-ins', '/resident-accounts'].includes(
            path,
          )) ||
          (method === 'PUT' && /^\/admissions\/[0-9a-f-]{36}$/.test(path)) ||
          (method === 'PUT' &&
            /^\/bookings\/[0-9a-f-]{36}\/(deposit|financial-setup)$/.test(path)) ||
          (method === 'POST' && /^\/deposits\/[0-9a-f-]{36}\/opening-balance$/.test(path))));
    if (!path.startsWith('/') || path.startsWith('//') || !allowed)
      throw new Error('Operation outside the onboarding endpoint allow-list');
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await this.fetch(this.api + path, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(this.timeout),
          headers: {
            Origin: this.origin,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            ...extra,
            ...(this.cookies.size
              ? { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ') }
              : {}),
            ...(this.csrf ? { 'X-CSRF-Token': this.csrf } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        if (method === 'GET' && attempt < 2) {
          await this.delay(200 * 2 ** attempt);
          continue;
        }
        throw new ApiError(method, path, 0, method !== 'GET');
      }
      for (const set of response.headers.getSetCookie()) {
        const pair = set.split(';')[0],
          i = pair.indexOf('=');
        if (i > 0) this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
      }
      if (method === 'GET' && [429, 502, 503, 504].includes(response.status) && attempt < 2) {
        await this.delay(200 * 2 ** attempt);
        continue;
      }
      let json;
      try {
        json = await response.json();
      } catch {
        throw new ApiError(method, path, response.status, method !== 'GET');
      }
      if (!response.ok) throw new ApiError(method, path, response.status, response.status >= 500);
      return json?.data ?? json;
    }
  }
  get(path) {
    return this.request('GET', path);
  }
  write(method, path, body, headers) {
    return this.request(method, path, body, headers);
  }
  async context(credentials) {
    if (credentials) await this.request('POST', '/auth/login', credentials);
    const me = await this.get('/auth/me'),
      user = me?.user;
    if (
      !user ||
      user.role !== 'OWNER' ||
      user.passwordChangeRequired ||
      !UUID.test(user.id) ||
      !UUID.test(user.organization?.id)
    )
      throw new Error('An active OWNER session with a changed password is required');
    this.csrf = (await this.get('/auth/csrf'))?.csrfToken;
    if (typeof this.csrf !== 'string' || !this.csrf) throw new Error('No API CSRF token');
    return {
      api: this.api,
      origin: this.origin,
      organizationId: user.organization.id,
      organizationName: user.organization.name,
      userId: user.id,
    };
  }
  async all(path) {
    const result = [];
    let expectedPages;
    for (let page = 1; page <= 10000; page++) {
      const data = await this.get(`${path}${path.includes('?') ? '&' : '?'}page=${page}&limit=100`);
      if (
        !data ||
        !Array.isArray(data.items) ||
        !Number.isInteger(data.totalPages) ||
        data.totalPages < 0
      )
        throw new Error('Expected a paginated API list');
      if (expectedPages !== undefined && data.totalPages !== expectedPages)
        throw new Error('List changed during pagination; rerun the read-only plan');
      expectedPages = data.totalPages;
      result.push(...data.items);
      if (page >= expectedPages) return result;
    }
    throw new Error('Pagination did not terminate');
  }
}

function array(value, resource) {
  if (!Array.isArray(value)) throw new Error(`Expected ${resource} inventory array`);
  return value;
}
export async function inventory(api, expected = [2, 9, 39, 131]) {
  const properties = array(await api.get('/properties'), 'property'),
    floors = [],
    rooms = [],
    beds = [],
    allBeds = [];
  for (const property of properties) {
    if (!UUID.test(property.id) || property.archivedAt)
      throw new Error('Invalid/archived property in inventory');
    const fs = array(await api.get(`/properties/${property.id}/floors`), 'floor');
    floors.push(...fs);
    const rs = array(await api.get(`/properties/${property.id}/rooms`), 'room');
    rooms.push(...rs);
    for (const room of rs) {
      const floor = fs.find((f) => f.id === room.floorId);
      if (!floor || floor.archivedAt || room.archivedAt || room.propertyId !== property.id)
        throw new Error('Inventory parent mismatch');
      for (const bed of array(await api.get(`/rooms/${room.id}/beds`), 'bed')) {
        if (!UUID.test(bed.id) || bed.roomId !== room.id || bed.propertyId !== property.id)
          throw new Error('Bed parent mismatch');
        const labeled = {
          ...bed,
          propertyCode: property.code,
          propertyName: property.name,
          floorId: floor.id,
          floor: floor.label,
          room: room.label,
          bed: bed.label,
        };
        allBeds.push(labeled);
        if (bed.operationalStatus === 'IN_SERVICE' && !bed.archivedAt) beds.push(labeled);
      }
    }
  }
  const counts = [properties.length, floors.length, rooms.length, beds.length];
  if (expected && counts.some((v, i) => v !== expected[i]))
    throw new Error(
      `Inventory counts ${counts.join('/')} differ from approved properties/floors/rooms/active beds ${expected.join('/')}; nothing will be recreated`,
    );
  const keys = new Set();
  for (const bed of beds) {
    const k = key(bed.propertyCode, bed.room, bed.bed);
    if (keys.has(k)) throw new Error('Ambiguous property/room/bed labels');
    keys.add(k);
  }
  if (new Set(allBeds.map((b) => b.id)).size !== allBeds.length)
    throw new Error('Duplicate bed IDs in inventory');
  return { properties, floors, rooms, beds, allBeds, counts };
}

// Availability is a dated snapshot. The plan checks the resident's full stay again.
export async function inventoryExports(api, inv, now = new Date()) {
  const start = todayIst(now),
    end = new Date(Date.parse(`${start}T00:00:00Z`) + 86400000).toISOString().slice(0, 10),
    available = array(await api.get(availabilityPath(start, end)), 'available bed');
  const activeIds = new Set(inv.beds.map((b) => b.id)),
    free = new Set(available.map((b) => b.id));
  if (free.size !== available.length || available.some((b) => !activeIds.has(b.id)))
    throw new Error('Availability contains duplicate or unknown active bed IDs');
  const ordered = [...inv.allBeds].sort((a, b) =>
    `${a.propertyCode}|${a.floor}|${a.room}|${a.bed}`.localeCompare(
      `${b.propertyCode}|${b.floor}|${b.room}|${b.bed}`,
      'en',
      { numeric: true },
    ),
  );
  const files = {
    'inventory-beds.csv': csv([
      [
        'property_code',
        'property_name',
        'floor',
        'room',
        'bed',
        'bed_id',
        'property_id',
        'floor_id',
        'room_id',
        'operational_status',
        'archived_at',
        'available',
        'availability_start_date',
        'availability_end_date',
        'fetched_at',
      ],
      ...ordered.map((b) => [
        b.propertyCode,
        b.propertyName,
        b.floor,
        b.room,
        b.bed,
        b.id,
        b.propertyId,
        b.floorId,
        b.roomId,
        b.operationalStatus,
        b.archivedAt ?? '',
        free.has(b.id) ? 'YES' : 'NO',
        start,
        end,
        now.toISOString(),
      ]),
    ]),
  };
  const properties = inv.properties.map((p) => {
    const beds = ordered.filter((b) => b.propertyId === p.id && free.has(b.id));
    const filename = `residents-${p.code.replace(/[^A-Za-z0-9_-]/g, '_')}-${p.id.slice(0, 8)}.csv`;
    files[filename] = csv([
      COLUMNS,
      ...beds.map((b) =>
        COLUMNS.map(
          (c) =>
            ({
              property_code: b.propertyCode,
              floor: b.floor,
              room: b.room,
              bed: b.bed,
              bed_id: b.id,
            })[c] ?? '',
        ),
      ),
    ]);
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      file: filename,
      floors: inv.floors.filter((f) => f.propertyId === p.id).length,
      rooms: inv.rooms.filter((r) => r.propertyId === p.id).length,
      activeBeds: inv.beds.filter((b) => b.propertyId === p.id).length,
      availableBeds: beds.length,
    };
  });
  const examples = properties.flatMap((p, i) => {
    const b = ordered.find((b) => b.propertyId === p.id && free.has(b.id));
    if (!b) return [];
    const row = {
      external_ref: `EXAMPLE-DO-NOT-IMPORT-${i + 1}`,
      first_name: 'Fictional',
      last_name: i ? 'ResidentTwo' : 'ResidentOne',
      phone: `FICTIONAL_MOBILE_${i + 1}`,
      property_code: b.propertyCode,
      floor: b.floor,
      room: b.room,
      bed: b.bed,
      bed_id: b.id,
      monthly_rent: i ? '7250.00' : '6500.50',
      joining_date: '2024-06-01',
      check_in_date: '2024-06-01',
      booking_end_date: `${Number(start.slice(0, 4)) + 1}-12-31`,
      deposit_required: i ? '12000' : '10000',
      opening_deposit_collected: i ? '12000' : '9000',
      opening_deposit_deducted: i ? '0' : '500',
      opening_deposit_refunded: i ? '0' : '500',
      opening_deposit_held: i ? '12000' : '8000',
      deposit_effective_date: start,
      deposit_reason: 'Fictional historical ledger example',
      outstanding_rent: i ? '1500' : '0',
      rent_balance_as_of: i ? start : '',
      notes: 'FICTIONAL EXAMPLE. Never import this row.',
    };
    return [COLUMNS.map((c) => row[c] ?? '')];
  });
  files['fictional-example.csv'] = csv([COLUMNS, ...examples]);
  return {
    files,
    properties,
    availability: {
      start,
      end,
      availableBeds: free.size,
      unavailableActiveBeds: inv.beds.length - free.size,
    },
    fetchedAt: now.toISOString(),
  };
}
export function stateFor(context) {
  return { version: 1, target: context, entries: {}, pilot: null };
}
function bind(state, context) {
  if (
    state.version !== 1 ||
    ['api', 'origin', 'organizationId', 'userId'].some((k) => state.target[k] !== context[k])
  )
    throw new Error('Journal belongs to another API, organization, or owner; do not reuse it');
}
function entryFor(state, row) {
  const old = Object.hasOwn(state.entries, row.external_ref)
    ? state.entries[row.external_ref]
    : undefined;
  if (row.financialUpdate) {
    if (!old?.operationalComplete || old.operationalIdentity !== row.operationalIdentity)
      throw new Error(
        'Financial update requires the same completed operational identity and durable journal',
      );
    if (old.financeHash && old.financeHash !== row.hash)
      throw new Error('Financial data changed after setup started; manual review required');
    return old;
  }
  if (old && old.hash !== row.hash)
    throw new Error(
      `${row.external_ref}: CSV data changed after this reference was started; manual review required`,
    );
  return old;
}
export async function makePlan({
  api,
  context,
  rows,
  state = stateFor(context),
  expectedInventory = [2, 9, 39, 131],
}) {
  bind(state, context);
  const inv = await inventory(api, expectedInventory),
    residents = await api.all('/residents'),
    problems = [],
    warnings = [];
  const resolved = [],
    availability = new Map();
  for (const row of rows) {
    const e = entryFor(state, row),
      bed = inv.beds.find(
        (b) => key(b.propertyCode, b.room, b.bed) === key(row.property_code, row.room, row.bed),
      );
    if (
      !bed ||
      (row.bed_id && row.bed_id.toLowerCase() !== bed.id.toLowerCase()) ||
      (row.floor && key(row.floor) !== key(bed.floor))
    ) {
      problems.push({
        line: row.line,
        field: 'bed',
        message: 'No matching active bed, or ID/floor disagrees with inventory',
      });
      continue;
    }
    const matched = residents.filter((r) => phone(r.phone) === row.phone);
    if (!e && matched.length)
      problems.push({
        line: row.line,
        field: 'phone',
        message:
          'A resident already uses this phone; reconcile through the existing API before importing',
      });
    if (
      residents.some(
        (r) =>
          key(r.firstName, r.lastName) === key(row.first_name, row.last_name) &&
          phone(r.phone) !== row.phone,
      )
    )
      warnings.push({
        line: row.line,
        field: 'name',
        message: 'Same name exists with another phone; review identity before approval',
      });
    if (!e?.ids?.booking && !e?.pending && !e?.complete) {
      const period = `${row.joining_date}|${row.booking_end_date}`;
      if (!availability.has(period))
        availability.set(
          period,
          new Set(
            array(
              await api.get(availabilityPath(row.joining_date, row.booking_end_date)),
              'available bed',
            ).map((b) => b.id),
          ),
        );
      if (!availability.get(period).has(bed.id))
        problems.push({
          line: row.line,
          field: 'bed',
          message: 'Bed is booked or physically occupied for this interval',
        });
    }
    if (row.financialUpdate && row.billingFromMonth < todayIst().slice(0, 7)) {
      const currentBooking = await api.get(`/bookings/${e.ids.booking}`);
      if (currentBooking.financialSetupPending)
        problems.push({
          line: row.line,
          field: 'billingFromMonth',
          message: 'Historical back-billing is not authorized',
        });
    }
    if (!row.operationalOnly && cents(row.outstanding_rent) > 0n)
      warnings.push({
        line: row.line,
        field: 'outstanding_rent',
        message:
          'UNSUPPORTED: opening rent stays in the external ledger; no invoice/payment will be created',
      });
    resolved.push({
      ...row,
      bedId: bed.id,
      propertyId: bed.propertyId,
      roomId: bed.roomId,
      floorLabel: bed.floor,
    });
  }
  const id = digest({
    release: RELEASE,
    target: context,
    rows: resolved.map((r) => [r.hash, r.bedId]),
  }).slice(0, 24);
  return {
    version: 1,
    release: RELEASE,
    id,
    context,
    rows: resolved,
    inventoryCounts: inv.counts,
    problems,
    warnings,
    totals: Object.fromEntries(
      ['monthly_rent', 'deposit_required', 'opening_deposit_held', 'outstanding_rent'].map((f) => [
        f,
        rows.every((r) => r.operationalOnly)
          ? null
          : money(rows.reduce((sum, r) => sum + (r.operationalOnly ? 0n : cents(r[f])), 0n)),
      ]),
    ),
  };
}

function id(value) {
  if (!UUID.test(value?.id))
    throw new Error('API returned no valid resource UUID; inspect pending operation');
  return value.id;
}
function requireMatch(resource, condition) {
  if (!condition)
    throw new Error(`${resource} differs from the approved row; pause for manual review`);
  return resource;
}

async function provisionPortal(api, residentId, expectedPhone, entry, save, state) {
  const read = async () => {
    const result = await api.get(`/resident-accounts?residentId=${residentId}`);
    return (result.items ?? result.data?.items ?? []).filter(
      (a) => a.residentId === residentId && a.status !== 'REVOKED',
    );
  };
  let accounts = await read();
  if (accounts.length > 1) throw new Error('Ambiguous portal accounts; manual review required');
  if (accounts[0]) {
    if (accounts[0].status !== 'ACTIVE')
      throw new Error('Portal access is suspended; do not silently reactivate');
    if (entry.ids.portal && entry.ids.portal !== accounts[0].id)
      throw new Error('Portal account differs from journal');
    entry.ids.portal = id(accounts[0]);
    if (entry.pending?.step === 'portal') entry.pending = null;
    save(state);
    return { success: true, status: 'EXISTING', accountId: accounts[0].id, phone: expectedPhone };
  }
  if (entry.ids.portal) throw new Error('Journal portal account is no longer active');
  let created;
  if (entry.pending && entry.pending.step !== 'portal')
    throw new Error('Resolve pending operation before portal provisioning');
  entry.pending = {
    step: 'portal',
    method: 'POST',
    path: '/resident-accounts',
    bodyHash: digest({ method: 'POST', path: '/resident-accounts', body: { residentId } }),
  };
  save(state);
  try {
    created = await api.write('POST', '/resident-accounts', { residentId });
  } catch (error) {
    accounts = await read();
    if (accounts.length !== 1 || accounts[0].status !== 'ACTIVE') throw error;
    created = accounts[0];
  }
  entry.ids.portal = id(created);
  entry.pending = null;
  save(state);
  accounts = await read();
  if (accounts.length !== 1 || accounts[0].id !== created.id || accounts[0].status !== 'ACTIVE')
    throw new Error('Portal readback failed');
  return { success: true, status: 'PROVISIONED', accountId: created.id, phone: expectedPhone };
}

export async function applyPlan({
  api,
  plan,
  context,
  state,
  save,
  confirmPlan,
  pilot,
  remaining = false,
  approvePilot,
  acknowledgeExternalRent = false,
}) {
  bind(state, context);
  if (plan.id !== confirmPlan || plan.problems.length)
    throw new Error('Apply requires the exact reviewed plan with zero errors');
  if (Boolean(pilot) === Boolean(remaining))
    throw new Error('Choose one approved pilot reference OR remaining residents');
  if (remaining && (!state.pilot?.complete || state.pilot.ref !== approvePilot))
    throw new Error(
      'Remaining residents require a completed pilot and explicit --approve-pilot reference',
    );
  if (pilot && state.pilot && state.pilot.ref !== pilot)
    throw new Error(
      'This journal already has another pilot; review it rather than creating another',
    );
  const selected = pilot ? plan.rows.filter((r) => r.external_ref === pilot) : plan.rows;
  if (!selected.length) throw new Error('Pilot reference does not occur in this file');
  if (
    selected.some((r) => !r.operationalOnly && cents(r.outstanding_rent) > 0n) &&
    !acknowledgeExternalRent
  )
    throw new Error(
      'Opening rent is unsupported; explicit --acknowledge-external-rent is required to leave it outside Nook',
    );
  api.allowWrites = true;
  const result = {
    plan: plan.id,
    imported: [],
    skipped: [],
    unsupportedRent: [],
    stopped: null,
    portalResults: [],
  };
  try {
    for (const row of selected) {
      let e = entryFor(state, row);
      if (e?.complete && e.ids.portal && !row.financialUpdate) {
        result.skipped.push(row.external_ref);
        // Include portal status for already complete residents
        if (e.ids.portal) {
          const listed = await api.get(`/resident-accounts?residentId=${e.ids.resident}`);
          const existing = (listed.items ?? []).find(
            (a) => a.id === e.ids.portal && a.status === 'ACTIVE',
          );
          if (!existing) throw new Error('Completed journal portal account is not active');
          result.portalResults.push({
            external_ref: row.external_ref,
            first_name: row.first_name,
            last_name: row.last_name,
            phone: row.phone,
            success: true,
            status: existing?.status || 'EXISTING',
            accountId: e.ids.portal,
          });
        }
        continue;
      }
      e ||= { hash: row.hash, ids: {}, pending: null, complete: false };
      if (row.financialUpdate) e.financeHash = row.hash;
      else e.operationalIdentity = row.operationalIdentity;
      state.entries[row.external_ref] = e;
      save(state);
      const setDone = (step, resourceId) => {
        e.ids[step] = resourceId;
        e.pending = null;
        save(state);
      };
      const intent = (step, method, path, body) => {
        const hash = digest({ method, path, body });
        if (e.pending && (e.pending.step !== step || e.pending.bodyHash !== hash))
          throw new Error('Pending request differs from this plan; manual review required');
        e.pending = { step, method, path, bodyHash: hash };
        save(state);
      };
      async function nonIdempotent(step, path, body, lookup, matches) {
        if (e.ids[step]) {
          const value = await api.get(`${path}/${e.ids[step]}`);
          requireMatch(step, matches(value));
          return value;
        }
        if (e.pending) {
          if (
            e.pending.step !== step ||
            e.pending.bodyHash !== digest({ method: 'POST', path, body })
          )
            throw new Error('Pending request does not match this operation');
          const candidates = await lookup(),
            matching = candidates.filter(matches);
          if (candidates.length !== 1 || matching.length !== 1)
            throw new Error(
              'Unknown POST outcome: no unique matching record; do not replay the request. Keep this journal and resolve through API readback',
            );
          setDone(step, id(matching[0]));
          return matching[0];
        }
        if ((await lookup()).length)
          throw new Error(
            `${step} already exists without a matching journal intent; manual review required`,
          );
        intent(step, 'POST', path, body);
        let value;
        try {
          value = await api.write('POST', path, body);
        } catch (error) {
          if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
            e.pending = null;
            save(state);
          }
          throw error;
        }
        id(value);
        requireMatch(step, matches(value));
        setDone(step, value.id);
        return value;
      }
      try {
        let resident, booking, checkin;
        if (row.financialUpdate) {
          resident = await api.get(`/residents/${e.ids.resident}`);
          booking = await api.get(`/bookings/${e.ids.booking}`);
          checkin = await api.get(`/check-ins/${e.ids.checkin}`);
          requireMatch(
            'financial update identity',
            phone(resident.phone) === row.phone &&
              resident.firstName === row.first_name &&
              resident.lastName === row.last_name &&
              booking.residentId === resident.id &&
              booking.bedId === row.bedId &&
              sameInstant(booking.startDate, istInstant(row.joining_date)),
          );
        } else {
          const residentBody = {
            firstName: row.first_name,
            lastName: row.last_name,
            phone: row.phone,
          };
          for (const [column, field] of [
            ['email', 'email'],
            ['gender', 'gender'],
            ['date_of_birth', 'dateOfBirth'],
            ['emergency_contact_name', 'emergencyContactName'],
            ['emergency_contact_phone', 'emergencyContactPhone'],
          ])
            if (row[column]) residentBody[field] = row[column];
          const residents = async () =>
            (await api.all('/residents')).filter((r) => phone(r.phone) === row.phone);
          const residentMatches = (r) =>
            r.status === 'ACTIVE' &&
            phone(r.phone) === row.phone &&
            r.firstName === row.first_name &&
            r.lastName === row.last_name &&
            Object.entries(residentBody).every(
              ([k, v]) => ['phone', 'dateOfBirth'].includes(k) || r[k] === v,
            ) &&
            (!row.date_of_birth || String(r.dateOfBirth).slice(0, 10) === row.date_of_birth);
          resident = await nonIdempotent(
            'resident',
            '/residents',
            residentBody,
            residents,
            residentMatches,
          );
          const bookingBody = {
            residentId: resident.id,
            bedId: row.bedId,
            startDate: istInstant(row.joining_date),
            endDate: row.booking_end_date ? istInstant(row.booking_end_date) : null,
            monthlyPrice: row.operationalOnly ? null : row.monthly_rent,
            ...(row.operationalOnly ? { financialSetupPending: true } : {}),
            notes: note(row),
          };
          if (!e.ids.booking && !e.pending) {
            const free = array(
              await api.get(availabilityPath(row.joining_date, row.booking_end_date)),
              'available bed',
            );
            if (!free.some((b) => b.id === row.bedId))
              throw new Error('Bed is no longer available; no booking/admission will be created');
          }
          booking = await nonIdempotent(
            'booking',
            '/bookings',
            bookingBody,
            () => api.all(`/bookings?residentId=${resident.id}`),
            (b) =>
              b.residentId === resident.id &&
              b.bedId === row.bedId &&
              b.status === 'CONFIRMED' &&
              b.notes === note(row) &&
              sameInstant(b.startDate, bookingBody.startDate) &&
              (bookingBody.endDate === null
                ? b.endDate === null
                : sameInstant(b.endDate, bookingBody.endDate)) &&
              (row.operationalOnly
                ? b.monthlyPrice === null && b.financialSetupPending === true
                : money(String(b.monthlyPrice)) === row.monthly_rent),
          );
          const admissionBody = {
            bookingId: booking.id,
            admissionDate: istInstant(row.joining_date),
            propertyId: row.propertyId,
            roomId: row.roomId,
            notes: note(row),
          };
          const admission = await nonIdempotent(
            'admission',
            '/admissions',
            admissionBody,
            () => api.all(`/admissions?bookingId=${booking.id}`),
            (a) =>
              a.bookingId === booking.id &&
              a.residentId === resident.id &&
              a.bedId === row.bedId &&
              ['PENDING', 'ADMITTED'].includes(a.status) &&
              a.notes === note(row) &&
              sameInstant(a.admissionDate, admissionBody.admissionDate),
          );
          if (!e.ids.approved) {
            const current = await api.get(`/admissions/${admission.id}`);
            if (current.status === 'PENDING') {
              intent('approved', 'PUT', `/admissions/${admission.id}`, { status: 'ADMITTED' });
              await api.write('PUT', `/admissions/${admission.id}`, { status: 'ADMITTED' });
            }
            requireMatch(
              'admission approval',
              (await api.get(`/admissions/${admission.id}`)).status === 'ADMITTED',
            );
            setDone('approved', admission.id);
          }
          const checkinBody = {
            admissionId: admission.id,
            checkInAt: istInstant(row.check_in_date),
            notes: note(row),
          };
          checkin = await nonIdempotent(
            'checkin',
            '/check-ins',
            checkinBody,
            async () =>
              (await api.all(`/check-ins?residentId=${resident.id}`)).filter(
                (c) => c.admissionId === admission.id,
              ),
            (c) =>
              c.admissionId === admission.id &&
              c.bookingId === booking.id &&
              c.residentId === resident.id &&
              c.bedId === row.bedId &&
              c.status === 'ACTIVE' &&
              c.notes === note(row) &&
              sameInstant(c.checkInAt, checkinBody.checkInAt),
          );
        }
        // Portal provisioning after successful check-in
        {
          const portalResult = await provisionPortal(
            api,
            resident.id,
            row.phone,
            e,
            save,
            state,
            row,
          );
          if (portalResult.accountId) e.ids.portal = portalResult.accountId;
          save(state);
          if (!result.portalResults) result.portalResults = [];
          result.portalResults.push({
            ...portalResult,
            external_ref: row.external_ref,
            first_name: row.first_name,
            last_name: row.last_name,
            phone: row.phone,
          });
        }

        if (row.operationalOnly) {
          const live = await api.get(`/check-ins/${checkin.id}`);
          requireMatch(
            'operational readback',
            live.status === 'ACTIVE' &&
              (live.physicalBed?.id ?? live.bedId) === row.bedId &&
              booking.financialSetupPending === true &&
              booking.monthlyPrice === null,
          );
          e.operationalComplete = true;
          e.complete = true;
          e.completedAt = new Date().toISOString();
          save(state);
          result.imported.push(row.external_ref);
          continue;
        }

        let readback = await api.get(`/bookings/${booking.id}/deposit`),
          deposit = readback.deposit;
        if (deposit && money(deposit.requiredAmount) !== row.deposit_required)
          throw new Error('Existing deposit requirement differs; no amount will be overwritten');
        if (!deposit) {
          intent('deposit', 'PUT', `/bookings/${booking.id}/deposit`, {
            requiredAmount: row.deposit_required,
          });
          await api.write('PUT', `/bookings/${booking.id}/deposit`, {
            requiredAmount: row.deposit_required,
          });
          readback = await api.get(`/bookings/${booking.id}/deposit`);
          deposit = readback.deposit;
        }
        requireMatch(
          'deposit configuration',
          deposit &&
            money(deposit.requiredAmount) === row.deposit_required &&
            readback.residentId === resident.id,
        );
        id(deposit);
        if (!e.ids.deposit || e.pending?.step === 'deposit') setDone('deposit', deposit.id);
        if (cents(row.opening_deposit_collected) > 0n && !e.ids.opening) {
          const openingBody = {
            collectedAmount: row.opening_deposit_collected,
            deductedAmount: row.opening_deposit_deducted,
            refundedAmount: row.opening_deposit_refunded,
            heldBalance: row.opening_deposit_held,
            effectiveDate: row.deposit_effective_date,
            reference: marker(row),
            notes: note(row),
            ...(row.deposit_collection_date ? { collectionDate: row.deposit_collection_date } : {}),
            ...(row.deposit_reason ? { reason: row.deposit_reason } : {}),
          };
          if (!e.pending && deposit.transactions.length)
            throw new Error(
              'Deposit already contains history; do not record another opening or collection',
            );
          const path = `/deposits/${deposit.id}/opening-balance`;
          intent('opening', 'POST', path, openingBody);
          const opening = await api.write('POST', path, openingBody, {
            'Idempotency-Key': `nook-onboard:v1:${digest([context.organizationId, row.external_ref]).slice(0, 48)}`,
          });
          const transactionId = id(opening.transaction);
          setDone('opening', transactionId);
        }
        const final = await api.get(`/bookings/${booking.id}/deposit`);
        requireMatch(
          'opening deposit readback',
          final.deposit?.ledgerConsistent === true &&
            ['collectedAmount', 'deductedAmount', 'refundedAmount', 'heldBalance'].every(
              (f, i) =>
                money(final.deposit[f]) ===
                row[
                  [
                    'opening_deposit_collected',
                    'opening_deposit_deducted',
                    'opening_deposit_refunded',
                    'opening_deposit_held',
                  ][i]
                ],
            ),
        );
        if (row.financialUpdate) {
          if (cents(row.outstanding_rent) > 0n && row.notes.trim().length < 3)
            throw new Error(
              'Positive historical arrears require the reconciled external-ledger reference in notes',
            );
          const body = {
            monthlyRent: row.monthly_rent,
            billingFromMonth: row.billingFromMonth,
            depositRequired: row.deposit_required,
            openingCollected: row.opening_deposit_collected,
            openingDeducted: row.opening_deposit_deducted,
            openingRefunded: row.opening_deposit_refunded,
            openingHeld: row.opening_deposit_held,
            outstandingRent: row.outstanding_rent,
            rentBalanceAsOf: row.rent_balance_as_of,
            arrearsReference: row.notes,
            historicalArrearsVerified: true,
            authorizeBilling: true,
          };
          const configured = await api.write(
            'PUT',
            `/bookings/${booking.id}/financial-setup`,
            body,
          );
          requireMatch(
            'financial activation',
            configured.financialSetupPending === false &&
              money(configured.monthlyPrice) === row.monthly_rent &&
              configured.billingFromMonth?.slice(0, 7) === row.billingFromMonth,
          );
          e.financeComplete = true;
          save(state);
        }
        const liveCheckin = await api.get(`/check-ins/${checkin.id}`);
        requireMatch(
          'check-in readback',
          liveCheckin.status === 'ACTIVE' &&
            (liveCheckin.physicalBed?.id ?? liveCheckin.bedId) === row.bedId,
        );
        e.complete = true;
        e.completedAt = new Date().toISOString();
        save(state);
        result.imported.push(row.external_ref);
        if (!row.operationalOnly && cents(row.outstanding_rent) > 0n)
          result.unsupportedRent.push({
            externalRef: row.external_ref,
            amount: row.outstanding_rent,
            asOf: row.rent_balance_as_of,
            imported: false,
          });
      } catch (error) {
        result.stopped = {
          externalRef: row.external_ref,
          message: error.message,
          pending: e.pending?.step ?? null,
        };
        break;
      }
    }
    if (pilot && !result.stopped && state.entries[pilot]?.complete) {
      state.pilot = { ref: pilot, complete: true, hash: state.entries[pilot].hash };
      save(state);
    }
    return result;
  } finally {
    api.allowWrites = false;
  }
}
