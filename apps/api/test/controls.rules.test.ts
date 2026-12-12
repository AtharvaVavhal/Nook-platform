/* eslint-disable @typescript-eslint/no-explicit-any -- hand-written fakes for the Prisma client */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { PERMISSION_MODULE, PERMISSIONS } from '../src/auth/permissions.js';
import {
  FEATURES,
  MODULES,
  effectiveFeature,
  isModuleEnabled,
  moduleState,
  readOverrides,
} from '../src/controls/registry.js';
import {
  BACKUP_JOBS,
  BackupsService,
  RESTORE_DRILLS,
  nextDailyRun,
} from '../src/platform/backups.service.js';
import { SystemHealthService, classify } from '../src/platform/system-health.service.js';

test('core modules are always on; built optional modules are on until switched off; unbuilt modules are never on', () => {
  for (const m of MODULES) {
    const off = isModuleEnabled(m.key, [m.key]); // the key is "disabled" for this hostel
    if (m.kind === 'CORE') {
      assert.equal(moduleState(m.key, [m.key]), 'CORE', m.key);
      assert.equal(off, true, `${m.key} must stay on even if it is listed as disabled`);
    }
    if (m.kind === 'OPTIONAL') {
      assert.equal(moduleState(m.key, []), 'ENABLED');
      assert.equal(moduleState(m.key, [m.key]), 'DISABLED');
      assert.equal(off, false);
    }
    if (m.kind === 'COMING_SOON') {
      assert.equal(moduleState(m.key, []), 'COMING_SOON');
      assert.equal(isModuleEnabled(m.key, []), false);
    }
  }
  assert.throws(() => moduleState('NOT_A_MODULE', []));
});

test('the catalogue lists exactly the modules that were asked for, and the three core ones', () => {
  assert.deepEqual(
    MODULES.map((m) => m.name),
    [
      'Resident management',
      'Room and bed management',
      'Rent management',
      'Digital agreements',
      'Resident portal',
      'Complaints and maintenance',
      'Nook Gate',
      'Nook Connect',
      'Nook Payments',
      'Nook Insights',
    ],
  );
  assert.deepEqual(
    MODULES.filter((m) => m.kind === 'CORE').map((m) => m.key),
    ['RESIDENT_MANAGEMENT', 'ROOM_BED_MANAGEMENT', 'RENT_MANAGEMENT'],
  );
  assert.ok(
    MODULES.filter((m) => m.kind === 'COMING_SOON').every((m) => /not built/i.test(m.description)),
  );
});

test('only optional, built modules are attached to a permission; no core permission can be switched off', () => {
  for (const [permission, module] of Object.entries(PERMISSION_MODULE)) {
    assert.ok(PERMISSIONS.includes(permission as never), permission);
    assert.equal(
      MODULES.find((m) => m.key === module)?.kind,
      'OPTIONAL',
      `${permission} -> ${module}`,
    );
  }
});

test('feature precedence: the hostel override beats the global state, which beats the default', () => {
  assert.equal(effectiveFeature('ON', undefined), true);
  assert.equal(effectiveFeature('OFF', undefined), false);
  assert.equal(
    effectiveFeature('PILOT', undefined),
    false,
    'a pilot reaches only hostels that were given access',
  );
  assert.equal(effectiveFeature('BETA', undefined), false);
  assert.equal(effectiveFeature('PILOT', true), true);
  assert.equal(effectiveFeature('BETA', true), true);
  assert.equal(
    effectiveFeature('ON', false),
    false,
    'a hostel can be held back while the flag is on',
  );
  assert.equal(effectiveFeature('OFF', true), true, 'and given early access while it is off');
  assert.ok(
    FEATURES.every((f) => f.defaultState === 'OFF'),
    'new features start off',
  );
});

test('stored overrides are read defensively: only registry keys and only booleans', () => {
  assert.deepEqual(
    readOverrides({ 'insights-preview': true, nope: true, 'subscription-management': 'yes' }),
    { 'insights-preview': true },
  );
  for (const junk of [null, undefined, 'x', 3, [], [true]])
    assert.deepEqual(readOverrides(junk), {});
});

test('a measurement becomes a status without guessing', () => {
  assert.equal(classify({ ok: true, ms: 20 }, 500), 'OPERATIONAL');
  assert.equal(classify({ ok: true, ms: 501 }, 500), 'DEGRADED');
  assert.equal(classify({ ok: false, ms: 1 }, 500), 'UNAVAILABLE');
});

function health(opts: {
  fetcher: typeof fetch;
  storage?: any;
  sms?: string;
  databaseFails?: boolean;
}) {
  Object.assign(process.env, {
    APP_ENV: 'test',
    WEB_ORIGIN: 'http://localhost:5173',
    PLATFORM_WEB_ORIGIN: 'http://localhost:5175',
    PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
  });
  delete process.env.RESIDENT_WEB_ORIGIN;
  if (opts.sms) process.env.RESIDENT_SMS_PROVIDER = opts.sms;
  else delete process.env.RESIDENT_SMS_PROVIDER;
  const prisma = {
    db: {
      organization: {
        findFirst: async () => {
          if (opts.databaseFails) throw new Error('connection refused at 10.0.0.5:5432');
          return {};
        },
      },
    },
  };
  const service = new SystemHealthService(prisma as any, opts.storage ?? null);
  service.fetcher = opts.fetcher;
  return service;
}
const ok = (async () => new Response(null, { status: 200 })) as typeof fetch;
const byKey = (r: Awaited<ReturnType<SystemHealthService['check']>>) =>
  Object.fromEntries(r.components.map((c) => [c.key, c]));

test('system health reports what it measured: real statuses, response times, no invented values', async () => {
  const r = byKey(await health({ fetcher: ok }).check(true));
  assert.equal(r.api!.status, 'OPERATIONAL');
  assert.equal(r.database!.status, 'OPERATIONAL');
  assert.equal(typeof r.database!.responseMs, 'number');
  assert.equal(r.staff!.status, 'OPERATIONAL');
  assert.equal(r.admin!.status, 'OPERATIONAL');
  assert.equal(r.resident!.status, 'NOT_CONFIGURED', 'an address that is not set is not "down"');
  assert.equal(r.storage!.status, 'NOT_CONFIGURED');
  assert.equal(r.notifications!.status, 'NOT_CONFIGURED');
  assert.equal(r.backups!.status, 'UNKNOWN');
  assert.equal(r.backups!.lastSuccessAt, null);
  assert.equal(
    r.notifications!.lastSuccessAt,
    null,
    'never a success time for something that was not checked',
  );
  const text = JSON.stringify(r);
  assert.ok(!/uptime.?percent|99\.\d|%/.test(text), 'no uptime percentage');
});

test('a failing dependency is Unavailable and its error text never reaches the page', async () => {
  const bad = (async () => {
    throw new Error('connect ECONNREFUSED 10.1.2.3:443');
  }) as typeof fetch;
  const text = await health({ fetcher: bad, databaseFails: true }).check(true);
  const r = byKey(text);
  assert.equal(r.database!.status, 'UNAVAILABLE');
  assert.equal(r.staff!.status, 'UNAVAILABLE');
  assert.equal(r.admin!.status, 'UNAVAILABLE');
  assert.equal(r.staff!.lastSuccessAt, null);
  assert.ok(!JSON.stringify(text).includes('10.'), 'no address from an error message');
  const five = (async () => new Response(null, { status: 503 })) as typeof fetch;
  assert.equal(byKey(await health({ fetcher: five }).check(true)).staff!.status, 'UNAVAILABLE');
});

test('last successful check is kept when a later check fails', async () => {
  let up = true;
  const flaky = (async () => {
    if (!up) throw new Error('down');
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const service = health({ fetcher: flaky });
  const first = byKey(await service.check(true)).staff!;
  assert.equal(first.status, 'OPERATIONAL');
  up = false;
  (service as any).cached = null;
  const second = byKey(await service.check(true)).staff!;
  assert.equal(second.status, 'UNAVAILABLE');
  assert.equal(second.lastSuccessAt, first.lastSuccessAt);
  assert.ok(second.lastCheckedAt! >= first.lastCheckedAt!);
});

test('checks are cached, and "check again" cannot hammer the dependencies', async () => {
  let calls = 0;
  const counting = (async () => {
    calls += 1;
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  const service = health({ fetcher: counting });
  await service.check();
  const after = calls;
  await service.check();
  await service.check(true);
  assert.equal(calls, after, 'inside the cache window nothing is probed again');
  await Promise.all([((service as any).cached = null), 0]);
  await Promise.all([service.check(), service.check(), service.check()]);
  assert.equal(calls, after * 2, 'simultaneous callers share one round of checks');
});

test('object storage is probed read-only with a prefix nothing uses; a provider that cannot be probed without sending is Unknown', async () => {
  const seen: string[] = [];
  const storage = {
    list: async (prefix: string) => {
      seen.push(prefix);
      return [];
    },
    put: async () => {
      throw new Error('write');
    },
    delete: async () => {
      throw new Error('write');
    },
    get: async () => null,
  };
  const r = byKey(await health({ fetcher: ok, storage, sms: 'mock' }).check(true));
  assert.equal(r.storage!.status, 'OPERATIONAL');
  assert.deepEqual(seen, ['.nook-health-probe/']);
  assert.equal(r.notifications!.status, 'UNKNOWN');
  assert.match(r.notifications!.note!, /sends nothing/);
});

test('backups: schedules are the verified ones, nothing about the last run is invented', () => {
  assert.deepEqual(
    BACKUP_JOBS.map((j) => [j.key, j.at.hour, j.at.minute, j.ist]),
    [
      ['database', 20, 30, '02:00 IST'],
      ['photos', 21, 0, '02:30 IST'],
    ],
  );
  const report = new BackupsService().report(new Date('2026-12-12T10:00:00Z'));
  assert.equal(report.reporting.status, 'NOT_REPORTED');
  for (const job of report.jobs) {
    assert.equal(job.lastSuccessfulAt, null);
    assert.equal(job.ageHours, null);
    assert.equal(job.sizeBytes, null);
  }
  assert.deepEqual(
    report.jobs.map((j) => j.nextRunAt),
    ['2026-12-12T20:30:00.000Z', '2026-12-12T21:00:00.000Z'],
  );
  assert.ok(report.warnings.length >= 1);
  assert.ok(RESTORE_DRILLS.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d.on)));
  const text = JSON.stringify(report);
  assert.ok(
    !/key|secret|password|age1|BEGIN/i.test(text.replace(/"key":"(database|photos)"/g, '')),
    'no key or secret material',
  );
});

test('the next daily run rolls to tomorrow once today has passed', () => {
  const at = { hour: 20, minute: 30 };
  assert.equal(
    nextDailyRun(at, new Date('2026-12-12T20:29:59Z')).toISOString(),
    '2026-12-12T20:30:00.000Z',
  );
  assert.equal(
    nextDailyRun(at, new Date('2026-12-12T20:30:00Z')).toISOString(),
    '2026-12-13T20:30:00.000Z',
  );
  assert.equal(
    nextDailyRun(at, new Date('2026-12-31T23:00:00Z')).toISOString(),
    '2027-01-01T20:30:00.000Z',
  );
});
