import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ApiClient,
  ApiError,
  COLUMNS,
  applyPlan,
  csv,
  inventory,
  inventoryExports,
  makePlan,
  parseCsv,
  stateFor,
  validateCsv,
} from './existing-resident-onboarding.mjs';

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const context = {
  api: 'https://api.trynook.in/api/v1',
  origin: 'https://app.trynook.in',
  organizationId: uuid(1),
  organizationName: 'Nalanda test fixture',
  userId: uuid(2),
};
function record(overrides = {}) {
  return {
    ...Object.fromEntries(COLUMNS.map((c) => [c, ''])),
    external_ref: 'R001',
    first_name: 'Synthetic',
    last_name: 'One',
    phone: '9000000001',
    property_code: 'TEST-A',
    room: 'Room 1',
    bed: 'Bed 1',
    monthly_rent: '6500.50',
    joining_date: '2024-06-01',
    booking_end_date: '2027-06-01',
    deposit_required: '10000',
    opening_deposit_collected: '9000',
    opening_deposit_deducted: '500',
    opening_deposit_refunded: '500',
    opening_deposit_held: '8000',
    deposit_effective_date: '2026-12-05',
    deposit_reason: 'Historical hostel ledger',
    outstanding_rent: '0',
    ...overrides,
  };
}
function validated(records) {
  const text = [
    COLUMNS.join(','),
    ...records.map((r) => COLUMNS.map((c) => `"${r[c].replaceAll('"', '""')}"`).join(',')),
  ].join('\n');
  const result = validateCsv(text, '2026-12-05');
  assert.deepEqual(result.problems, []);
  return result.rows;
}
class FakeApi {
  constructor() {
    this.allowWrites = false;
    this.calls = [];
    this.next = 2000;
    this.residents = [];
    this.bookings = [];
    this.admissions = [];
    this.checkins = [];
    this.deposits = [];
    this.keys = new Map();
    this.blocked = new Set();
    this.drop = null;
    this.dropBefore = false;
    this.properties = [
      { id: uuid(10), code: 'TEST-A', name: 'Test A' },
      { id: uuid(11), code: 'TEST-B', name: 'Test B' },
    ];
    this.floors = [];
    this.rooms = [];
    this.beds = [];
    let rooms = 0,
      beds = 0;
    for (let f = 0; f < 9; f++) {
      const property = this.properties[f < 5 ? 0 : 1],
        floor = { id: uuid(100 + f), propertyId: property.id, label: `Floor ${f + 1}` };
      this.floors.push(floor);
      for (let j = 0; j < (f < 3 ? 5 : 4); j++) {
        const room = {
          id: uuid(200 + rooms),
          propertyId: property.id,
          floorId: floor.id,
          label: `Room ${rooms + 1}`,
        };
        this.rooms.push(room);
        for (let k = 0; k < (rooms < 14 ? 4 : 3); k++)
          this.beds.push({
            id: uuid(500 + beds++),
            propertyId: property.id,
            roomId: room.id,
            label: `Bed ${k + 1}`,
            operationalStatus: 'IN_SERVICE',
            archivedAt: null,
          });
        rooms++;
      }
    }
  }
  async get(path) {
    this.calls.push(['GET', path]);
    const [route, query = ''] = path.split('?'),
      params = new URLSearchParams(query);
    if (route === '/resident-accounts')
      return {
        items: structuredClone(
          (this.accounts ?? []).filter(
            (a) => !params.get('residentId') || a.residentId === params.get('residentId'),
          ),
        ),
      };
    if (route === '/properties') return structuredClone(this.properties);
    let m = route.match(/^\/properties\/(.+)\/(floors|rooms)$/);
    if (m) return structuredClone(this[m[2]].filter((x) => x.propertyId === m[1]));
    m = route.match(/^\/rooms\/(.+)\/beds$/);
    if (m) return structuredClone(this.beds.filter((x) => x.roomId === m[1]));
    if (route === '/bookings/beds/available')
      return structuredClone(
        this.beds.filter(
          (b) => !this.blocked.has(b.id) && !this.bookings.some((x) => x.bedId === b.id),
        ),
      );
    m = route.match(/^\/bookings\/(.+)\/deposit$/);
    if (m) {
      const b = this.bookings.find((x) => x.id === m[1]);
      return structuredClone({
        bookingId: b.id,
        residentId: b.residentId,
        deposit: this.deposits.find((x) => x.bookingId === b.id) ?? null,
      });
    }
    for (const [prefix, store] of [
      ['residents', this.residents],
      ['bookings', this.bookings],
      ['admissions', this.admissions],
      ['check-ins', this.checkins],
    ])
      if (route.startsWith(`/${prefix}/`)) {
        const found = store.find((x) => x.id === route.split('/')[2]);
        assert.ok(found, `Unknown resource ${route}`);
        return structuredClone(found);
      }
    if (route === '/deposits') return { items: structuredClone(this.deposits) };
    throw new Error(`Unexpected GET ${route} ${params}`);
  }
  async all(path) {
    this.calls.push(['GET', path]);
    const [route, query = ''] = path.split('?'),
      params = new URLSearchParams(query);
    const store = {
      '/residents': this.residents,
      '/bookings': this.bookings,
      '/admissions': this.admissions,
      '/check-ins': this.checkins,
    }[route];
    assert.ok(store, route);
    return structuredClone(store.filter((r) => [...params].every(([k, v]) => r[k] === v)));
  }
  async write(method, path, body, headers = {}) {
    assert.equal(this.allowWrites, true);
    this.calls.push([method, path, structuredClone(body), headers]);
    this.beforeWrite?.(path);
    const kind = path.endsWith('/opening-balance')
      ? 'opening'
      : path === '/residents'
        ? 'resident'
        : path === '/bookings'
          ? 'booking'
          : path === '/admissions'
            ? 'admission'
            : path === '/check-ins'
              ? 'checkin'
              : method === 'PUT' && path.startsWith('/admissions/')
                ? 'approved'
                : 'deposit';
    if (this.drop === kind && this.dropBefore) {
      this.drop = null;
      throw new ApiError(method, path, 0, true);
    }
    let value;
    if (path === '/resident-accounts') {
      this.accounts ??= [];
      value = { id: uuid(this.next++), status: 'ACTIVE', ...body };
      this.accounts.push(value);
    } else if (path === '/residents') {
      value = { id: uuid(this.next++), status: 'ACTIVE', ...body };
      this.residents.push(value);
    } else if (path === '/bookings') {
      if (this.blocked.has(body.bedId) || this.bookings.some((b) => b.bedId === body.bedId))
        throw new ApiError(method, path, 409);
      value = { id: uuid(this.next++), status: 'CONFIRMED', ...body };
      this.bookings.push(value);
    } else if (path === '/admissions') {
      const b = this.bookings.find((b) => b.id === body.bookingId);
      if (this.admissions.some((a) => a.bookingId === b.id)) throw new ApiError(method, path, 409);
      value = {
        id: uuid(this.next++),
        status: 'PENDING',
        residentId: b.residentId,
        bedId: b.bedId,
        ...body,
      };
      this.admissions.push(value);
    } else if (path === '/check-ins') {
      const a = this.admissions.find((a) => a.id === body.admissionId);
      if (this.checkins.some((c) => c.admissionId === a.id)) throw new ApiError(method, path, 409);
      value = {
        id: uuid(this.next++),
        status: 'ACTIVE',
        residentId: a.residentId,
        bookingId: a.bookingId,
        bedId: a.bedId,
        ...body,
      };
      this.checkins.push(value);
    } else if (method === 'PUT' && path.startsWith('/admissions/')) {
      value = this.admissions.find((a) => a.id === path.split('/')[2]);
      value.status = body.status;
    } else if (method === 'PUT' && path.endsWith('/deposit')) {
      value = this.deposits.find((d) => d.bookingId === path.split('/')[2]);
      if (!value) {
        value = {
          id: uuid(this.next++),
          bookingId: path.split('/')[2],
          requiredAmount: body.requiredAmount,
          collectedAmount: '0.00',
          deductedAmount: '0.00',
          refundedAmount: '0.00',
          heldBalance: '0.00',
          transactions: [],
          ledgerConsistent: true,
        };
        this.deposits.push(value);
      }
    } else if (path.endsWith('/opening-balance')) {
      const key = headers['Idempotency-Key'],
        prior = this.keys.get(key);
      if (prior) {
        assert.deepEqual(body, prior.body);
        value = { transaction: prior.transaction, idempotentReplay: true };
      } else {
        const d = this.deposits.find((d) => d.id === path.split('/')[2]);
        assert.equal(d.transactions.length, 0);
        const transaction = {
          id: uuid(this.next++),
          type: 'COLLECTION',
          amount: body.collectedAmount,
          openingEffectiveDate: body.effectiveDate,
        };
        d.transactions.push(transaction);
        Object.assign(d, {
          collectedAmount: body.collectedAmount,
          deductedAmount: body.deductedAmount,
          refundedAmount: body.refundedAmount,
          heldBalance: body.heldBalance,
        });
        this.keys.set(key, { body: structuredClone(body), transaction });
        value = { transaction, idempotentReplay: false };
      }
    } else throw new Error(`Unexpected write ${method} ${path}`);
    if (this.drop === kind) {
      this.drop = null;
      throw new ApiError(method, path, 0, true);
    }
    return structuredClone(value);
  }
}
async function fixture(records = [record()]) {
  const api = new FakeApi(),
    rows = validated(records),
    state = stateFor(context),
    snapshots = [];
  const save = (s) => snapshots.push(structuredClone(s));
  const plan = await makePlan({ api, context, rows, state });
  assert.deepEqual(plan.problems, []);
  return {
    api,
    rows,
    state,
    snapshots,
    save,
    plan,
    run: (extra) =>
      applyPlan({
        api,
        context,
        plan,
        state,
        save,
        confirmPlan: plan.id,
        pilot: rows[0].external_ref,
        ...extra,
      }),
  };
}

test('CSV preserves quoting and validates money exactly, historical dates, and distinct amounts', () => {
  const rows = validated([
    record({ notes: 'Comma, and "quote"', monthly_rent: '6500.01' }),
    record({
      external_ref: 'R002',
      first_name: 'Synthetic Two',
      phone: '9000000002',
      bed: 'Bed 2',
      monthly_rent: '7250.99',
      deposit_required: '12000',
      opening_deposit_collected: '10000',
      opening_deposit_held: '9000',
    }),
  ]);
  assert.equal(rows[0].monthly_rent, '6500.01');
  assert.equal(rows[1].monthly_rent, '7250.99');
  assert.equal(rows[0].check_in_date, '2024-06-01');
});
test('duplicate phones/beds and inconsistent deposits stop offline validation', () => {
  const rs = [record(), record({ external_ref: 'R002', opening_deposit_held: '9001' })];
  const text = [COLUMNS.join(','), ...rs.map((r) => COLUMNS.map((c) => r[c]).join(','))].join('\n');
  const errors = validateCsv(text, '2026-12-05').problems;
  assert.ok(errors.some((e) => e.field === 'phone'));
  assert.ok(errors.some((e) => e.field === 'bed'));
  assert.ok(errors.some((e) => e.field === 'opening_deposit_held'));
});
test('prefilled bed rows skip safely, but partially entered residents and control characters fail', () => {
  const blank = Object.fromEntries(COLUMNS.map((c) => [c, '']));
  Object.assign(blank, {
    property_code: 'TEST-A',
    floor: 'Floor 1',
    room: 'Room 1',
    bed: 'Bed 1',
    bed_id: uuid(500),
  });
  const result = validateCsv(csv([COLUMNS, COLUMNS.map((c) => blank[c])]));
  assert.deepEqual(result.problems, []);
  assert.equal(result.rows.length, 0);
  assert.equal(result.skippedRows, 1);
  blank.first_name = 'Entered';
  assert.ok(
    validateCsv(csv([COLUMNS, COLUMNS.map((c) => blank[c])])).problems.some(
      (p) => p.field === 'phone',
    ),
  );
  const row = record({ notes: 'embedded\u0001control' });
  assert.ok(
    validateCsv(csv([COLUMNS, COLUMNS.map((c) => row[c])])).problems.some(
      (p) => p.field === 'notes',
    ),
  );
});
test('live inventory export separates properties, excludes occupied beds, and leaves all resident inputs blank', async () => {
  const api = new FakeApi();
  api.blocked.add(uuid(500));
  const inv = await inventory(api);
  const exported = await inventoryExports(api, inv, new Date('2026-12-05T12:00:00Z'));
  assert.equal(exported.properties.length, 2);
  assert.equal(exported.availability.availableBeds, 130);
  assert.equal(exported.availability.unavailableActiveBeds, 1);
  let count = 0;
  for (const p of exported.properties) {
    const text = exported.files[p.file],
      parsed = parseCsv(text);
    assert.deepEqual(parsed.shift(), COLUMNS);
    assert.equal(parsed.length, p.availableBeds);
    count += parsed.length;
    for (const values of parsed) {
      const row = Object.fromEntries(COLUMNS.map((c, i) => [c, values[i]]));
      assert.equal(row.property_code, p.code);
      assert.notEqual(row.bed_id, uuid(500));
      for (const c of COLUMNS.filter(
        (c) => !['property_code', 'floor', 'room', 'bed', 'bed_id'].includes(c),
      ))
        assert.equal(row[c], '');
    }
    const checked = validateCsv(text);
    assert.deepEqual(checked.problems, []);
    assert.equal(checked.skippedRows, parsed.length);
  }
  assert.equal(count, 130);
  assert.equal(parseCsv(exported.files['inventory-beds.csv']).length, 132);
  const example = validateCsv(exported.files['fictional-example.csv']);
  assert.ok(example.problems.some((p) => p.field === 'external_ref'));
  assert.equal(example.rows[0].monthly_rent, '6500.50');
  assert.equal(example.rows[1].monthly_rent, '7250.00');
  assert.ok(api.calls.every((c) => c[0] === 'GET'));
  const availability = api.calls.find((c) => c[1].startsWith('/bookings/beds/available'));
  const query = new URLSearchParams(availability[1].split('?')[1]);
  assert.equal(query.get('startDate'), '2026-12-05T00:00:00+05:30');
  assert.equal(query.get('endDate'), '2026-12-06T00:00:00+05:30');
});
test('spreadsheet reports neutralize formulas and parser rejects malformed CSV', () => {
  assert.ok(csv([['=cmd', '+919000000001', '@ref']]).includes("'=cmd"));
  assert.ok(validateCsv('"a"trailing').problems.length);
});
test('dry-run verifies exactly 2 properties / 9 floors / 39 rooms / 131 active beds without writes', async () => {
  const f = await fixture();
  assert.deepEqual(f.plan.inventoryCounts, [2, 9, 39, 131]);
  assert.ok(f.api.calls.every((c) => c[0] === 'GET'));
  assert.equal(f.plan.totals.opening_deposit_held, '8000.00');
  f.api.beds.pop();
  await assert.rejects(() => inventory(f.api), /Inventory counts/);
});
test('occupied bed and existing resident block the plan before any resident POST', async () => {
  const api = new FakeApi();
  api.blocked.add(uuid(500));
  api.residents.push({
    id: uuid(1000),
    phone: '+919000000001',
    firstName: 'Synthetic',
    lastName: 'One',
  });
  const plan = await makePlan({ api, context, rows: validated([record()]) });
  assert.ok(plan.problems.some((p) => p.field === 'phone'));
  assert.ok(plan.problems.some((p) => p.field === 'bed'));
  assert.ok(api.calls.every((c) => c[0] === 'GET'));
});
test('one approved pilot writes exact monthly rent, historical dates and opening deposit, then readbacks', async () => {
  const f = await fixture();
  f.api.beforeWrite = () =>
    assert.ok(f.snapshots.at(-1).entries.R001.pending, 'Intent is durable before each write');
  const result = await f.run();
  assert.equal(result.stopped, null);
  assert.deepEqual(result.imported, ['R001']);
  assert.equal(f.api.bookings[0].monthlyPrice, '6500.50');
  assert.equal(f.api.bookings[0].startDate, '2024-06-01T00:00:00+05:30');
  assert.equal(f.api.checkins[0].checkInAt, '2024-06-01T00:00:00+05:30');
  assert.equal(f.api.deposits[0].heldBalance, '8000.00');
  assert.equal(f.state.pilot.complete, true);
  assert.ok(!f.api.calls.some((c) => c[1].includes('/finance/') || c[1].endsWith('/collections')));
  const count = f.api.calls.filter((c) => c[0] !== 'GET').length;
  const replay = await f.run();
  assert.deepEqual(replay.skipped, ['R001']);
  assert.equal(f.api.calls.filter((c) => c[0] !== 'GET').length, count);
});
for (const step of ['resident', 'booking', 'admission', 'checkin'])
  test(`lost ${step} response resumes by readback, without replaying the non-idempotent POST`, async () => {
    const f = await fixture();
    f.api.drop = step;
    let r = await f.run();
    assert.equal(r.stopped.pending, step);
    assert.equal(f.state.entries.R001.complete, false);
    r = await f.run();
    assert.equal(r.stopped, null);
    assert.equal(f.api.residents.length, 1);
    assert.equal(f.api.bookings.length, 1);
    assert.equal(f.api.admissions.length, 1);
    assert.equal(f.api.checkins.length, 1);
    assert.equal(
      f.api.calls.filter(
        (c) =>
          c[0] === 'POST' &&
          c[1] ===
            {
              resident: '/residents',
              booking: '/bookings',
              admission: '/admissions',
              checkin: '/check-ins',
            }[step],
      ).length,
      1,
    );
  });
test('unknown request with no record is never blindly resent', async () => {
  const f = await fixture();
  f.api.drop = 'resident';
  f.api.dropBefore = true;
  await f.run();
  const result = await f.run();
  assert.match(result.stopped.message, /Unknown POST outcome/);
  assert.equal(f.api.calls.filter((c) => c[0] === 'POST').length, 1);
  assert.equal(f.api.residents.length, 0);
});
test('lost opening response retries the same idempotency key and does not collect deposits again', async () => {
  const f = await fixture();
  f.api.drop = 'opening';
  const first = await f.run();
  assert.equal(first.stopped.pending, 'opening');
  const r = await f.run();
  assert.equal(r.stopped, null);
  assert.equal(f.api.deposits[0].transactions.length, 1);
  const calls = f.api.calls.filter((c) => c[1].endsWith('/opening-balance'));
  assert.equal(calls.length, 2);
  assert.equal(calls[0][3]['Idempotency-Key'], calls[1][3]['Idempotency-Key']);
  assert.deepEqual(calls[0][2], calls[1][2]);
});
test('bulk cannot precede pilot review; explicit pilot approval permits only remaining residents', async () => {
  const f = await fixture([
    record(),
    record({
      external_ref: 'R002',
      first_name: 'Second',
      phone: '9000000002',
      bed: 'Bed 2',
      monthly_rent: '7000',
      deposit_required: '5000',
      opening_deposit_collected: '0',
      opening_deposit_deducted: '0',
      opening_deposit_refunded: '0',
      opening_deposit_held: '0',
      deposit_effective_date: '',
      deposit_reason: '',
    }),
  ]);
  await assert.rejects(
    () => f.run({ pilot: undefined, remaining: true, approvePilot: 'R001' }),
    /completed pilot/,
  );
  assert.equal(f.api.residents.length, 0);
  await f.run();
  await assert.rejects(
    () => f.run({ pilot: undefined, remaining: true, approvePilot: 'wrong' }),
    /explicit/,
  );
  const r = await f.run({ pilot: undefined, remaining: true, approvePilot: 'R001' });
  assert.deepEqual(r.imported, ['R002']);
  assert.deepEqual(r.skipped, ['R001']);
  assert.equal(f.api.bookings[1].monthlyPrice, '7000.00');
  assert.equal(f.api.keys.size, 1);
});
test('unsupported opening rent blocks apply until acknowledged and never generates an invoice', async () => {
  const f = await fixture([
    record({ outstanding_rent: '1250.25', rent_balance_as_of: '2026-12-05' }),
  ]);
  assert.ok(f.plan.warnings.some((w) => w.message.includes('UNSUPPORTED')));
  await assert.rejects(() => f.run(), /Opening rent is unsupported/);
  assert.equal(f.api.residents.length, 0);
  const r = await f.run({ acknowledgeExternalRent: true });
  assert.equal(r.stopped, null);
  assert.equal(r.unsupportedRent[0].imported, false);
  assert.ok(!f.api.calls.some((c) => c[1].includes('invoices') || c[1].includes('/payments')));
});
test('changed CSV, actor and plan approvals fail closed', async () => {
  const f = await fixture();
  await assert.rejects(() => f.run({ confirmPlan: 'wrong' }), /exact reviewed plan/);
  await f.run();
  await assert.rejects(
    () =>
      makePlan({
        api: f.api,
        context,
        rows: validated([record({ monthly_rent: '6800' })]),
        state: f.state,
      }),
    /CSV data changed/,
  );
  await assert.rejects(
    () =>
      applyPlan({
        api: f.api,
        context: { ...context, userId: uuid(99) },
        state: f.state,
        plan: f.plan,
        save: f.save,
        confirmPlan: f.plan.id,
        pilot: 'R001',
      }),
    /another API, organization, or owner/,
  );
});
test('a bed taken after planning stops before booking, preserving the resident for safe resume', async () => {
  const f = await fixture();
  f.api.blocked.add(uuid(500));
  const r = await f.run();
  assert.match(r.stopped.message, /no longer available/);
  assert.equal(f.api.residents.length, 1);
  assert.equal(f.api.bookings.length, 0);
  assert.equal(f.api.admissions.length, 0);
});
test('API client retries GET only, and disallows all inventory/invoice/collection writes', async () => {
  let calls = 0;
  const api = new ApiClient({
    ...context,
    delay: async () => {},
    fetchImpl: async () => {
      calls++;
      if (calls < 3) throw new Error('offline');
      return new Response(JSON.stringify({ data: { ok: true } }), {
        headers: { 'Content-Type': 'application/json' },
      });
    },
  });
  assert.deepEqual(await api.get('/auth/me'), { ok: true });
  assert.equal(calls, 3);
  for (const path of [
    '/properties',
    '/rooms/x/beds',
    '/finance/invoices',
    '/finance/payments',
    `/deposits/${uuid(3)}/collections`,
  ])
    await assert.rejects(() => api.write('POST', path, {}), /allow-list/);
  api.allowWrites = true;
  await assert.rejects(() => api.write('POST', '/finance/invoices', {}), /allow-list/);
  let writes = 0;
  api.fetch = async () => {
    writes++;
    throw new Error('lost response');
  };
  await assert.rejects(
    () => api.write('POST', '/residents', {}),
    (e) => e instanceof ApiError && e.uncertain,
  );
  assert.equal(writes, 1);
});
test('API pagination reads every page and fails closed when page shape changes', async () => {
  let page = 0;
  const api = new ApiClient({
    ...context,
    fetchImpl: async () =>
      new Response(JSON.stringify({ data: { items: [{ id: uuid(++page) }], totalPages: 2 } })),
  });
  assert.equal((await api.all('/residents')).length, 2);
  api.fetch = async () => new Response(JSON.stringify({ data: [] }));
  await assert.rejects(() => api.all('/residents'), /paginated/);
});

test('CLI uses real HTTP, private durable files, CSRF, pilot review and a write-free replay against a local API fixture', async () => {
  const api = new FakeApi();
  api.allowWrites = true;
  const server = createServer(async (req, res) => {
    try {
      assert.ok(req.headers.cookie?.includes('nook_session=synthetic-session'));
      const url = new URL(req.url, 'http://localhost'),
        route = url.pathname.replace(/^\/api\/v1/, '');
      let data;
      if (route === '/auth/me')
        data = {
          user: {
            id: context.userId,
            role: 'OWNER',
            passwordChangeRequired: false,
            organization: { id: context.organizationId, name: context.organizationName },
          },
        };
      else if (route === '/auth/csrf') {
        res.setHeader('Set-Cookie', 'nook_csrf=synthetic-csrf; Path=/');
        data = { csrfToken: 'synthetic-csrf' };
      } else if (req.method === 'GET') {
        if (['/residents', '/bookings', '/admissions', '/check-ins'].includes(route)) {
          const page = Number(url.searchParams.get('page')),
            limit = Number(url.searchParams.get('limit'));
          url.searchParams.delete('page');
          url.searchParams.delete('limit');
          const list = await api.all(route + (url.search ? '?' + url.searchParams : ''));
          data = {
            items: list.slice((page - 1) * limit, page * limit),
            total: list.length,
            totalPages: Math.ceil(list.length / limit),
          };
        } else data = await api.get(route + url.search);
      } else {
        assert.equal(req.headers['x-csrf-token'], 'synthetic-csrf');
        let raw = '';
        for await (const chunk of req) raw += chunk;
        data = await api.write(req.method, route, JSON.parse(raw), {
          'Idempotency-Key': req.headers['idempotency-key'],
        });
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data }));
    } catch (e) {
      res.statusCode = e.status || 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ code: 'LOCAL_FIXTURE_FAILURE' }));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const dir = mkdtempSync(join(tmpdir(), 'nook-onboarding-api-test-')),
    out = join(dir, 'private-output'),
    file = join(dir, 'residents.csv'),
    session = join(dir, 'session.json');
  const target = `http://127.0.0.1:${server.address().port}/api/v1`;
  writeFileSync(
    session,
    JSON.stringify({
      api: target,
      origin: context.origin,
      cookie: 'nook_session=synthetic-session',
    }),
    { mode: 0o600 },
  );
  const rows = [
    record(),
    record({
      external_ref: 'R002',
      phone: '9000000002',
      first_name: 'Synthetic Two',
      bed: 'Bed 2',
      monthly_rent: '7250.99',
    }),
  ];
  writeFileSync(
    file,
    [COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => `"${r[c]}"`).join(','))].join('\n'),
    { mode: 0o600 },
  );
  const cli = fileURLToPath(new URL('./onboard-existing-residents.mjs', import.meta.url));
  async function run(mode, ...extra) {
    const args = [
      cli,
      mode,
      '--api',
      target,
      '--origin',
      context.origin,
      '--session-file',
      session,
      '--out',
      out,
      '--file',
      file,
      ...extra,
    ];
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, args, {
        env: { ...process.env, NOOK_IMPORT_EMAIL: '', NOOK_IMPORT_PASSWORD: '' },
      });
      let output = '';
      child.stdout.on('data', (c) => (output += c));
      child.stderr.on('data', (c) => (output += c));
      child.once('error', reject);
      child.once('close', (code) => resolve({ code, output }));
    });
  }
  try {
    let r = await run('validate');
    assert.equal(r.code, 0, r.output);
    assert.equal(api.calls.length, 0);
    r = await run('inventory');
    assert.equal(r.code, 0, r.output);
    assert.ok(readFileSync(join(out, 'inventory-beds.csv'), 'utf8').includes(uuid(500)));
    r = await run('inventory');
    assert.notEqual(r.code, 0);
    assert.match(r.output, /already exists/);
    const before = api.calls.length;
    r = await run('plan', '--organization-id', uuid(999));
    assert.notEqual(r.code, 0);
    assert.match(r.output, /Authenticated organization differs/);
    assert.equal(api.calls.length, before);
    r = await run('plan');
    assert.equal(r.code, 0, r.output);
    assert.ok(api.calls.every((c) => c[0] === 'GET'));
    const plan = r.output.match(/plan ([0-9a-f]{24})/)[1];
    r = await run('apply', '--confirm-plan', plan, '--pilot', 'R001');
    assert.equal(r.code, 0, r.output);
    assert.equal(api.residents.length, 1);
    r = await run('apply', '--confirm-plan', plan, '--remaining');
    assert.notEqual(r.code, 0);
    assert.equal(api.residents.length, 1);
    r = await run('apply', '--confirm-plan', plan, '--remaining', '--approve-pilot', 'R001');
    assert.equal(r.code, 0, r.output);
    assert.equal(api.residents.length, 2);
    assert.equal(api.admissions.length, 2);
    const count = api.calls.filter((c) => c[0] !== 'GET').length;
    r = await run('apply', '--confirm-plan', plan, '--remaining', '--approve-pilot', 'R001');
    assert.equal(r.code, 0, r.output);
    assert.equal(api.calls.filter((c) => c[0] !== 'GET').length, count);
    assert.equal(statSync(out).mode & 0o077, 0);
    assert.equal(statSync(join(out, 'journal.json')).mode & 0o077, 0);
    assert.equal(
      JSON.parse(readFileSync(join(out, 'journal.json'), 'utf8')).entries.R002.complete,
      true,
    );
    assert.ok(
      !api.calls.some(
        (c) =>
          c[0] !== 'GET' &&
          (c[1].includes('/finance/') ||
            c[1].includes('/properties') ||
            c[1].endsWith('/collections')),
      ),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
