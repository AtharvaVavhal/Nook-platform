/* eslint-disable @typescript-eslint/no-explicit-any -- supertest responses and Prisma stubs are untyped */
// V2.5a, database-free: the management switch, tenant-safe counts, allow-listed responses, headers, CORS and cookies.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp, isOriginAllowed } from '../src/app.setup.js';
import { PLATFORM_MANAGEMENT_KEY, ROUTE_ACCESS_KEY } from '../src/auth/permissions.js';
import { loadRuntimeConfig, parsePlatformManagement } from '../src/config.js';
import { platformCookieOptions } from '../src/platform/platform.controller.js';
import { InsightsService, paginate, whole } from '../src/platform/insights.service.js';
import { SystemHealthService } from '../src/platform/system-health.service.js';
import { summarize, type Facts } from '../src/platform/platform-stats.js';
import { concretePath, listRoutes, type RouteInfo } from './route-inventory.js';

const ADMIN = 'https://admin.example.test';
const WEB = 'https://app.example.test';
const RESIDENT = 'https://resident.example.test';

// ---------------------------------------------------------------- configuration

test('PLATFORM_MANAGEMENT_ENABLED is off unless it is exactly true', () => {
  for (const off of [undefined, '', '  ', 'false'])
    assert.equal(parsePlatformManagement(off), false);
  assert.equal(parsePlatformManagement('true'), true);
  for (const bad of ['TRUE', '1', 'yes', 'on', 'truee'])
    assert.throws(() => parsePlatformManagement(bad), /PLATFORM_MANAGEMENT_ENABLED/);
  assert.equal(loadRuntimeConfig({ APP_ENV: 'test' }).platformManagementEnabled, false);
  assert.equal(
    loadRuntimeConfig({ APP_ENV: 'test', PLATFORM_MANAGEMENT_ENABLED: 'true' })
      .platformManagementEnabled,
    true,
  );
});

// ---------------------------------------------------------------- counts

const at = (day: number) => new Date(Date.UTC(2026, 0, day));
const facts = (): Facts => ({
  organizations: [
    { id: 'orgA', name: 'Alpha Stays', state: 'ACTIVE', createdAt: at(1) },
    { id: 'orgB', name: 'Beta Living', state: 'ACTIVE', createdAt: at(2) },
    { id: 'orgC', name: 'Closed Hostel', state: 'DISABLED', createdAt: at(3) },
  ],
  properties: [
    { id: 'pA1', organizationId: 'orgA', name: 'A Main', code: 'A1', createdAt: at(1) },
    { id: 'pA2', organizationId: 'orgA', name: 'A Annex', code: 'A2', createdAt: at(1) },
    { id: 'pB1', organizationId: 'orgB', name: 'B Main', code: 'B1', createdAt: at(2) },
    { id: 'pC1', organizationId: 'orgC', name: 'C Main', code: 'C1', createdAt: at(3) },
  ],
  roomsByProperty: new Map([
    ['pA1', 2],
    ['pB1', 1],
    ['pC1', 3],
  ]),
  beds: [
    { id: 'a1', propertyId: 'pA1', outOfService: false }, // occupied
    { id: 'a2', propertyId: 'pA1', outOfService: true }, // out of service, empty
    { id: 'a3', propertyId: 'pA1', outOfService: false }, // vacant
    { id: 'b1', propertyId: 'pB1', outOfService: false }, // occupied
    { id: 'b2', propertyId: 'pB1', outOfService: true }, // occupied although out of service
    { id: 'c1', propertyId: 'pC1', outOfService: false }, // occupied, but the organization is disabled
    { id: 'x1', propertyId: 'archived-property', outOfService: false }, // not counted anywhere
  ],
  occupiedBedIds: new Set(['a1', 'b1', 'b2', 'c1', 'ghost-bed']),
  residentsByOrganization: new Map([
    ['orgA', 1],
    ['orgB', 2],
    ['orgC', 1],
  ]),
});

test('counts are per organization and never mix tenants', () => {
  const stats = summarize(facts());
  const a = stats.organizations.find((o) => o.organization.id === 'orgA')!;
  const b = stats.organizations.find((o) => o.organization.id === 'orgB')!;
  assert.deepEqual(a.inventory, {
    rooms: 2,
    capacity: 3,
    occupied: 1,
    vacant: 1,
    outOfService: 1,
    occupancyPercent: 33.3,
  });
  assert.deepEqual(
    a.properties.map((p) => p.property.id),
    ['pA2', 'pA1'],
  ); // sorted by name: Annex, Main
  assert.equal(a.properties[0]!.inventory.capacity, 0);
  assert.equal(a.properties[0]!.inventory.occupancyPercent, 0);
  assert.deepEqual(b.inventory, {
    rooms: 1,
    capacity: 2,
    occupied: 2,
    vacant: 0,
    outOfService: 0, // an occupied bed is occupied, not out of service
    occupancyPercent: 100,
  });
  assert.equal(a.activeResidents, 1);
  assert.equal(b.activeResidents, 2);
});

test('platform totals leave out disabled organizations; ghost and orphan beds count nowhere', () => {
  const { totals } = summarize(facts());
  assert.deepEqual(totals, {
    rooms: 3,
    capacity: 5,
    occupied: 3,
    vacant: 1,
    outOfService: 1,
    occupancyPercent: 60,
    activeResidents: 3,
    properties: 3,
  });
  assert.equal(totals.occupied + totals.vacant + totals.outOfService, totals.capacity);
});

test('an empty platform has zero counts, not errors', () => {
  const { totals, organizations } = summarize({
    organizations: [],
    properties: [],
    roomsByProperty: new Map(),
    beds: [],
    occupiedBedIds: new Set(),
    residentsByOrganization: new Map(),
  });
  assert.equal(organizations.length, 0);
  assert.equal(totals.capacity + totals.occupied + totals.activeResidents, 0);
  assert.equal(totals.occupancyPercent, 0);
});

test('pagination clamps hostile input', () => {
  assert.equal(whole('abc', 25, 100), 25);
  assert.equal(whole('-1', 25, 100), 25);
  assert.equal(whole('0', 25, 100), 25);
  assert.equal(whole('1e3', 25, 100), 25);
  assert.equal(whole('9999', 25, 100), 100);
  assert.equal(whole(['5'], 25, 100), 25);
  const rows = Array.from({ length: 60 }, (_, i) => i);
  assert.deepEqual(paginate(rows, '2', '25').items.slice(0, 2), [25, 26]);
  assert.equal(paginate(rows, '99', '25').page, 3); // past the end shows the last page
  assert.equal(paginate(rows, undefined, '1000').pageSize, 100);
  assert.equal(paginate([], '5', undefined).page, 1);
});

// ---------------------------------------------------------------- allow-listed responses

/** A database double that returns MORE than was asked for, as if a query had selected sensitive columns. */
const leaky = () => {
  const extra = {
    contactPhone: '+919999900001',
    contactEmail: 'owner@leak.test',
    contactName: 'Leaky Owner',
    suspensionReason: 'private reason',
    firstName: 'Zubin Qwerty',
    phone: '+919999900002',
  };
  const data = facts();
  return {
    db: {
      organization: {
        findMany: async () =>
          data.organizations.map((o) => ({
            ...extra,
            id: o.id,
            name: o.name,
            createdAt: o.createdAt,
            status: o.state === 'DISABLED' ? 'DISABLED' : 'ACTIVE',
            suspendedAt: null,
            pendingActivation: false,
          })),
      },
      property: { findMany: async () => data.properties.map((p) => ({ ...extra, ...p })) },
      room: {
        groupBy: async () =>
          [...data.roomsByProperty].map(([propertyId, n]) => ({ propertyId, _count: { _all: n } })),
      },
      bed: {
        findMany: async () =>
          data.beds.map((b) => ({
            id: b.id,
            propertyId: b.propertyId,
            operationalStatus: b.outOfService ? 'OUT_OF_SERVICE' : 'IN_SERVICE',
            price: '4500',
          })),
      },
      checkIn: {
        findMany: async () =>
          [...data.occupiedBedIds].map((bedId) => ({
            bedId,
            ...extra,
            booking: { effectiveAssignments: [] },
          })),
      },
      resident: {
        groupBy: async () =>
          [...data.residentsByOrganization].map(([organizationId, n]) => ({
            organizationId,
            _count: { _all: n },
          })),
      },
      $queryRaw: async () => [{ '?column?': 1 }],
    },
  };
};

const keys = (value: object) => Object.keys(value).sort();
const INVENTORY = [
  'bedCapacity',
  'occupancyPercent',
  'occupiedBeds',
  'outOfServiceBeds',
  'rooms',
  'vacantBeds',
];
const PROPERTY = ['code', 'createdAt', 'id', 'name', ...INVENTORY].sort();
const ORGANIZATION = [
  'activeResidents',
  'createdAt',
  'id',
  'name',
  'propertyCount',
  'state',
  ...INVENTORY,
].sort();

test('platform responses contain exactly the allowed fields and no customer detail', async () => {
  const service = new InsightsService(leaky() as any);
  const overview = await service.overview();
  assert.deepEqual(
    keys(overview),
    [
      'activeResidents',
      'asOf',
      'organizations',
      'properties',
      'recentOrganizations',
      'revenue',
      'subscriptions',
      ...INVENTORY,
    ].sort(),
  );
  assert.deepEqual(keys(overview.organizations), [
    'active',
    'disabled',
    'onboarding',
    'suspended',
    'total',
  ]);
  for (const recent of overview.recentOrganizations)
    assert.deepEqual(keys(recent), ['createdAt', 'id', 'name', 'propertyCount', 'state']);
  // Revenue and subscriptions are reported as not configured, never as a number.
  assert.deepEqual(overview.revenue, { status: 'NOT_CONFIGURED' });
  assert.deepEqual(overview.subscriptions, { status: 'NOT_CONFIGURED' });

  const list = await service.organizations(undefined, undefined, undefined, undefined);
  assert.deepEqual(keys(list), ['items', 'page', 'pageSize', 'total']);
  for (const row of list.items) assert.deepEqual(keys(row), ORGANIZATION);

  const detail = await service
    .organization('00000000-0000-4000-8000-000000000000')
    .catch((e: unknown) => e);
  assert.equal((detail as { getStatus?: () => number }).getStatus?.(), 404);

  const properties = await service.properties(undefined, undefined, undefined, undefined);
  for (const row of properties.items) {
    assert.deepEqual(keys(row), [...PROPERTY, 'organization'].sort());
    assert.deepEqual(keys(row.organization), ['id', 'name']);
  }

  const checker = new SystemHealthService(
    { db: { organization: { findFirst: async () => ({}) } } } as any,
    null,
  );
  checker.fetcher = async () => new Response(null, { status: 200 });
  const health = await checker.check(true);
  assert.deepEqual(keys(health), ['cachedForSeconds', 'checkedAt', 'components', 'platform']);

  const everything = JSON.stringify([overview, list, properties, health]);
  for (const secret of [
    '+9199999',
    'leak.test',
    'Leaky Owner',
    'private reason',
    'Zubin Qwerty',
    '4500',
    'postgres',
  ]) {
    assert.ok(!everything.includes(secret), `leaked ${secret}`);
  }
});

test('organization detail adds only the property summary', async () => {
  // organization() only accepts UUIDs, so give the fixture UUID ids.
  const data = leaky();
  const id = '11111111-1111-4111-8111-111111111111';
  (data.db.organization as any).findMany = async () => [
    {
      id,
      name: 'Only Org',
      status: 'ACTIVE',
      suspendedAt: null,
      pendingActivation: false,
      createdAt: at(1),
      contactPhone: '+91 1',
    },
  ];
  (data.db.property as any).findMany = async () => [
    { id: 'p', organizationId: id, name: 'P', code: 'P1', createdAt: at(1), contactPhone: '+91 2' },
  ];
  const detail = await new InsightsService(data as any).organization(id);
  assert.deepEqual(keys(detail), [...ORGANIZATION, 'properties'].sort());
  assert.deepEqual(keys(detail.properties[0]!), PROPERTY);
  assert.ok(!JSON.stringify(detail).includes('+91'));
});

test('search and status filters narrow the directory; the page is bounded', async () => {
  const service = new InsightsService(leaky() as any);
  assert.deepEqual(
    (await service.organizations('beta', undefined, undefined, undefined)).items.map((o) => o.id),
    ['orgB'],
  );
  assert.deepEqual(
    (await service.organizations(undefined, 'DISABLED', undefined, undefined)).items.map(
      (o) => o.id,
    ),
    ['orgC'],
  );
  const one = await service.organizations(undefined, undefined, '2', '1');
  assert.equal(one.items.length, 1);
  assert.equal(one.total, 3);
  assert.equal(one.page, 2);
});

// ---------------------------------------------------------------- the running API

let app: INestApplication;
let server: ReturnType<typeof request>;
let routes: RouteInfo[];
const saved: Record<string, string | undefined> = {};
const ENV = {
  APP_ENV: 'test',
  WEB_ORIGIN: WEB,
  RESIDENT_WEB_ORIGIN: RESIDENT,
  RESIDENT_OTP_SECRET: randomBytes(32).toString('base64'),
  RESIDENT_SMS_PROVIDER: 'mock',
  PLATFORM_WEB_ORIGIN: ADMIN,
  PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
  PLATFORM_MANAGEMENT_ENABLED: undefined as string | undefined,
};

test.before(async () => {
  for (const [key, value] of Object.entries(ENV)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  assert.equal(loadRuntimeConfig().databaseUrl, undefined, 'this test must run without a database');
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: true });
  configureApp(app, loadRuntimeConfig());
  await app.init();
  await app.listen(0);
  server = request(`http://localhost:${(app.getHttpServer() as any).address().port}`);
  routes = listRoutes(app);
});

test.after(async () => {
  await app.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const platformRoutes = () => routes.filter((r) => r.path.startsWith('/platform/'));
const isManagement = (r: RouteInfo) =>
  Reflect.getMetadata(PLATFORM_MANAGEMENT_KEY, r.handlerFn) === true ||
  Reflect.getMetadata(PLATFORM_MANAGEMENT_KEY, r.target) === true;
const label = (r: RouteInfo) => `${r.method} ${r.path}`;

/** The only platform routes that work while management is off: account security, read-only figures and sign-out. */
const ALWAYS_ON = [
  'GET /platform/audit-events',
  'GET /platform/auth/csrf',
  'GET /platform/auth/me',
  'GET /platform/backups',
  'GET /platform/health',
  'GET /platform/organizations',
  'GET /platform/organizations/:id',
  'GET /platform/overview',
  'GET /platform/properties',
  'GET /platform/sessions',
  'POST /platform/auth/login',
  'POST /platform/auth/logout',
  'POST /platform/auth/mfa/enroll',
  'POST /platform/auth/mfa/verify',
  'POST /platform/auth/password',
  'POST /platform/auth/step-up',
  'POST /platform/recovery-codes',
  'POST /platform/sessions/:id/revoke',
];

test('every platform route is either on the short always-on list or behind the management switch', () => {
  const open = platformRoutes()
    .filter((r) => !isManagement(r))
    .map(label)
    .sort();
  assert.deepEqual(open, ALWAYS_ON);
  // A write route that is not account security can never be added without the switch.
  const writesOpen = platformRoutes().filter((r) => r.method !== 'GET' && !isManagement(r));
  for (const route of writesOpen) assert.ok(ALWAYS_ON.includes(label(route)), label(route));
  // Everything customer-changing is gated: hostels, owners, accounts.
  const gated = platformRoutes().filter(isManagement).map(label);
  assert.ok(gated.length >= 12, `only ${gated.length} gated routes`);
  for (const route of platformRoutes().filter((r) => /\/(hostels|accounts)/.test(r.path)))
    assert.ok(isManagement(route), label(route));
  // Every platform route still declares its access.
  for (const route of platformRoutes())
    assert.equal((Reflect.getMetadata(ROUTE_ACCESS_KEY, route.handlerFn) as any)?.kind, 'platform');
});

test('every management route has the right stage: reads need a session, every change needs a fresh second factor', () => {
  for (const route of platformRoutes().filter(isManagement)) {
    const access = Reflect.getMetadata(ROUTE_ACCESS_KEY, route.handlerFn) as { stage: string };
    assert.equal(access.stage, route.method === 'GET' ? 'active' : 'sensitive', label(route));
  }
});

test('no platform route can delete, and customer data has no delete or update-in-place verb', () => {
  const verbs = new Set(platformRoutes().map((r) => r.method));
  assert.deepEqual([...verbs].sort(), ['GET', 'POST']);
  for (const route of platformRoutes())
    assert.doesNotMatch(route.path, /delete|remove|destroy|purge/i, label(route));
});

test('the V2.5b customer routes exist and are all behind the management switch', () => {
  const wanted = [
    'POST /platform/hostels/:id/managers',
    'POST /platform/hostels/:id/properties',
    'GET /platform/hostels/:id/history',
  ];
  const gated = platformRoutes().filter(isManagement).map(label);
  for (const route of wanted) assert.ok(gated.includes(route), `${route} is gated`);
});

const call = (route: RouteInfo, headers: Record<string, string> = {}, session = true) => {
  const verb = route.method.toLowerCase() as 'get' | 'post';
  const target = (server as any)[verb] as (path: string) => any;
  const r = target
    .call(server, `/api/v1${concretePath(route.path)}`)
    .set('Origin', ADMIN)
    .set('Cookie', `${session ? 'nook_platform_session=forged; ' : ''}nook_platform_csrf=x`);
  for (const [name, value] of Object.entries(headers)) r.set(name, value);
  return verb === 'get' ? r : r.send({});
};

test('while management is off, every management route answers 404 — to anyone, with any cookie, even a valid-looking one', async () => {
  for (const route of platformRoutes().filter(isManagement)) {
    const res = await call(route, { 'X-CSRF-Token': 'x' });
    assert.equal(res.status, 404, label(route));
    assert.equal(res.body?.data, undefined);
  }
});

test('switching management on only removes the 404: the usual sign-in checks then apply', async () => {
  process.env.PLATFORM_MANAGEMENT_ENABLED = 'true';
  try {
    for (const route of platformRoutes().filter(isManagement)) {
      const res = await call(route, { 'X-CSRF-Token': 'x' }, false);
      assert.ok([401, 403].includes(res.status), `${label(route)} -> ${res.status}`);
    }
    // And a typo cannot silently enable anything: the API refuses to read the setting.
    process.env.PLATFORM_MANAGEMENT_ENABLED = 'TRUE';
    assert.throws(() => loadRuntimeConfig());
  } finally {
    delete process.env.PLATFORM_MANAGEMENT_ENABLED;
  }
  assert.equal((await call(platformRoutes().find(isManagement)!)).status, 404);
});

test('read-only platform routes need a full platform session and the exact admin origin', async () => {
  for (const path of ['overview', 'organizations', 'properties', 'health', 'organizations/abc']) {
    const anonymous = await (server as any).get(`/api/v1/platform/${path}`).set('Origin', ADMIN);
    assert.equal(anonymous.status, 401, path);
    for (const origin of [WEB, RESIDENT, 'https://evil.example.test']) {
      const wrong = await (server as any).get(`/api/v1/platform/${path}`).set('Origin', origin);
      assert.equal(wrong.status, 403, `${path} from ${origin}`);
      assert.equal(wrong.headers['access-control-allow-origin'], undefined);
    }
  }
});

test('a staff or resident cookie means nothing on a platform route', async () => {
  for (const cookie of ['nook_session=anything', 'nook_resident_session=anything']) {
    const res = await (server as any)
      .get('/api/v1/platform/overview')
      .set('Origin', ADMIN)
      .set('Cookie', cookie);
    assert.equal(res.status, 401, cookie);
  }
});

// ---------------------------------------------------------------- headers, CORS, cookies

test('platform responses carry the security headers and are never cached', async () => {
  const res = await (server as any).get('/api/v1/platform/auth/csrf').set('Origin', ADMIN);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.match(res.headers['strict-transport-security'], /max-age=\d+/);
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.ok(res.headers['content-security-policy']);
  assert.match(res.headers['referrer-policy'], /no-referrer/);
});

const preflight = (origin: string, path: string) =>
  (server as any)
    .options(`/api/v1${path}`)
    .set('Origin', origin)
    .set('Access-Control-Request-Method', 'POST')
    .set('Access-Control-Request-Headers', 'content-type,x-csrf-token');

test('CORS: only the exact admin origin may call platform routes, and only platform routes', async () => {
  const ok = await preflight(ADMIN, '/platform/auth/login');
  assert.equal(ok.headers['access-control-allow-origin'], ADMIN);
  assert.equal(ok.headers['access-control-allow-credentials'], 'true');
  assert.match(ok.headers['vary'], /Origin/i);
  for (const origin of [
    WEB,
    RESIDENT,
    'https://evil.example.test',
    `${ADMIN}.evil.test`,
    `${ADMIN}/`,
    ADMIN.replace('https', 'http'),
    'null',
  ]) {
    const res = await preflight(origin, '/platform/auth/login');
    assert.equal(res.headers['access-control-allow-origin'], undefined, origin);
    assert.equal(res.headers['access-control-allow-credentials'], undefined, origin);
  }
  // The admin origin cannot reach staff or resident routes.
  for (const path of ['/residents', '/auth/login', '/me', '/resident-auth/otp/request']) {
    const res = await preflight(ADMIN, path);
    assert.equal(res.headers['access-control-allow-origin'], undefined, path);
  }
  // The staff and resident origins keep working where they did.
  assert.equal((await preflight(WEB, '/residents')).headers['access-control-allow-origin'], WEB);
  assert.equal(
    (await preflight(RESIDENT, '/resident-auth/otp/request')).headers[
      'access-control-allow-origin'
    ],
    RESIDENT,
  );
  const cfg = { webOrigin: WEB, residentWebOrigin: RESIDENT, platformWebOrigin: ADMIN };
  assert.equal(
    isOriginAllowed({ webOrigin: WEB, residentWebOrigin: RESIDENT }, ADMIN, '/api/v1/platform/x'),
    false,
  );
  assert.equal(isOriginAllowed(cfg, WEB, '/api/v1/PLATFORM/overview'), false); // case tricks do not escape the rule
});

const cookiesOf = (res: any): string[] => res.headers['set-cookie'] ?? [];

test('platform cookies are HttpOnly, SameSite=Strict, host-only and scoped to the platform path', async () => {
  const res = await (server as any).get('/api/v1/platform/auth/csrf').set('Origin', ADMIN);
  const [csrf] = cookiesOf(res);
  assert.ok(csrf?.startsWith('nook_platform_csrf='));
  assert.match(csrf!, /; HttpOnly/);
  assert.match(csrf!, /; SameSite=Strict/);
  assert.match(csrf!, /; Path=\/api\/v1\/platform(;|$)/);
  assert.doesNotMatch(csrf!, /Domain=/i);
  assert.doesNotMatch(csrf!, /SameSite=None/i);
});

test('in production the platform cookies are also Secure, and in every environment locked down', () => {
  const production = loadRuntimeConfig({
    APP_ENV: 'production',
    WEB_ORIGIN: WEB,
    TRUST_PROXY_HOPS: '1',
    DATABASE_URL: 'postgresql://app:secret@db.example.test:5432/nook?sslmode=verify-full',
  });
  assert.deepEqual(platformCookieOptions(1000, production), {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/api/v1/platform',
    maxAge: 1000,
  });
  const development = platformCookieOptions(1000, loadRuntimeConfig({ APP_ENV: 'development' }));
  assert.equal(development.secure, false);
  assert.equal(development.httpOnly, true);
  assert.equal(development.sameSite, 'strict');
  assert.equal('domain' in development, false); // host-only: never shared with another subdomain
});
