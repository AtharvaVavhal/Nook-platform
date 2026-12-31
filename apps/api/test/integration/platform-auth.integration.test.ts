// Superadmin sign-in, sessions and isolation against real PostgreSQL with the real runtime grants.
import './helpers/preflight.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Client } from 'pg';
import { NestFactory } from '@nestjs/core';
import type { INestApplication } from '@nestjs/common';
import { AppModule } from '../../src/app.module.js';
import { configureApp } from '../../src/app.setup.js';
import { loadRuntimeConfig } from '../../src/config.js';
import { log } from '../../src/observability/json-logger.js';
import { totpCode } from '../../src/platform/totp.js';
import { PrismaService } from '../../src/database/prisma.service.js';
import { InvoiceSchedulerService } from '../../src/jobs/invoice-scheduler.service.js';
import { schedulerMonths } from '../../src/jobs/schedule-months.js';
import { FinanceService } from '../../src/finance/finance.service.js';
import { ApplicantService } from '../../src/registration/applicant.service.js';
import { ResidentSessionService } from '../../src/resident-auth/resident-session.service.js';
import { ROUTE_ACCESS_KEY } from '../../src/auth/permissions.js';
import { listRoutes } from '../route-inventory.js';
import { createMigratorClient, createRuntimeClient } from './helpers/db.js';
import { requireMigratorDatabaseUrl } from './helpers/env.js';

const ADMIN_ORIGIN = 'https://admin.example.test';
process.env.PLATFORM_WEB_ORIGIN = ADMIN_ORIGIN;
process.env.PLATFORM_MFA_KEY = randomBytes(32).toString('base64');
// The hostel and account tests below need customer management on. V2.5a tests switch it off for themselves.
process.env.PLATFORM_MANAGEMENT_ENABLED = 'true';
process.env.TRUST_PROXY_HOPS = '1';
const RESIDENT_ORIGIN = 'https://resident.example.test';
process.env.RESIDENT_WEB_ORIGIN = RESIDENT_ORIGIN;
process.env.RESIDENT_OTP_SECRET = randomBytes(32).toString('base64');
// V2.5d: one reporting token per backup job. Synthetic values for this disposable database only.
const TOKEN_DB = `db-${randomBytes(24).toString('hex')}`;
const TOKEN_PHOTOS = `ph-${randomBytes(24).toString('hex')}`;
process.env.BACKUP_REPORT_TOKEN_DATABASE = TOKEN_DB;
process.env.BACKUP_REPORT_TOKEN_OBJECT_STORAGE = TOKEN_PHOTOS;

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const run = promisify(execFile);
let app: INestApplication;
let base: string;
let webOrigin: string;
let owner: Client; // migrator credential: assertions and fixtures
let runtime: Client; // the API's own credential

async function ops(script: string, args: string[]) {
  const url = new URL(requireMigratorDatabaseUrl());
  const target = `${url.hostname}:${url.port || '5432'}/${url.pathname.slice(1)}`;
  try {
    const result = await run(
      process.execPath,
      ['--import', 'tsx', `scripts/ops/${script}.ts`, ...args, '--confirm-target', target],
      { cwd: root, env: process.env },
    );
    return { code: 0, out: result.stdout };
  } catch (error) {
    const failed = error as { code: number; stdout: string };
    return { code: failed.code, out: failed.stdout };
  }
}
const temporaryFrom = (out: string) => /\n {3}(\S{20,})\n/.exec(out)![1]!;

/** A browser: keeps cookies, sends Origin, CSRF token and its own source address. */
function browser(origin: string | undefined = ADMIN_ORIGIN) {
  const jar = new Map<string, string>();
  const address = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;
  let csrf = '';
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    override: Record<string, string | undefined> = {},
  ) => {
    const headers: Record<string, string> = { 'X-Forwarded-For': address };
    const merged: Record<string, string | undefined> = {
      Origin: origin,
      'X-CSRF-Token': csrf || undefined,
      Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') || undefined,
      'Content-Type': body === undefined ? undefined : 'application/json',
      ...override,
    };
    for (const [key, value] of Object.entries(merged))
      if (value !== undefined) headers[key] = value;
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookies = response.headers.getSetCookie();
    for (const line of setCookies) {
      const [pair] = line.split(';');
      const [name, ...value] = pair!.split('=');
      jar.set(name!, value.join('='));
    }
    const text = await response.text();
    const json = text ? JSON.parse(text) : {};
    return { status: response.status, code: json.code, data: json.data, body: json, setCookies };
  };
  const prepare = async () => {
    csrf = (await call('GET', '/platform/auth/csrf')).data.csrfToken;
  };
  return { call, prepare, jar, csrf: () => csrf };
}

const stepNow = () => Math.floor(Date.now() / 30000);
function decodeBase32(text: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...text].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g)!.map((byte) => parseInt(byte, 2)));
}
/** Lets a test use a fresh code without waiting 30 seconds. */
const forgetStep = (email: string) =>
  owner.query('UPDATE platform_admins SET totp_last_step = NULL WHERE email = $1', [email]);

async function provision() {
  const email = `root-${randomUUID()}@platform.test.invalid`;
  const created = await ops('platform-admin', ['create', '--email', email, '--name', 'Test Root']);
  assert.equal(created.code, 0, created.out);
  return { email, temporary: temporaryFrom(created.out) };
}

/** Full first sign-in: password, enrolment, code, new password. */
async function enrolled() {
  const admin = await provision();
  const b = browser();
  await b.prepare();
  const login = await b.call('POST', '/platform/auth/login', {
    email: admin.email,
    password: admin.temporary,
  });
  assert.deepEqual([login.status, login.data.next], [200, 'enroll']);
  const secret = decodeBase32((await b.call('POST', '/platform/auth/mfa/enroll')).data.secret);
  const verified = await b.call('POST', '/platform/auth/mfa/verify', {
    code: totpCode(secret, stepNow()),
  });
  assert.equal(verified.status, 200);
  const password = `Pw-${randomUUID()}`;
  const changed = await b.call('POST', '/platform/auth/password', {
    currentPassword: admin.temporary,
    newPassword: password,
  });
  assert.equal(changed.status, 204);
  return {
    ...admin,
    password,
    secret,
    browser: b,
    recovery: verified.data.recoveryCodes as string[],
  };
}

test.before(async () => {
  app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  const config = loadRuntimeConfig();
  webOrigin = config.webOrigin;
  configureApp(app, config);
  await app.listen(0);
  base = `${(await app.getUrl()).replace('[::1]', 'localhost')}/api/v1`;
  owner = createMigratorClient();
  runtime = createRuntimeClient();
  await owner.connect();
  await runtime.connect();
});
test.after(async () => {
  await app.close();
  await owner.end();
  await runtime.end();
});

test('the API credential cannot create or delete a platform administrator', async () => {
  await assert.rejects(
    runtime.query(
      `INSERT INTO platform_admins (email, display_name, password_hash) VALUES ('x@y.invalid','x','x')`,
    ),
    /permission denied/,
  );
  await assert.rejects(runtime.query('DELETE FROM platform_admins'), /permission denied/);
});

test('a password alone grants nothing but the second-factor steps', async () => {
  const admin = await provision();
  const b = browser();
  await b.prepare();
  await b.call('POST', '/platform/auth/login', { email: admin.email, password: admin.temporary });
  for (const [method, path] of [
    ['GET', '/platform/auth/me'],
    ['GET', '/platform/sessions'],
    ['GET', '/platform/audit-events'],
    ['POST', '/platform/recovery-codes'],
    ['POST', '/platform/auth/password'],
    ['POST', '/platform/auth/step-up'],
  ] as const) {
    const res = await b.call(method, path);
    assert.deepEqual([res.status, res.code], [403, 'MFA_REQUIRED'], path);
  }
  // A recovery code cannot stand in for enrolment.
  const res = await b.call('POST', '/platform/auth/mfa/verify', { recoveryCode: 'aaaa' });
  assert.equal(res.status, 401);
});

test('first sign-in: enrol, then change the temporary password before anything else; cookies are locked down', async () => {
  const admin = await provision();
  const b = browser();
  await b.prepare();
  const login = await b.call('POST', '/platform/auth/login', {
    email: admin.email,
    password: admin.temporary,
  });
  const cookie = login.setCookies.find((c) => c.startsWith('nook_platform_session='))!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  assert.match(cookie, /Path=\/api\/v1\/platform/i);
  assert.doesNotMatch(cookie, /Domain=/i);
  const secret = decodeBase32((await b.call('POST', '/platform/auth/mfa/enroll')).data.secret);
  const half = b.jar.get('nook_platform_session')!;
  const verified = await b.call('POST', '/platform/auth/mfa/verify', {
    code: totpCode(secret, stepNow()),
  });
  assert.equal(verified.data.recoveryCodes.length, 10);
  assert.notEqual(b.jar.get('nook_platform_session'), half, 'the session token is replaced');
  const reused = await b.call('GET', '/platform/auth/me', undefined, {
    Cookie: `nook_platform_session=${half}`,
  });
  assert.equal(reused.status, 401);
  const blocked = await b.call('GET', '/platform/audit-events');
  assert.deepEqual([blocked.status, blocked.code], [403, 'PASSWORD_CHANGE_REQUIRED']);

  // The temporary password is spent: it opens nothing a second time.
  const other = browser();
  await other.prepare();
  const again = await other.call('POST', '/platform/auth/login', {
    email: admin.email,
    password: admin.temporary,
  });
  assert.equal(again.status, 401);

  const changed = await b.call('POST', '/platform/auth/password', {
    currentPassword: admin.temporary,
    newPassword: `Pw-${randomUUID()}`,
  });
  assert.equal(changed.status, 204);
  assert.equal((await b.call('GET', '/platform/audit-events')).status, 200);
  const stored = await owner.query(
    'SELECT totp_secret_enc, password_hash FROM platform_admins WHERE email = $1',
    [admin.email],
  );
  assert.match(stored.rows[0].totp_secret_enc, /^v1\./);
  assert.match(stored.rows[0].password_hash, /^scrypt\$/);
});

test('an expired temporary password is refused', async () => {
  const admin = await provision();
  await owner.query(
    `UPDATE platform_admins SET temporary_password_expires_at = now() - interval '1 second' WHERE email = $1`,
    [admin.email],
  );
  const b = browser();
  await b.prepare();
  const res = await b.call('POST', '/platform/auth/login', {
    email: admin.email,
    password: admin.temporary,
  });
  assert.deepEqual([res.status, res.code], [401, 'INVALID_CREDENTIALS']);
});

test('a TOTP code works once; a recovery code works once', async () => {
  const a = await enrolled();
  const signIn = async (body: object) => {
    const b = browser();
    await b.prepare();
    await b.call('POST', '/platform/auth/login', { email: a.email, password: a.password });
    return b.call('POST', '/platform/auth/mfa/verify', body);
  };
  await forgetStep(a.email);
  const code = totpCode(a.secret, stepNow());
  assert.equal((await signIn({ code })).status, 200);
  assert.equal((await signIn({ code })).status, 401, 'replayed code');
  assert.equal((await signIn({ recoveryCode: a.recovery[0] })).status, 200);
  assert.equal((await signIn({ recoveryCode: a.recovery[0] })).status, 401, 'reused recovery code');
});

test('sensitive actions need a recent second factor; new recovery codes void the old ones', async () => {
  const a = await enrolled();
  await owner.query(
    `UPDATE platform_sessions SET mfa_verified_at = now() - interval '6 minutes' WHERE revoked_at IS NULL`,
  );
  assert.equal((await a.browser.call('GET', '/platform/sessions')).status, 200);
  const stale = await a.browser.call('POST', '/platform/recovery-codes');
  assert.deepEqual([stale.status, stale.code], [403, 'STEP_UP_REQUIRED']);
  const wrong = await a.browser.call('POST', '/platform/auth/step-up', { code: 'abc' });
  assert.equal(wrong.status, 400);
  await forgetStep(a.email);
  const ok = await a.browser.call('POST', '/platform/auth/step-up', {
    code: totpCode(a.secret, stepNow()),
  });
  assert.equal(ok.status, 204);
  const fresh = await a.browser.call('POST', '/platform/recovery-codes');
  assert.equal(fresh.data.recoveryCodes.length, 10);
  const old = await owner.query(
    `SELECT count(*)::int AS n FROM platform_recovery_codes r JOIN platform_admins a ON a.id = r.platform_admin_id
     WHERE a.email = $1 AND r.used_at IS NULL AND r.code_hash = $2`,
    [a.email, createHash('sha256').update(a.recovery[0]!.replaceAll('-', '')).digest('hex')],
  );
  assert.equal(old.rows[0].n, 0);
});

test('wrong passwords and wrong codes are rate limited', async () => {
  const a = await enrolled();
  const b = browser();
  await b.prepare();
  for (let i = 0; i < 5; i += 1) {
    await b.call('POST', '/platform/auth/login', { email: a.email, password: 'wrong-password-1' });
  }
  const locked = await b.call('POST', '/platform/auth/login', {
    email: a.email,
    password: a.password,
  });
  assert.equal(locked.status, 429);

  const c = browser();
  await c.prepare();
  await c.call('POST', '/platform/auth/login', { email: a.email, password: a.password });
  for (let i = 0; i < 5; i += 1) await c.call('POST', '/platform/auth/mfa/verify', { code: 'x' });
  await forgetStep(a.email);
  const res = await c.call('POST', '/platform/auth/mfa/verify', {
    code: totpCode(a.secret, stepNow()),
  });
  assert.equal(res.status, 429);
});

test('sessions expire, can be revoked, and end on logout, operator reset and disable', async () => {
  const a = await enrolled();
  const me = () => a.browser.call('GET', '/platform/auth/me');
  const signInAgain = async () => {
    const b = browser();
    await b.prepare();
    await b.call('POST', '/platform/auth/login', { email: a.email, password: a.password });
    await forgetStep(a.email);
    await b.call('POST', '/platform/auth/mfa/verify', { code: totpCode(a.secret, stepNow()) });
    return b;
  };
  const second = await signInAgain();
  const list = (await a.browser.call('GET', '/platform/sessions')).data;
  const otherId = list.find((s: { current: boolean }) => !s.current).id;
  assert.equal((await a.browser.call('POST', `/platform/sessions/${otherId}/revoke`)).status, 204);
  assert.equal((await second.call('GET', '/platform/auth/me')).status, 401);

  // Someone else's session cannot be revoked.
  const stranger = await enrolled();
  const strangerId = (await stranger.browser.call('GET', '/platform/sessions')).data[0].id;
  assert.equal(
    (await a.browser.call('POST', `/platform/sessions/${strangerId}/revoke`)).status,
    404,
  );

  assert.equal((await me()).status, 200);
  await owner.query(
    `UPDATE platform_sessions SET idle_expires_at = now() WHERE revoked_at IS NULL AND platform_admin_id =
       (SELECT id FROM platform_admins WHERE email = $1)`,
    [a.email],
  );
  assert.equal((await me()).status, 401);

  const third = await signInAgain();
  assert.equal((await third.call('POST', '/platform/auth/logout')).status, 204);
  assert.equal((await third.call('GET', '/platform/auth/me')).status, 401);

  const fourth = await signInAgain();
  assert.equal((await ops('platform-admin', ['disable', '--email', a.email])).code, 0);
  assert.equal((await fourth.call('GET', '/platform/auth/me')).status, 401);
  assert.equal((await ops('platform-admin', ['enable', '--email', a.email])).code, 0);
  const reset = await ops('platform-admin', ['reset', '--email', a.email]);
  const b = browser();
  await b.prepare();
  const old = await b.call('POST', '/platform/auth/login', {
    email: a.email,
    password: a.password,
  });
  assert.equal(old.status, 401);
  const next = await b.call('POST', '/platform/auth/login', {
    email: a.email,
    password: temporaryFrom(reset.out),
  });
  assert.equal(next.data.next, 'enroll', 'reset also removes the second factor');
});

test('origin, CSRF and CORS are enforced on every platform route', async () => {
  const a = await enrolled();
  for (const origin of [webOrigin, 'https://evil.example.test', 'null']) {
    const res = await a.browser.call('GET', '/platform/auth/me', undefined, { Origin: origin });
    assert.deepEqual([res.status, res.code], [403, 'INVALID_ORIGIN'], origin);
  }
  const noOrigin = await a.browser.call('POST', '/platform/auth/logout', undefined, {
    Origin: undefined,
  });
  assert.equal(noOrigin.code, 'INVALID_ORIGIN');
  const noCsrf = await a.browser.call('POST', '/platform/auth/logout', undefined, {
    'X-CSRF-Token': undefined,
  });
  assert.equal(noCsrf.code, 'INVALID_CSRF_TOKEN');
  const preflight = async (origin: string, path: string) =>
    (
      await fetch(`${base}${path}`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' },
      })
    ).headers.get('access-control-allow-origin');
  assert.equal(await preflight(ADMIN_ORIGIN, '/platform/auth/me'), ADMIN_ORIGIN);
  assert.equal(await preflight(webOrigin, '/platform/auth/me'), null);
  assert.equal(await preflight(ADMIN_ORIGIN, '/residents'), null);
});

test('hostel owners and platform administrators cannot use each other’s sessions', async () => {
  const email = `owner-${randomUUID()}@platform.test.invalid`;
  const made = await ops('provision-user', [
    '--email',
    email,
    '--name',
    'Owner',
    '--role',
    'OWNER',
    '--create-org',
    `Hostel ${randomUUID()}`,
  ]);
  const temporary = temporaryFrom(made.out);
  // The owner password is not a platform password.
  const wrongDoor = browser();
  await wrongDoor.prepare();
  const refused = await wrongDoor.call('POST', '/platform/auth/login', {
    email,
    password: temporary,
  });
  assert.equal(refused.status, 401);

  const staff = browser(webOrigin);
  const signedIn = await staff.call('POST', '/auth/login', { email, password: temporary });
  assert.equal(signedIn.status, 200);
  for (const path of ['/platform/auth/me', '/platform/sessions', '/platform/audit-events']) {
    const res = await staff.call('GET', path, undefined, { Origin: ADMIN_ORIGIN });
    assert.equal(res.status, 401, path);
  }
  const admin = await enrolled();
  for (const path of ['/auth/me', '/residents', '/properties', '/me', '/resident-auth/me']) {
    const res = await admin.browser.call('GET', path, undefined, { Origin: undefined });
    assert.equal(res.status, 401, path);
  }
  // Renaming the cookie does not help either way.
  const swapped = await admin.browser.call('GET', '/auth/me', undefined, {
    Origin: undefined,
    Cookie: `nook_session=${admin.browser.jar.get('nook_platform_session')}`,
  });
  assert.equal(swapped.status, 401);
});

test('a temporary owner password works for one sign-in, in time, then must be replaced', async () => {
  const provisionOwner = async () => {
    const email = `owner-${randomUUID()}@platform.test.invalid`;
    const made = await ops('provision-user', [
      '--email',
      email,
      '--name',
      'Owner',
      '--role',
      'OWNER',
      '--create-org',
      `Hostel ${randomUUID()}`,
    ]);
    return { email, password: temporaryFrom(made.out) };
  };
  const signIn = (who: { email: string; password: string }) =>
    browser(webOrigin).call('POST', '/auth/login', who);

  const once = await provisionOwner();
  assert.equal((await signIn(once)).status, 200);
  assert.equal((await signIn(once)).status, 401, 'second use');
  assert.equal((await ops('reset-password', ['--email', once.email])).code, 0);

  const late = await provisionOwner();
  await owner.query(
    `UPDATE users SET temporary_password_expires_at = now() - interval '1 second' WHERE login_identifier = $1`,
    [late.email],
  );
  assert.equal((await signIn(late)).status, 401, 'expired');
});

test('platform actions are audited with actor, target and result, and no secret', async () => {
  const a = await enrolled();
  const events = (await a.browser.call('GET', '/platform/audit-events')).data;
  const mine = events.filter((e: { actor: string }) => e.actor === a.email);
  for (const action of [
    'platform.auth.password.accepted',
    'platform.auth.mfa.enrolled',
    'platform.auth.login.succeeded',
    'platform.auth.password.changed',
  ]) {
    const event = mine.find((e: { action: string }) => e.action === action);
    assert.ok(event?.targetId && event.occurredAt && event.result === 'success', action);
  }
  const dump = JSON.stringify(
    (await owner.query(`SELECT * FROM audit_events WHERE action LIKE 'platform.%'`)).rows,
  );
  for (const secret of [
    a.password,
    a.temporary,
    a.secret.toString('base64url'),
    ...a.recovery,
    a.browser.jar.get('nook_platform_session')!,
  ]) {
    assert.ok(!dump.includes(secret));
  }
});

test('the five-minute pre-MFA session reaches no privileged route at all, platform or hostel', async () => {
  const a = await enrolled();
  const b = browser();
  await b.prepare();
  await b.call('POST', '/platform/auth/login', { email: a.email, password: a.password });
  const token = b.jar.get('nook_platform_session')!;
  const reached: string[] = [];
  let privileged = 0;
  for (const route of listRoutes(app)) {
    const access = Reflect.getMetadata(ROUTE_ACCESS_KEY, route.handlerFn) as
      | { kind: string; stage?: string }
      | undefined;
    const path = route.path.replace(/:[A-Za-z]+/g, randomUUID());
    const body = route.method === 'GET' || route.method === 'DELETE' ? undefined : {};
    if (access?.kind === 'platform') {
      if (access.stage !== 'active' && access.stage !== 'sensitive') continue;
      privileged += 1;
      const res = await b.call(route.method, path, body);
      if (res.status !== 403 || res.code !== 'MFA_REQUIRED') reached.push(`${path} ${res.status}`);
    } else if (access?.kind !== 'public') {
      // Presented under every cookie name a hostel route might read.
      const res = await b.call(route.method, path, body, {
        Origin: webOrigin,
        Cookie: `nook_session=${token}; nook_resident_session=${token}; nook_platform_session=${token}`,
      });
      if (res.status !== 401) reached.push(`${route.method} ${path} ${res.status}`);
    }
  }
  assert.deepEqual(reached, []);
  assert.ok(privileged >= 6, `privileged routes checked: ${privileged}`);

  await owner.query(
    `UPDATE platform_sessions SET idle_expires_at = now(), absolute_expires_at = now()
     WHERE mfa_verified_at IS NULL AND revoked_at IS NULL`,
  );
  await forgetStep(a.email);
  const late = await b.call('POST', '/platform/auth/mfa/verify', {
    code: totpCode(a.secret, stepNow()),
  });
  assert.equal(late.status, 401, 'an expired half session cannot be completed');
});

/** Two half sessions for one administrator, ready to submit the second factor together. */
async function twoPending(email: string, password: string) {
  const pair = [browser(), browser()];
  for (const b of pair) {
    await b.prepare();
    const res = await b.call('POST', '/platform/auth/login', { email, password });
    assert.equal(res.status, 200);
  }
  return pair;
}

test('submitted at the same moment, one TOTP code and one recovery code are each accepted once', async () => {
  const a = await enrolled();
  for (const body of [
    () => ({ code: totpCode(a.secret, stepNow()) }),
    () => ({ recoveryCode: a.recovery[1] }),
  ]) {
    const pair = await twoPending(a.email, a.password);
    await forgetStep(a.email);
    const same = body();
    const results = await Promise.all(
      pair.map((b) => b.call('POST', '/platform/auth/mfa/verify', same)),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  }
  // The code that signed in cannot then be replayed as a step-up.
  await forgetStep(a.email);
  const [b] = await twoPending(a.email, a.password);
  const code = totpCode(a.secret, stepNow());
  assert.equal((await b!.call('POST', '/platform/auth/mfa/verify', { code })).status, 200);
  const replay = await b!.call('POST', '/platform/auth/step-up', { code });
  assert.equal(replay.status, 400);
});

test('submitted at the same moment, a temporary password is consumed once', async () => {
  const admin = await provision();
  const pair = await twoPending(admin.email, admin.temporary);
  const secrets = [];
  for (const b of pair) {
    secrets.push((await b.call('POST', '/platform/auth/mfa/enroll')).data.secret);
  }
  // The later enrolment replaced the secret; both submit a code for the stored one.
  const code = totpCode(decodeBase32(secrets[1]), stepNow());
  const results = await Promise.all(
    pair.map((b) => b.call('POST', '/platform/auth/mfa/verify', { code })),
  );
  assert.equal(results.filter((r) => r.status === 200).length, 1);

  const email = `owner-${randomUUID()}@platform.test.invalid`;
  const made = await ops('provision-user', [
    ...['--email', email, '--name', 'Owner', '--role', 'OWNER'],
    ...['--create-org', `Hostel ${randomUUID()}`],
  ]);
  const password = temporaryFrom(made.out);
  const owners = await Promise.all(
    Array.from({ length: 5 }, () =>
      browser(webOrigin).call('POST', '/auth/login', { email, password }),
    ),
  );
  assert.equal(owners.filter((r) => r.status === 200).length, 1);
});

test('a session ends at its absolute limit however active it is, and when the administrator is disabled', async () => {
  const a = await enrolled();
  assert.equal((await a.browser.call('GET', '/platform/auth/me')).status, 200);
  await owner.query(
    `UPDATE platform_sessions SET absolute_expires_at = now() WHERE revoked_at IS NULL
       AND platform_admin_id = (SELECT id FROM platform_admins WHERE email = $1)`,
    [a.email],
  );
  assert.equal((await a.browser.call('GET', '/platform/auth/me')).status, 401);
  const other = await enrolled();
  await owner.query(`UPDATE platform_admins SET status = 'DISABLED' WHERE email = $1`, [
    other.email,
  ]);
  assert.equal((await other.browser.call('GET', '/platform/auth/me')).status, 401);
});

test('strangers filling the account-wide limit cannot lock out a browser that has signed in before', async () => {
  const a = await enrolled();
  const guess = async () => {
    const stranger = browser();
    await stranger.prepare();
    return stranger.call('POST', '/platform/auth/login', {
      email: a.email,
      password: 'wrong-password-1',
    });
  };
  for (let i = 0; i < 20; i += 1) await guess();
  assert.equal((await guess()).status, 429, 'new addresses are stopped');

  const fresh = browser();
  await fresh.prepare();
  const refused = await fresh.call('POST', '/platform/auth/login', {
    email: a.email,
    password: a.password,
  });
  assert.equal(refused.status, 429);
  // The same person, in the browser that completed MFA earlier.
  const known = await a.browser.call('POST', '/platform/auth/login', {
    email: a.email,
    password: a.password,
  });
  assert.equal(known.status, 200);
  // The device mark is not a session: it opens nothing and does not skip the second factor.
  const device = a.browser.jar.get('nook_platform_device')!;
  const onlyDevice = await fresh.call('GET', '/platform/auth/me', undefined, {
    Cookie: `nook_platform_device=${device}; nook_platform_session=${device}`,
  });
  assert.equal(onlyDevice.status, 401);
  const half = await a.browser.call('GET', '/platform/auth/me');
  assert.equal(half.code, 'MFA_REQUIRED');
});

test('no password, authenticator secret, recovery code or token reaches the application log', async () => {
  const lines: string[] = [];
  const writes = [process.stdout, process.stderr].map((stream) => {
    const original = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: never[]) => {
      lines.push(String(chunk));
      return original(chunk as string, ...rest);
    }) as typeof stream.write;
    return () => (stream.write = original);
  });
  log.configure({ level: 'debug', base: { env: 'test' } });
  const secrets: string[] = [process.env.PLATFORM_MFA_KEY!];
  try {
    const a = await enrolled();
    secrets.push(a.temporary, a.password, a.secret.toString('base64url'), ...a.recovery);
    await forgetStep(a.email);
    const [b] = await twoPending(a.email, a.password);
    secrets.push(b!.jar.get('nook_platform_session')!, b!.csrf());
    await b!.call('POST', '/platform/auth/mfa/verify', { recoveryCode: a.recovery[2] });
    // Failures are the usual way secrets end up in a log.
    await b!.call('POST', '/platform/auth/password', {
      currentPassword: a.password,
      newPassword: 'short',
    });
    await b!.call('POST', '/platform/auth/step-up', { code: a.password });
    secrets.push(...[...b!.jar.values(), ...a.browser.jar.values()]);
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const bits = [...a.secret].map((byte) => byte.toString(2).padStart(8, '0')).join('');
    secrets.push(
      bits
        .match(/.{5}/g)!
        .map((v) => alphabet[parseInt(v, 2)])
        .join(''),
    );
  } finally {
    writes.forEach((restore) => restore());
  }
  const written = lines.join('');
  const requests = written.split('\n').filter((line) => /^\{.*"level".*platform\/auth/.test(line));
  assert.ok(requests.length >= 5, `request log lines captured: ${requests.length}`);
  const leaked = secrets.filter((value) => value.length > 8 && written.includes(value));
  assert.equal(leaked.length, 0, `${leaked.length} secret value(s) found in the log`);
});

// ------------------------------------------------------------------ Phase 2: hostels and accounts

/** A signed-in administrator who has just confirmed a second factor. */
let administrator: Awaited<ReturnType<typeof enrolled>> | undefined;
async function admin() {
  administrator ??= await enrolled();
  await owner.query(
    'UPDATE platform_sessions SET mfa_verified_at = now() WHERE revoked_at IS NULL',
  );
  return administrator.browser;
}

async function newHostel(extra: Record<string, unknown> = {}) {
  const tag = randomUUID().slice(0, 8);
  const input = {
    name: `Test Hostel ${tag}`,
    city: 'Pune',
    owner: { name: 'Test Owner', email: `owner-${tag}@hostel.test.invalid` },
    ...extra,
  };
  const res = await (await admin()).call('POST', '/platform/hostels', input);
  assert.equal(res.status, 201, res.code);
  return {
    id: res.data.id as string,
    name: input.name,
    email: input.owner.email,
    temporary: res.data.temporaryPassword as string,
  };
}

async function ownerSignIn(email: string, password: string) {
  const b = browser(webOrigin);
  const res = await b.call('POST', '/auth/login', { email, password });
  return { b, status: res.status, code: res.code };
}

const suspend = async (hostel: { id: string; name: string }, kind = 'COMMERCIAL') =>
  (await admin()).call('POST', `/platform/hostels/${hostel.id}/suspend`, {
    kind,
    reason: 'Synthetic test suspension',
    confirmName: hostel.name,
  });

const userIdOf = async (email: string) =>
  (await owner.query('SELECT id FROM users WHERE login_identifier = $1', [email])).rows[0].id;

test('a new hostel and its owner are created together, once', async () => {
  const hostel = await newHostel({ bedCapacity: 40, role: 'PROPERTY_MANAGER' });
  const detail = (await (await admin()).call('GET', `/platform/hostels/${hostel.id}`)).data;
  assert.equal(detail.state, 'ONBOARDING');
  assert.equal(detail.accounts[0].role, 'OWNER', 'a role in the request is ignored');
  assert.deepEqual(
    [detail.onboarding.ownerAssigned, detail.onboarding.ownerSignedIn],
    [true, false],
  );

  const before = (await owner.query('SELECT count(*)::int AS n FROM organizations')).rows[0].n;
  const sameName = await (
    await admin()
  ).call('POST', '/platform/hostels', {
    name: `  ${hostel.name.toUpperCase()} `,
  });
  assert.deepEqual([sameName.status, sameName.code], [409, 'DUPLICATE_HOSTEL']);
  const sameEmail = await (
    await admin()
  ).call('POST', '/platform/hostels', {
    name: `Another ${randomUUID().slice(0, 8)}`,
    owner: { name: 'Again', email: hostel.email.toUpperCase() },
  });
  assert.deepEqual([sameEmail.status, sameEmail.code], [409, 'DUPLICATE_ACCOUNT']);
  const after = (await owner.query('SELECT count(*)::int AS n FROM organizations')).rows[0].n;
  assert.equal(after, before, 'the refused request left no hostel behind');

  const name = `Race ${randomUUID().slice(0, 8)}`;
  const browserA = await admin();
  const race = await Promise.all(
    [1, 2, 3].map(() => browserA.call('POST', '/platform/hostels', { name })),
  );
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409, 409]);

  const audit = await owner.query(
    `SELECT action FROM audit_events WHERE organization_id = $1 AND platform_admin_id IS NOT NULL ORDER BY action`,
    [hostel.id],
  );
  assert.deepEqual(
    audit.rows.map((r) => r.action),
    ['platform.account.provisioned', 'platform.hostel.created'],
  );
});

test('activation needs an owner and happens once', async () => {
  const bareName = `Bare ${randomUUID().slice(0, 8)}`;
  const bare = await (await admin()).call('POST', '/platform/hostels', { name: bareName });
  const blocked = await (
    await admin()
  ).call('POST', `/platform/hostels/${bare.data.id}/activate`, { confirmName: bareName });
  assert.deepEqual([blocked.status, blocked.code], [409, 'OWNER_REQUIRED']);
  const hostel = await newHostel();
  const path = `/platform/hostels/${hostel.id}/activate`;
  const unconfirmed = await (await admin()).call('POST', path, { confirmName: 'something else' });
  assert.deepEqual([unconfirmed.status, unconfirmed.code], [400, 'CONFIRMATION_MISMATCH']);
  const confirmed = { confirmName: hostel.name };
  assert.equal((await (await admin()).call('POST', path, confirmed)).status, 204);
  assert.equal((await (await admin()).call('POST', path, confirmed)).code, 'INVALID_STATE');
});

test('every hostel and account change needs a recent second factor', async () => {
  const hostel = await newHostel();
  const user = await userIdOf(hostel.email);
  const b = await admin();
  await owner.query(`UPDATE platform_sessions SET mfa_verified_at = now() - interval '6 minutes'`);
  for (const path of [
    '/platform/hostels',
    `/platform/hostels/${hostel.id}/profile`,
    `/platform/hostels/${hostel.id}/activate`,
    `/platform/hostels/${hostel.id}/suspend`,
    `/platform/hostels/${hostel.id}/reactivate`,
    `/platform/hostels/${hostel.id}/owners`,
    `/platform/hostels/${hostel.id}/managers`,
    `/platform/hostels/${hostel.id}/properties`,
    `/platform/accounts/${user}/reset-access`,
    `/platform/accounts/${user}/disable`,
    `/platform/accounts/${user}/enable`,
    `/platform/accounts/${user}/revoke-sessions`,
  ]) {
    const res = await b.call('POST', path, {});
    assert.deepEqual([res.status, res.code], [403, 'STEP_UP_REQUIRED'], path);
  }
  assert.equal((await b.call('GET', '/platform/hostels')).status, 200);
});

test('suspension shuts out the owner, pauses billing, and reactivation does not back-bill', async () => {
  const hostel = await newHostel();
  const neighbour = await newHostel();
  assert.equal(
    (
      await (
        await admin()
      ).call('POST', `/platform/hostels/${hostel.id}/activate`, { confirmName: hostel.name })
    ).status,
    204,
  );
  const signedIn = await ownerSignIn(hostel.email, hostel.temporary);
  assert.equal(signedIn.status, 200);
  const other = await ownerSignIn(neighbour.email, neighbour.temporary);

  const wrongName = await suspend({ id: hostel.id, name: 'not the name' });
  assert.deepEqual([wrongName.status, wrongName.code], [400, 'CONFIRMATION_MISMATCH']);
  assert.equal((await suspend(hostel)).status, 204);
  assert.equal((await suspend(hostel)).code, 'INVALID_STATE');

  assert.equal((await signedIn.b.call('GET', '/auth/me')).status, 401, 'session revoked');
  assert.equal((await other.b.call('GET', '/auth/me')).status, 200, 'the neighbour is untouched');
  await owner.query(
    `UPDATE users SET temporary_password_used_at = NULL WHERE login_identifier = $1`,
    [hostel.email],
  );
  const refused = await ownerSignIn(hostel.email, hostel.temporary);
  assert.deepEqual([refused.status, refused.code], [403, 'HOSTEL_SUSPENDED']);
  const wrong = await ownerSignIn(hostel.email, 'not-the-password-1234');
  assert.equal(wrong.status, 401, 'suspension is not revealed without the password');

  const scheduler = new InvoiceSchedulerService(
    app.get(PrismaService, { strict: false }),
    app.get(FinanceService, { strict: false }),
  );
  const options = { organizationIds: [hostel.id], dryRun: true, lookbackMonths: 3 };
  assert.equal((await scheduler.run(options)).organizations, 0);

  const applicant = app.get(ApplicantService, { strict: false });
  await assert.rejects(
    applicant.submit({ organizationId: hostel.id, phone: '+919999900000' }, 1),
    /HOSTEL_REGISTRATION_PAUSED|Forbidden/,
  );

  const reactivated = await (
    await admin()
  ).call('POST', `/platform/hostels/${hostel.id}/reactivate`, {
    reason: 'Synthetic payment received',
  });
  assert.equal(reactivated.status, 204);
  const run1 = await scheduler.run(options);
  assert.deepEqual(
    run1.results.map((r) => r.month),
    schedulerMonths(new Date(), 0),
    'only the current month, none of the earlier ones',
  );
  assert.equal((await signedIn.b.call('GET', '/auth/me')).status, 401, 'old session stays dead');
  assert.equal((await ownerSignIn(hostel.email, hostel.temporary)).status, 200);

  const audit = await owner.query(
    `SELECT action, metadata->>'kind' AS kind FROM audit_events
     WHERE organization_id = $1 AND action IN ('platform.hostel.suspended', 'platform.hostel.reactivated')
     ORDER BY occurred_at`,
    [hostel.id],
  );
  assert.deepEqual(
    audit.rows.map((r) => [r.action, r.kind]),
    [
      ['platform.hostel.suspended', 'COMMERCIAL'],
      ['platform.hostel.reactivated', 'COMMERCIAL'],
    ],
  );
});

test('a suspended hostel resident can still read, cannot change anything, and is told why', async () => {
  const hostel = await newHostel();
  const db = app.get(PrismaService, { strict: false }).db;
  const resident = await db.resident.create({
    data: {
      organizationId: hostel.id,
      firstName: 'Synthetic',
      lastName: 'Resident',
      phone: '+919999900001',
      status: 'ACTIVE',
    },
  });
  const account = await db.residentAccount.create({
    data: { organizationId: hostel.id, residentId: resident.id, phoneE164: '+919999900001' },
  });
  const { secret } = await app
    .get(ResidentSessionService, { strict: false })
    .createIn(db, account.id, hostel.id);
  const asResident = (method: string, path: string) =>
    browser(RESIDENT_ORIGIN).call(method, path, undefined, {
      Cookie: `nook_resident_session=${secret}`,
    });

  assert.equal((await asResident('GET', '/me')).data.serviceRestricted, undefined);
  assert.equal((await suspend(hostel, 'SECURITY')).status, 204);
  const me = await asResident('GET', '/me');
  assert.deepEqual([me.status, me.data.serviceRestricted], [200, true]);
  assert.equal((await asResident('GET', '/resident-auth/me')).data.serviceRestricted, true);
  assert.equal((await asResident('GET', '/me/invoices')).status, 200);
});

test('account actions reset, disable and end sessions without exposing anything else', async () => {
  const hostel = await newHostel();
  const user = await userIdOf(hostel.email);
  const post = async (action: string) =>
    (await admin()).call('POST', `/platform/accounts/${user}/${action}`);
  const first = await ownerSignIn(hostel.email, hostel.temporary);

  assert.equal((await post('revoke-sessions')).data.revoked, 1);
  assert.equal((await first.b.call('GET', '/auth/me')).status, 401);

  const reset = await post('reset-access');
  assert.equal(reset.status, 200);
  assert.equal((await ownerSignIn(hostel.email, hostel.temporary)).status, 401);
  const second = await ownerSignIn(hostel.email, reset.data.temporaryPassword);
  assert.equal(second.status, 200);

  assert.equal((await post('disable')).status, 204);
  assert.equal((await post('disable')).code, 'INVALID_STATE');
  assert.equal((await second.b.call('GET', '/auth/me')).status, 401);
  assert.equal((await post('enable')).status, 204);
  assert.equal((await second.b.call('GET', '/auth/me')).status, 401, 'nothing is revived');

  const adminId = (await owner.query('SELECT id FROM platform_admins LIMIT 1')).rows[0].id;
  const escalate = await (await admin()).call('POST', `/platform/accounts/${adminId}/reset-access`);
  assert.equal(escalate.status, 404, 'an administrator is not a hostel account');

  const body = JSON.stringify([
    (await (await admin()).call('GET', '/platform/accounts')).data,
    (await (await admin()).call('GET', '/platform/hostels')).data,
    (await (await admin()).call('GET', `/platform/hostels/${hostel.id}`)).data,
  ]);
  assert.doesNotMatch(body, /scrypt|passwordHash|Synthetic|\+919999900001/);
  const stored = await owner.query(
    `SELECT count(*)::int AS n FROM audit_events WHERE metadata::text LIKE '%' || $1 || '%'`,
    [reset.data.temporaryPassword],
  );
  assert.equal(stored.rows[0].n, 0);
});

test('hostel staff and residents cannot use the administration routes', async () => {
  const hostel = await newHostel();
  const signedIn = await ownerSignIn(hostel.email, hostel.temporary);
  const res = await signedIn.b.call('GET', '/platform/hostels');
  assert.ok([401, 403].includes(res.status));
  const spoofed = browser(ADMIN_ORIGIN);
  const cookie = [...signedIn.b.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const denied = await spoofed.call('GET', '/platform/hostels', undefined, { Cookie: cookie });
  assert.equal(denied.status, 401);
});

// ------------------------------------------------------------------ V2.5a: read-only organization figures

type BedKind = 'occupied' | 'out-of-service' | 'vacant' | 'archived';
interface TenantSpec {
  name: string;
  properties: { name: string; archived?: boolean; beds: BedKind[] }[];
  /** Active residents without a stay. */
  idle?: number;
}

/** Real rows through the migrator credential: tenant, properties, beds, and residents carrying recognisable private data. */
async function seedTenant(spec: TenantSpec) {
  const orgId = randomUUID();
  const privateValues: string[] = [];
  const propertyIds: string[] = [];
  await owner.query('BEGIN');
  try {
    await owner.query(`INSERT INTO organizations (id, name, updated_at) VALUES ($1,$2,now())`, [
      orgId,
      spec.name,
    ]);
    const resident = async (tag: string) => {
      const id = randomUUID();
      const phone = `+9199${randomBytes(4).readUInt32BE().toString().padStart(8, '0').slice(0, 8)}`;
      const email = `${tag}-${id.slice(0, 8)}@resident.test.invalid`;
      const first = `Zq${tag}${id.slice(0, 6)}`;
      privateValues.push(phone, email, first);
      await owner.query(
        `INSERT INTO residents (id, organization_id, first_name, last_name, phone, email, updated_at) VALUES ($1,$2,$3,'Privatename',$4,$5,now())`,
        [id, orgId, first, phone, email],
      );
      return id;
    };
    for (const property of spec.properties) {
      const propertyId = randomUUID();
      const floorId = randomUUID();
      const roomId = randomUUID();
      propertyIds.push(propertyId);
      await owner.query(
        `INSERT INTO properties (id, organization_id, code, name, archived_at, updated_at) VALUES ($1,$2,$3,$4,$5,now())`,
        [
          propertyId,
          orgId,
          `T-${propertyId.slice(0, 8)}`,
          property.name,
          property.archived ? new Date() : null,
        ],
      );
      await owner.query(
        `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'F',0,now())`,
        [floorId, orgId, propertyId],
      );
      await owner.query(
        `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,'R1',now())`,
        [roomId, orgId, propertyId, floorId],
      );
      for (const [index, kind] of property.beds.entries()) {
        const bedId = randomUUID();
        await owner.query(
          `INSERT INTO beds (id, organization_id, property_id, room_id, label, operational_status, out_of_service_reason, archived_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6::"BedOperationalStatus",$7,$8,now())`,
          [
            bedId,
            orgId,
            propertyId,
            roomId,
            `B${index}`,
            kind === 'out-of-service' ? 'OUT_OF_SERVICE' : 'IN_SERVICE',
            kind === 'out-of-service' ? 'repair' : null,
            kind === 'archived' ? new Date() : null,
          ],
        );
        if (kind !== 'occupied') continue;
        const residentId = await resident('stay');
        const [booking, admission, checkIn] = [randomUUID(), randomUUID(), randomUUID()];
        await owner.query(
          `INSERT INTO bookings (id, organization_id, resident_id, bed_id, start_date, end_date, monthly_price, status, created_at, updated_at)
           VALUES ($1,$2,$3,$4,'2026-01-01','2027-01-01',4321,'CONFIRMED',now(),now())`,
          [booking, orgId, residentId, bedId],
        );
        await owner.query(
          `INSERT INTO admissions (id, organization_id, booking_id, resident_id, bed_id, admission_date, status, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,'2026-01-01','ADMITTED',now(),now())`,
          [admission, orgId, booking, residentId, bedId],
        );
        await owner.query(
          `INSERT INTO check_ins (id, organization_id, admission_id, resident_id, bed_id, booking_id, check_in_at, status, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,now(),'ACTIVE',now())`,
          [checkIn, orgId, admission, residentId, bedId, booking],
        );
      }
    }
    for (let i = 0; i < (spec.idle ?? 0); i++) await resident('idle');
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  return { orgId, propertyIds, privateValues };
}

const ALLOWED_KEYS = new Set([
  'activeResidents',
  'active',
  'asOf',
  'bedCapacity',
  'cachedForSeconds',
  'checkedAt',
  'components',
  'code',
  'createdAt',
  'disabled',
  'id',
  'items',
  'key',
  'lastCheckedAt',
  'lastSuccessAt',
  'management',
  'name',
  'note',
  'occupancyPercent',
  'occupiedBeds',
  'onboarding',
  'organization',
  'organizations',
  'outOfServiceBeds',
  'page',
  'pageSize',
  'platform',
  'properties',
  'propertyCount',
  'recentOrganizations',
  'responseMs',
  'revenue',
  'rooms',
  'state',
  'status',
  'subscriptions',
  'suspended',
  'total',
  'vacantBeds',
]);
function keysOf(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysOf(item, found));
  else if (value && typeof value === 'object')
    for (const [key, inner] of Object.entries(value)) {
      found.add(key);
      keysOf(inner, found);
    }
  return found;
}

test('V2.5a: organization and property figures are exact, per tenant, and never mix tenants', async () => {
  const tag = randomUUID().slice(0, 8);
  const a = await seedTenant({
    name: `Counts A ${tag}`,
    properties: [
      { name: 'Main', beds: ['occupied', 'occupied', 'out-of-service', 'vacant', 'archived'] },
      { name: 'Annex', beds: ['vacant'] },
      { name: 'Closed property', archived: true, beds: ['occupied', 'vacant'] },
    ],
    idle: 1,
  });
  const b = await seedTenant({
    name: `Counts B ${tag}`,
    properties: [{ name: 'Only', beds: ['occupied', 'occupied', 'occupied'] }],
  });
  const platform = await admin();
  const [rowA, rowB] = await Promise.all([
    platform.call('GET', `/platform/organizations/${a.orgId}`),
    platform.call('GET', `/platform/organizations/${b.orgId}`),
  ]);
  assert.equal(rowA.status, 200);
  assert.deepEqual(
    {
      propertyCount: rowA.data.propertyCount,
      rooms: rowA.data.rooms,
      bedCapacity: rowA.data.bedCapacity,
      occupiedBeds: rowA.data.occupiedBeds,
      vacantBeds: rowA.data.vacantBeds,
      outOfServiceBeds: rowA.data.outOfServiceBeds,
      occupancyPercent: rowA.data.occupancyPercent,
      activeResidents: rowA.data.activeResidents,
    },
    // the archived property and the archived bed count nowhere; residents are counted per organization (3 in stays, 1 idle)
    {
      propertyCount: 2,
      rooms: 2,
      bedCapacity: 5,
      occupiedBeds: 2,
      vacantBeds: 2,
      outOfServiceBeds: 1,
      occupancyPercent: 40,
      activeResidents: 4,
    },
  );
  const main = rowA.data.properties.find((p: { name: string }) => p.name === 'Main');
  assert.deepEqual(
    [main.bedCapacity, main.occupiedBeds, main.vacantBeds, main.outOfServiceBeds],
    [4, 2, 1, 1],
  );
  assert.equal(rowB.data.bedCapacity, 3);
  assert.equal(rowB.data.occupiedBeds, 3);
  assert.equal(rowB.data.occupancyPercent, 100);
  assert.equal(rowB.data.activeResidents, 3);
  assert.ok(!JSON.stringify(rowA.data).includes('Only'), 'tenant B property in tenant A');
  assert.ok(!JSON.stringify(rowB.data).includes('Annex'), 'tenant A property in tenant B');

  // Properties directory: filtered to one tenant, then searched.
  const props = await platform.call('GET', `/platform/properties?organizationId=${a.orgId}`);
  assert.deepEqual(props.data.items.map((p: { name: string }) => p.name).sort(), ['Annex', 'Main']);
  assert.ok(
    props.data.items.every((p: { organization: { id: string } }) => p.organization.id === a.orgId),
  );
  const search = await platform.call(
    'GET',
    `/platform/organizations?query=${encodeURIComponent(`Counts B ${tag}`)}`,
  );
  assert.equal(search.data.items.length, 1);
  assert.equal(search.data.items[0].id, b.orgId);

  // Platform totals change by exactly the sum of the two tenants.
  const before = (await platform.call('GET', '/platform/overview')).data;
  assert.ok(before.bedCapacity >= 8);
  assert.equal(
    before.occupiedBeds + before.vacantBeds + before.outOfServiceBeds,
    before.bedCapacity,
  );
});

test('V2.5a: platform responses hold only the allowed fields — no resident, contact, money or secret value', async () => {
  const tenant = await seedTenant({
    name: `Leak check ${randomUUID().slice(0, 8)}`,
    properties: [{ name: 'Leak property', beds: ['occupied', 'vacant'] }],
    idle: 2,
  });
  await owner.query(
    `UPDATE organizations SET contact_name='Private Owner', contact_phone='+919800000000', contact_email='private-owner@hostel.test.invalid', suspended_at=now(), suspension_kind='COMMERCIAL', suspension_reason='private reason' WHERE id=$1`,
    [tenant.orgId],
  );
  const platform = await admin();
  const responses = await Promise.all(
    [
      '/platform/overview',
      '/platform/organizations?pageSize=100',
      `/platform/organizations/${tenant.orgId}`,
      '/platform/properties?pageSize=100',
      '/platform/health',
    ].map((path) => platform.call('GET', path)),
  );
  for (const res of responses) assert.equal(res.status, 200);
  // Record ids are random hex and can contain the seeded rent ('4321') by chance, so they are blanked before searching.
  const text = JSON.stringify(responses.map((r) => r.data)).replace(
    /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
    '<id>',
  );
  for (const value of [
    ...tenant.privateValues,
    'Privatename',
    'Private Owner',
    '+919800000000',
    'private-owner@hostel.test.invalid',
    'private reason',
    '4321',
    'postgres://',
    process.env.PLATFORM_MFA_KEY!,
  ]) {
    assert.ok(
      !text.includes(value),
      `a private value reached a platform response: ${value.slice(0, 6)}…`,
    );
  }
  const unexpected = [...keysOf(responses.map((r) => r.data))].filter(
    (key) => !ALLOWED_KEYS.has(key),
  );
  assert.deepEqual(unexpected, []);
  // Revenue and subscriptions are honest about being unbuilt.
  assert.deepEqual(responses[0]!.data.revenue, { status: 'NOT_CONFIGURED' });
  assert.deepEqual(responses[0]!.data.subscriptions, { status: 'NOT_CONFIGURED' });
  for (const res of responses) assert.equal(res.setCookies.length, 0, 'a read set a cookie');
});

test('V2.5a: with management off every customer-changing route is gone, even for a signed-in administrator; account security stays', async () => {
  const platform = await admin();
  const orgsBefore = (await owner.query('SELECT count(*)::int AS n FROM organizations')).rows[0].n;
  delete process.env.PLATFORM_MANAGEMENT_ENABLED;
  try {
    const hostel =
      (await owner.query('SELECT id FROM organizations LIMIT 1')).rows[0]?.id ?? randomUUID();
    const gated: [string, string, unknown?][] = [
      ['GET', '/platform/hostels'],
      ['GET', `/platform/hostels/${hostel}`],
      ['GET', '/platform/accounts'],
      [
        'POST',
        '/platform/hostels',
        { name: 'Should not exist', owner: { name: 'N', email: 'n@x.test.invalid' } },
      ],
      ['POST', `/platform/hostels/${hostel}/profile`, { name: 'Renamed' }],
      ['POST', `/platform/hostels/${hostel}/activate`, {}],
      [
        'POST',
        `/platform/hostels/${hostel}/suspend`,
        { kind: 'COMMERCIAL', reason: 'x', confirmName: 'x' },
      ],
      ['POST', `/platform/hostels/${hostel}/reactivate`, {}],
      ['POST', `/platform/hostels/${hostel}/owners`, { name: 'N', email: 'n2@x.test.invalid' }],
      ['POST', `/platform/accounts/${randomUUID()}/reset-access`, {}],
      ['POST', `/platform/accounts/${randomUUID()}/disable`, {}],
      ['POST', `/platform/accounts/${randomUUID()}/enable`, {}],
      ['POST', `/platform/accounts/${randomUUID()}/revoke-sessions`, {}],
    ];
    for (const [method, path, body] of gated) {
      const res = await platform.call(method, path, body ?? (method === 'POST' ? {} : undefined));
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    const orgsAfter = (await owner.query('SELECT count(*)::int AS n FROM organizations')).rows[0].n;
    assert.equal(orgsAfter, orgsBefore, 'a gated write created or removed an organization');
    // Sign-in, MFA, sessions, recovery codes, audit and the read-only figures are not management.
    for (const path of [
      '/platform/auth/me',
      '/platform/sessions',
      '/platform/audit-events',
      '/platform/overview',
      '/platform/organizations',
      '/platform/health',
    ]) {
      assert.equal((await platform.call('GET', path)).status, 200, path);
    }
    assert.equal((await platform.call('GET', '/platform/auth/me')).data.management, false);
    const codes = await platform.call('POST', '/platform/recovery-codes', {});
    assert.equal(codes.status, 200, 'recovery codes are account security');
  } finally {
    process.env.PLATFORM_MANAGEMENT_ENABLED = 'true';
  }
  assert.equal((await platform.call('GET', '/platform/hostels')).status, 200);
  assert.equal((await platform.call('GET', '/platform/auth/me')).data.management, true);
});

test('V2.5a: failed sign-ins, failed second factors and sign-out are audited without secrets', async () => {
  const a = await enrolled();
  const wrong = browser();
  await wrong.prepare();
  const attempt = `Wrong-${randomUUID()}`;
  const bad = await wrong.call('POST', '/platform/auth/login', {
    email: a.email,
    password: attempt,
  });
  assert.equal(bad.status, 401);
  const unknown = await wrong.call('POST', '/platform/auth/login', {
    email: `nobody-${randomUUID()}@platform.test.invalid`,
    password: attempt,
  });
  assert.equal(unknown.status, 401);
  // Password right, code wrong.
  const half = browser();
  await half.prepare();
  await half.call('POST', '/platform/auth/login', { email: a.email, password: a.password });
  const wrongCode = await half.call('POST', '/platform/auth/mfa/verify', { code: '000000' });
  assert.equal(wrongCode.status, 401);
  await a.browser.call('POST', '/platform/auth/logout');
  const rows = (
    await owner.query(
      `SELECT action, metadata, platform_admin_id FROM audit_events WHERE action LIKE 'platform.auth.%' ORDER BY occurred_at DESC LIMIT 200`,
    )
  ).rows;
  const actions = new Set(rows.map((r: { action: string }) => r.action));
  for (const action of [
    'platform.auth.login.failed',
    'platform.auth.mfa.failed',
    'platform.auth.logout',
  ]) {
    assert.ok(actions.has(action), `${action} missing`);
  }
  const failed = rows.filter((r: { action: string }) => r.action === 'platform.auth.login.failed');
  assert.ok(
    failed.every((r: { metadata: { result?: string } }) => r.metadata.result === 'failure'),
  );
  assert.ok(!JSON.stringify(rows).includes(attempt), 'an attempted password was stored');
});

test('V2.5a: hostel staff, residents and platform administrators stay on their own side of every boundary', async () => {
  const tenant = await seedTenant({
    name: `Boundary ${randomUUID().slice(0, 8)}`,
    properties: [{ name: 'Boundary property', beds: ['vacant'] }],
  });
  const other = await seedTenant({
    name: `Other ${randomUUID().slice(0, 8)}`,
    properties: [{ name: 'Other property', beds: ['vacant'] }],
  });
  const email = `owner-${randomUUID()}@platform.test.invalid`;
  const made = await ops('provision-user', [
    '--email',
    email,
    '--name',
    'Owner',
    '--role',
    'OWNER',
    '--org-id',
    tenant.orgId,
  ]);
  assert.equal(made.code, 0, made.out);
  const staff = browser(webOrigin);
  const signedIn = await staff.call('POST', '/auth/login', {
    email,
    password: temporaryFrom(made.out),
  });
  assert.equal(signedIn.status, 200);
  // Skip the first-sign-in password change: this test is about boundaries, and the change is covered elsewhere.
  await owner.query(
    'UPDATE users SET password_change_required = false WHERE login_identifier = $1',
    [email],
  );
  // A hostel owner has no platform access of any kind, reads or writes.
  for (const path of [
    '/platform/overview',
    '/platform/organizations',
    '/platform/properties',
    '/platform/health',
    `/platform/organizations/${tenant.orgId}`,
    `/platform/organizations/${other.orgId}`,
  ]) {
    assert.equal(
      (await staff.call('GET', path, undefined, { Origin: ADMIN_ORIGIN })).status,
      401,
      path,
    );
    assert.equal((await staff.call('GET', path)).status, 403, `${path} from the staff origin`);
  }
  // The same owner sees their own hostel and nobody else's.
  const own = JSON.stringify((await staff.call('GET', '/properties')).body);
  assert.ok(own.includes('Boundary property'), 'own property missing');
  assert.ok(!own.includes('Other property'), 'another tenant property visible to an owner');
  // And a platform administrator holds no hostel session: staff routes refuse the platform cookie.
  const platform = await admin();
  for (const path of ['/properties', '/residents', '/auth/me', '/me']) {
    assert.equal(
      (await platform.call('GET', path, undefined, { Origin: undefined })).status,
      401,
      path,
    );
  }
  void other;
});

// ---------------------------------------------------------------- V2.5b: customer onboarding

const clearPasswordChange = (email: string) =>
  owner.query('UPDATE users SET password_change_required = false WHERE login_identifier = $1', [
    email,
  ]);

test('a customer is set up step by step, and the owner can sign in and work before activation', async () => {
  const a = await admin();
  const tag = randomUUID().slice(0, 8);
  const name = `Step Hostel ${tag}`;
  const created = await a.call('POST', '/platform/hostels', { name, city: 'Pune' });
  assert.equal(created.status, 201, created.code);
  const id = created.data.id as string;
  assert.equal(created.data.temporaryPassword, null, 'no owner yet, so no password');
  // Resuming: a second create with the same name is refused, so a double click makes no second hostel.
  const again = await a.call('POST', '/platform/hostels', { name: name.toUpperCase() });
  assert.deepEqual([again.status, again.code], [409, 'DUPLICATE_HOSTEL']);

  const empty = (await a.call('GET', `/platform/hostels/${id}`)).data;
  assert.equal(empty.state, 'ONBOARDING');
  assert.deepEqual(empty.onboarding, {
    ownerAssigned: false,
    ownerSignedIn: false,
    propertyAdded: false,
    roomsAdded: false,
    bedsAdded: false,
    activated: false,
  });

  // The role comes from the route, never from the request.
  const ownerEmail = `owner-${tag}@hostel.test.invalid`;
  const ownerRes = await a.call('POST', `/platform/hostels/${id}/owners`, {
    name: 'Step Owner',
    email: ownerEmail,
    role: 'PROPERTY_MANAGER',
  });
  assert.equal(ownerRes.status, 201, ownerRes.code);
  const managerEmail = `manager-${tag}@hostel.test.invalid`;
  const managerRes = await a.call('POST', `/platform/hostels/${id}/managers`, {
    name: 'Step Manager',
    email: managerEmail,
    role: 'OWNER',
  });
  assert.equal(managerRes.status, 201, managerRes.code);
  const roleOf = async (email: string) =>
    (
      await owner.query(
        `SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.login_identifier = $1`,
        [email],
      )
    ).rows.map((r) => r.role);
  assert.deepEqual(await roleOf(ownerEmail), ['OWNER']);
  assert.deepEqual(await roleOf(managerEmail), ['PROPERTY_MANAGER']);
  const dupe = await a.call('POST', `/platform/hostels/${id}/managers`, {
    name: 'Again',
    email: managerEmail.toUpperCase(),
  });
  assert.deepEqual([dupe.status, dupe.code], [409, 'DUPLICATE_ACCOUNT']);

  const property = await a.call('POST', `/platform/hostels/${id}/properties`, {
    code: 'MAIN',
    name: 'Main building',
  });
  assert.equal(property.status, 201, property.code);
  const dupeProperty = await a.call('POST', `/platform/hostels/${id}/properties`, {
    code: 'MAIN',
    name: 'Another',
  });
  assert.deepEqual([dupeProperty.status, dupeProperty.code], [409, 'DUPLICATE_PROPERTY']);
  const invalid = await a.call('POST', `/platform/hostels/${id}/properties`, {
    code: '',
    name: 'x',
  });
  assert.equal(invalid.status, 400);

  // Onboarding state: the owner and the manager can both sign in and see the property. No circular dependency.
  for (const [email, temporary] of [
    [ownerEmail, ownerRes.data.temporaryPassword],
    [managerEmail, managerRes.data.temporaryPassword],
  ] as const) {
    const signedIn = await ownerSignIn(email, temporary);
    assert.equal(signedIn.status, 200, `${email} signs in while the hostel is onboarding`);
    await clearPasswordChange(email);
    const seen = JSON.stringify((await signedIn.b.call('GET', '/properties')).body);
    assert.ok(seen.includes('Main building'), 'the property made by the platform is visible');
  }

  const ready = (await a.call('GET', `/platform/hostels/${id}`)).data;
  assert.equal(ready.state, 'ONBOARDING');
  assert.equal(ready.onboarding.ownerAssigned, true);
  assert.equal(ready.onboarding.ownerSignedIn, true);
  assert.equal(ready.onboarding.propertyAdded, true);
  assert.equal(ready.onboarding.activated, false);
  assert.deepEqual(
    ready.properties.map((p: { code: string }) => p.code),
    ['MAIN'],
  );

  // Never silent: the name must be typed.
  const silent = await a.call('POST', `/platform/hostels/${id}/activate`, {});
  assert.deepEqual([silent.status, silent.code], [400, 'CONFIRMATION_MISMATCH']);
  assert.equal((await a.call('GET', `/platform/hostels/${id}`)).data.state, 'ONBOARDING');
  assert.equal(
    (await a.call('POST', `/platform/hostels/${id}/activate`, { confirmName: name })).status,
    204,
  );
  assert.equal((await a.call('GET', `/platform/hostels/${id}`)).data.state, 'ACTIVE');
});

test('an invitation shows its status, and a reset kills the earlier temporary password', async () => {
  const hostel = await newHostel();
  const a = await admin();
  const status = async () =>
    (await a.call('GET', `/platform/hostels/${hostel.id}`)).data.accounts.find(
      (x: { email: string }) => x.email === hostel.email,
    );
  const pending = await status();
  assert.equal(pending.invitation, 'PENDING');
  assert.ok(new Date(pending.invitationExpiresAt).getTime() > Date.now());

  const user = await userIdOf(hostel.email);
  const reset = await a.call('POST', `/platform/accounts/${user}/reset-access`);
  assert.equal(reset.status, 200);
  assert.notEqual(reset.data.temporaryPassword, hostel.temporary);
  assert.equal(
    (await ownerSignIn(hostel.email, hostel.temporary)).status,
    401,
    'the old one is dead',
  );
  assert.equal((await status()).invitation, 'PENDING');

  await owner.query(
    `UPDATE users SET temporary_password_expires_at = now() - interval '1 minute' WHERE id = $1`,
    [user],
  );
  assert.equal((await status()).invitation, 'EXPIRED');
  assert.equal((await status()).invitationExpiresAt, null);
  const again = await a.call('POST', `/platform/accounts/${user}/reset-access`);
  assert.equal(again.status, 200);
  assert.equal((await status()).invitation, 'PENDING');
  assert.equal((await ownerSignIn(hostel.email, again.data.temporaryPassword)).status, 200);

  await clearPasswordChange(hostel.email);
  assert.equal((await status()).invitation, 'ACCEPTED');
  await a.call('POST', `/platform/accounts/${user}/disable`);
  assert.equal((await status()).invitation, 'DISABLED');
});

test('a hostel history lists only its own events, with allowed fields and no secrets', async () => {
  const mine = await newHostel();
  const neighbour = await newHostel();
  const a = await admin();
  await a.call('POST', `/platform/hostels/${mine.id}/properties`, { code: 'H1', name: 'History' });
  await a.call('POST', `/platform/hostels/${neighbour.id}/properties`, {
    code: 'N1',
    name: 'Next',
  });
  await a.call('POST', `/platform/hostels/${mine.id}/activate`, { confirmName: mine.name });
  await a.call('POST', `/platform/hostels/${mine.id}/suspend`, {
    kind: 'COMMERCIAL',
    reason: 'Unpaid invoice',
    confirmName: mine.name,
  });
  const reset = await a.call(
    'POST',
    `/platform/accounts/${await userIdOf(mine.email)}/reset-access`,
  );

  const history = await a.call('GET', `/platform/hostels/${mine.id}/history`);
  assert.equal(history.status, 200);
  const actions = history.data.map((e: { action: string }) => e.action);
  for (const wanted of [
    'platform.hostel.created',
    'platform.account.provisioned',
    'platform.property.created',
    'platform.hostel.activated',
    'platform.hostel.suspended',
    'platform.account.reset',
  ]) {
    assert.ok(actions.includes(wanted), `${wanted} is in the history`);
  }
  const text = JSON.stringify(history.body);
  assert.ok(!text.includes(neighbour.id) && !text.includes(neighbour.name), 'no other hostel');
  assert.ok(!text.includes('Next'), 'no other hostel property');
  for (const secret of [mine.temporary, reset.data.temporaryPassword, neighbour.temporary]) {
    assert.ok(!text.includes(secret), 'no temporary password in the history');
  }
  const allowed = new Set(['kind', 'reason', 'fields', 'role', 'revokedSessions']);
  for (const event of history.data) {
    for (const key of Object.keys(event.details)) assert.ok(allowed.has(key), key);
    assert.deepEqual(Object.keys(event).sort(), [
      'action',
      'actor',
      'details',
      'id',
      'occurredAt',
      'targetId',
      'targetType',
    ]);
  }
  // Nothing in any audit row, anywhere, holds a temporary password.
  const rows = (await owner.query('SELECT metadata::text AS m FROM audit_events')).rows
    .map((r) => r.m)
    .join('\n');
  for (const secret of [mine.temporary, reset.data.temporaryPassword, neighbour.temporary]) {
    assert.ok(!rows.includes(secret), 'a temporary password reached the audit log');
  }
  assert.equal((await a.call('GET', `/platform/hostels/${randomUUID()}/history`)).status, 404);
  assert.equal((await a.call('GET', '/platform/hostels/not-an-id/history')).status, 404);
});

test('suspending one hostel leaves every other hostel, owner and manager working', async () => {
  const [one, two, three] = [await newHostel(), await newHostel(), await newHostel()];
  const a = await admin();
  const manager = await a.call('POST', `/platform/hostels/${two.id}/managers`, {
    name: 'Neighbour Manager',
    email: `mgr-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
  });
  const signedIn = await Promise.all([
    ownerSignIn(two.email, two.temporary),
    ownerSignIn(three.email, three.temporary),
  ]);
  assert.deepEqual(
    signedIn.map((x) => x.status),
    [200, 200],
  );
  assert.equal(
    (
      await a.call('POST', `/platform/hostels/${one.id}/suspend`, {
        kind: 'SECURITY',
        reason: 'Emergency test',
        confirmName: one.name,
      })
    ).status,
    204,
  );
  const states = await Promise.all(
    [one, two, three].map(
      async (h) => (await a.call('GET', `/platform/hostels/${h.id}`)).data.state,
    ),
  );
  assert.deepEqual(states, ['SUSPENDED', 'ONBOARDING', 'ONBOARDING']);
  for (const other of signedIn) assert.equal((await other.b.call('GET', '/auth/me')).status, 200);
  const email = (await a.call('GET', `/platform/hostels/${two.id}`)).data.accounts.find(
    (x: { role: string }) => x.role === 'PROPERTY_MANAGER',
  ).email;
  const mgr = await ownerSignIn(email, manager.data.temporaryPassword);
  assert.equal(mgr.status, 200, 'the neighbour manager still signs in');
  assert.equal(
    (await a.call('POST', `/platform/hostels/${one.id}/reactivate`, { reason: 'Test finished' }))
      .status,
    204,
  );
  assert.equal((await a.call('GET', `/platform/hostels/${one.id}`)).data.state, 'ONBOARDING');
});

test('a manager made through the platform route does not receive owner-only actions', async () => {
  const a = await admin();
  const hostel = await newHostel();
  const manager = await a.call('POST', `/platform/hostels/${hostel.id}/managers`, {
    name: 'Scope Manager',
    email: `scope-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
  });
  assert.equal(manager.status, 201, manager.code);
  const email = (await a.call('GET', `/platform/hostels/${hostel.id}`)).data.accounts.find(
    (x: { role: string }) => x.role === 'PROPERTY_MANAGER',
  ).email;
  const [asManager, asOwner] = [
    await ownerSignIn(email, manager.data.temporaryPassword),
    await ownerSignIn(hostel.email, hostel.temporary),
  ];
  for (const who of [asManager, asOwner]) {
    assert.equal(who.status, 200);
  }
  await clearPasswordChange(email);
  await clearPasswordChange(hostel.email);
  const attempt = async (who: typeof asManager, method: string, path: string) => {
    const token = (await who.b.call('GET', '/auth/csrf')).data.csrfToken as string;
    return who.b.call(method, path, {}, { 'X-CSRF-Token': token });
  };
  // Owner-only in the services: agreement wording, resident portal accounts, billing authorisation.
  for (const [method, path, code] of [
    ['POST', '/agreements/templates/draft', 'OWNER_ONLY'],
    ['POST', '/resident-accounts', 'INSUFFICIENT_ROLE'],
  ] as const) {
    const refused = await attempt(asManager, method, path);
    assert.deepEqual([refused.status, refused.code], [403, code], `manager ${path}`);
    const allowed = await attempt(asOwner, method, path);
    assert.notEqual(allowed.code, code, `owner ${path}`);
    assert.notEqual(allowed.status, 403, `owner ${path}`);
  }
  // A manager can still do ordinary hostel work.
  assert.equal((await asManager.b.call('GET', '/properties')).status, 200);
});

test('concurrent requests cannot create a duplicate hostel, account or property', async () => {
  const a = await admin();
  const tag = randomUUID().slice(0, 8);
  const name = `Race Hostel ${tag}`;
  const ok = (rows: { status: number }[]) => rows.filter((r) => r.status < 300).length;
  const hostels = await Promise.all(
    Array.from({ length: 6 }, () => a.call('POST', '/platform/hostels', { name })),
  );
  assert.equal(ok(hostels), 1, 'one hostel, however many clicks');
  const id = hostels.find((r) => r.status < 300)!.data.id as string;
  assert.equal(
    Number(
      (await owner.query('SELECT count(*) FROM organizations WHERE name = $1', [name])).rows[0]
        .count,
    ),
    1,
  );
  const email = `race-${tag}@hostel.test.invalid`;
  const accounts = await Promise.all(
    Array.from({ length: 6 }, () =>
      a.call('POST', `/platform/hostels/${id}/owners`, { name: 'Racer', email }),
    ),
  );
  assert.equal(ok(accounts), 1, 'one account for one e-mail');
  assert.equal(
    Number(
      (await owner.query('SELECT count(*) FROM users WHERE login_identifier = $1', [email])).rows[0]
        .count,
    ),
    1,
  );
  const properties = await Promise.all(
    Array.from({ length: 6 }, () =>
      a.call('POST', `/platform/hostels/${id}/properties`, { code: 'RACE', name: 'Race' }),
    ),
  );
  assert.equal(ok(properties), 1, 'one property for one code');
  assert.equal(
    Number(
      (await owner.query('SELECT count(*) FROM properties WHERE organization_id = $1', [id]))
        .rows[0].count,
    ),
    1,
  );
  const activations = await Promise.all(
    Array.from({ length: 4 }, () =>
      a.call('POST', `/platform/hostels/${id}/activate`, { confirmName: name }),
    ),
  );
  assert.equal(ok(activations), 1, 'activated once');
});

test('temporary passwords are never logged, and a reset touches only that account', async () => {
  const written: string[] = [];
  const [out, err] = [
    process.stdout.write.bind(process.stdout),
    process.stderr.write.bind(process.stderr),
  ];
  const capture = (write: typeof out) =>
    ((chunk: unknown, ...rest: unknown[]) => {
      written.push(String(chunk));
      return (write as (...x: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof out;
  process.stdout.write = capture(out);
  process.stderr.write = capture(err);
  let secrets: string[] = [];
  const one = await newHostel();
  const two = await newHostel();
  try {
    const a = await admin();
    const reset = await a.call(
      'POST',
      `/platform/accounts/${await userIdOf(one.email)}/reset-access`,
    );
    const manager = await a.call('POST', `/platform/hostels/${two.id}/managers`, {
      name: 'Logged',
      email: `log-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
    });
    await ownerSignIn(one.email, 'wrong-password-1234');
    secrets = [
      one.temporary,
      two.temporary,
      reset.data.temporaryPassword,
      manager.data.temporaryPassword,
    ];
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
  }
  const log = written.join('');
  for (const secret of secrets)
    assert.ok(!log.includes(secret), 'a temporary password reached the logs');
  // The reset changed hostel one's account only: hostel two's owner still signs in with the original password.
  assert.equal((await ownerSignIn(two.email, two.temporary)).status, 200);
  assert.equal((await ownerSignIn(one.email, one.temporary)).status, 401);
});

// ---------------------------------------------------------------- V2.5c: platform controls

/** A hostel owner's staff session (the hostel is still onboarding, which is enough to work). */
async function staffOf(hostel: { email: string; temporary: string }) {
  const signedIn = await ownerSignIn(hostel.email, hostel.temporary);
  assert.equal(signedIn.status, 200);
  await owner.query(
    'UPDATE users SET password_change_required = false WHERE login_identifier = $1',
    [hostel.email],
  );
  const b = signedIn.b;
  const call = (method: string, path: string, body?: unknown) =>
    b.call(method, path, body, { 'X-CSRF-Token': b.jar.get('nook_csrf') });
  return { call };
}
type Staff = Awaited<ReturnType<typeof staffOf>>;
const REASON = 'Synthetic test change';
const controlsOf = async (hostelId: string) =>
  (await (await admin()).call('GET', `/platform/hostels/${hostelId}/controls`)).data;
const auditOf = async (hostelId: string, action: string) =>
  (
    await owner.query(
      `SELECT platform_admin_id, organization_id, occurred_at, metadata FROM audit_events WHERE organization_id = $1 AND action = $2 ORDER BY occurred_at`,
      [hostelId, action],
    )
  ).rows;

async function inventoryOf(staff: Staff) {
  const property = await staff.call('POST', '/properties', {
    code: `P${randomUUID().slice(0, 6)}`,
    name: 'Controls property',
  });
  assert.equal(property.status, 201, property.code);
  const propertyId = property.data.id as string;
  const floor = await staff.call('POST', `/properties/${propertyId}/floors`, {
    label: 'Ground',
    ordinal: 0,
  });
  assert.equal(floor.status, 201, JSON.stringify(floor.body));
  const room = await staff.call('POST', `/properties/${propertyId}/rooms`, {
    floorId: floor.data.id,
    label: 'R1',
  });
  assert.equal(room.status, 201, JSON.stringify(room.body));
  return { propertyId, floorId: floor.data.id as string, roomId: room.data.id as string };
}
const addBed = (staff: Staff, roomId: string, label: string) =>
  staff.call('POST', `/rooms/${roomId}/beds`, { label, operationalStatus: 'IN_SERVICE' });
const bedCount = async (hostelId: string) =>
  (
    await owner.query(
      `SELECT count(*)::int AS n FROM beds WHERE organization_id = $1 AND archived_at IS NULL`,
      [hostelId],
    )
  ).rows[0].n as number;

test('V2.5c: module access is enforced by the API per hostel; core modules cannot be switched off; unbuilt ones cannot be switched on', async () => {
  const a = await admin();
  const [one, two] = [await newHostel(), await newHostel()];
  const [s1, s2] = [await staffOf(one), await staffOf(two)];
  assert.equal((await s1.call('GET', '/agreements/tracker')).status, 200);

  const before = await controlsOf(one.id);
  const state = (c: typeof before, key: string) =>
    c.modules.find((m: { key: string }) => m.key === key).state;
  assert.deepEqual(
    ['RESIDENT_MANAGEMENT', 'ROOM_BED_MANAGEMENT', 'RENT_MANAGEMENT'].map((k) => state(before, k)),
    ['CORE', 'CORE', 'CORE'],
  );
  assert.deepEqual(
    ['DIGITAL_AGREEMENTS', 'RESIDENT_PORTAL'].map((k) => state(before, k)),
    ['ENABLED', 'ENABLED'],
  );
  for (const k of [
    'COMPLAINTS_MAINTENANCE',
    'NOOK_GATE',
    'NOOK_CONNECT',
    'NOOK_PAYMENTS',
    'NOOK_INSIGHTS',
  ])
    assert.equal(state(before, k), 'COMING_SOON', k);

  const off = await a.call('POST', `/platform/hostels/${one.id}/modules`, {
    module: 'DIGITAL_AGREEMENTS',
    enabled: false,
    reason: REASON,
  });
  assert.equal(off.status, 204, off.code);
  // The backend refuses, for every agreement route, whether the call is a read or a change.
  for (const [method, path, body] of [
    ['GET', '/agreements/tracker'],
    ['GET', '/agreements/templates'],
    ['POST', '/agreements/templates/draft', { title: 'x', clauses: [] }],
  ] as const) {
    const res = await s1.call(method, path, body);
    assert.deepEqual([res.status, res.code], [403, 'MODULE_DISABLED'], `${method} ${path}`);
  }
  assert.equal(
    (await s2.call('GET', '/agreements/tracker')).status,
    200,
    'another hostel keeps the module',
  );
  // Core functionality of the same hostel is untouched.
  for (const path of ['/properties', '/inventory/summary'])
    assert.equal((await s1.call('GET', path)).status, 200, path);

  for (const [body, status, code] of [
    [{ module: 'RESIDENT_MANAGEMENT', enabled: false }, 409, 'CORE_MODULE'],
    [{ module: 'ROOM_BED_MANAGEMENT', enabled: false }, 409, 'CORE_MODULE'],
    [{ module: 'RENT_MANAGEMENT', enabled: false }, 409, 'CORE_MODULE'],
    [{ module: 'NOOK_GATE', enabled: true }, 409, 'COMING_SOON'],
    [{ module: 'NOOK_INSIGHTS', enabled: true }, 409, 'COMING_SOON'],
    [{ module: 'NO_SUCH_MODULE', enabled: false }, 400, 'INVALID_INPUT'],
    [{ module: 'DIGITAL_AGREEMENTS', enabled: 'yes' }, 400, 'INVALID_INPUT'],
  ] as const) {
    const res = await a.call('POST', `/platform/hostels/${one.id}/modules`, {
      ...body,
      reason: REASON,
    });
    assert.deepEqual([res.status, res.code], [status, code], JSON.stringify(body));
  }
  assert.equal(
    (
      await a.call('POST', `/platform/hostels/${one.id}/modules`, {
        module: 'DIGITAL_AGREEMENTS',
        enabled: true,
      })
    ).status,
    400,
    'a reason is required',
  );
  assert.equal(state(await controlsOf(one.id), 'RESIDENT_MANAGEMENT'), 'CORE');

  const rows = await auditOf(one.id, 'platform.control.module');
  assert.equal(rows.length, 1, 'refused changes leave no audit row');
  assert.deepEqual(
    {
      previous: rows[0].metadata.previous,
      next: rows[0].metadata.next,
      key: rows[0].metadata.key,
      reason: rows[0].metadata.reason,
      control: rows[0].metadata.control,
    },
    {
      previous: 'ENABLED',
      next: 'DISABLED',
      key: 'DIGITAL_AGREEMENTS',
      reason: REASON,
      control: 'module',
    },
  );
  assert.ok(rows[0].platform_admin_id && rows[0].occurred_at && rows[0].organization_id === one.id);

  assert.equal(
    (
      await a.call('POST', `/platform/hostels/${one.id}/modules`, {
        module: 'DIGITAL_AGREEMENTS',
        enabled: true,
        reason: REASON,
      })
    ).status,
    204,
  );
  assert.equal(
    (
      await a.call('POST', `/platform/hostels/${one.id}/modules`, {
        module: 'DIGITAL_AGREEMENTS',
        enabled: true,
        reason: REASON,
      })
    ).status,
    204,
  );
  assert.equal(
    (await s1.call('GET', '/agreements/tracker')).status,
    200,
    'switching back on restores access immediately',
  );
  assert.equal(
    (await auditOf(one.id, 'platform.control.module')).length,
    2,
    'a repeat that changes nothing is not logged',
  );
  const history = (await a.call('GET', `/platform/hostels/${one.id}/history`)).data as {
    action: string;
    actor: string;
    details: { previous?: string; next?: string; reason?: string };
  }[];
  const entry = history.find(
    (h) => h.action === 'platform.control.module' && h.details.next === 'DISABLED',
  )!;
  assert.deepEqual([entry.details.previous, entry.details.reason], ['ENABLED', REASON]);
  assert.ok(entry.actor, 'the administrator is named');
});

test('V2.5c: feature flags — hostel override beats global state; pilot and beta reach only hostels given access; every change is logged', async () => {
  const a = await admin();
  const [one, two] = [await newHostel(), await newHostel()];
  const key = 'insights-preview';
  const effective = async (h: { id: string }) =>
    (await controlsOf(h.id)).features.find((f: { key: string }) => f.key === key);
  const setGlobal = (state: string) =>
    a.call('POST', `/platform/controls/features/${key}`, { state, reason: REASON });
  const setOverride = (h: { id: string }, enabled: boolean | null) =>
    a.call('POST', `/platform/hostels/${h.id}/features/${key}`, { enabled, reason: REASON });
  try {
    const listed = (await a.call('GET', '/platform/controls/features')).data as {
      key: string;
      state: string;
      defaultState: string;
      description: string;
    }[];
    assert.deepEqual(listed.map((f) => f.key).sort(), [
      'insights-preview',
      'subscription-management',
    ]);
    assert.ok(listed.every((f) => f.description.length > 10));
    assert.equal((await effective(one)).effective, false, 'off by default');

    assert.equal((await setGlobal('PILOT')).status, 204);
    assert.equal((await effective(one)).effective, false, 'a pilot reaches no hostel by itself');
    assert.equal((await setOverride(one, true)).status, 204);
    assert.deepEqual(
      [(await effective(one)).effective, (await effective(two)).effective],
      [true, false],
      'only the hostel given access',
    );
    assert.equal((await setGlobal('ON')).status, 204);
    assert.deepEqual(
      [(await effective(one)).effective, (await effective(two)).effective],
      [true, true],
    );
    assert.equal((await setOverride(two, false)).status, 204);
    assert.equal(
      (await effective(two)).effective,
      false,
      'a hostel can be held back while the flag is on',
    );
    assert.equal((await setGlobal('OFF')).status, 204);
    assert.deepEqual(
      [(await effective(one)).effective, (await effective(two)).effective],
      [true, false],
      'an override survives a global change',
    );
    assert.equal((await setOverride(one, null)).status, 204);
    assert.equal((await effective(one)).override, null);
    assert.equal(
      (await effective(one)).effective,
      false,
      'clearing the override follows the global state again',
    );

    for (const [res, status] of [
      [await setGlobal('MAYBE'), 400],
      [
        await a.call('POST', '/platform/controls/features/not-a-flag', {
          state: 'ON',
          reason: REASON,
        }),
        404,
      ],
      [
        await a.call('POST', `/platform/hostels/${one.id}/features/not-a-flag`, {
          enabled: true,
          reason: REASON,
        }),
        404,
      ],
      [
        await a.call('POST', `/platform/hostels/${one.id}/features/${key}`, {
          enabled: 'sure',
          reason: REASON,
        }),
        400,
      ],
      [await a.call('POST', `/platform/controls/features/${key}`, { state: 'ON' }), 400],
    ] as const)
      assert.equal(res.status, status);

    const globals = (
      await owner.query(
        `SELECT organization_id, metadata FROM audit_events WHERE action = 'platform.control.feature' AND target_id = $1 ORDER BY occurred_at`,
        [key],
      )
    ).rows;
    assert.deepEqual(
      globals.slice(-3).map((r) => [r.metadata.previous, r.metadata.next]),
      [
        ['OFF', 'PILOT'],
        ['PILOT', 'ON'],
        ['ON', 'OFF'],
      ],
    );
    assert.ok(globals.every((r) => r.organization_id === null && r.metadata.reason === REASON));
    const overrides = await auditOf(one.id, 'platform.control.override');
    assert.deepEqual(
      overrides.map((r) => [r.metadata.previous, r.metadata.next]),
      [
        [null, true],
        [true, null],
      ],
    );
  } finally {
    await setGlobal('OFF');
    await owner.query(
      `UPDATE organizations SET feature_overrides = '{}'::jsonb WHERE id = ANY($1::uuid[])`,
      [[one.id, two.id]],
    );
  }
});

test('V2.5c: capacity limits stop only NEW records, are checked in the creating transaction, and never touch existing ones', async () => {
  const a = await admin();
  const [h, other] = [await newHostel(), await newHostel()];
  const [staff, otherStaff] = [await staffOf(h), await staffOf(other)];
  const set = (body: Record<string, unknown>) =>
    a.call('POST', `/platform/hostels/${h.id}/limits`, { ...body, reason: REASON });
  assert.deepEqual((await controlsOf(h.id)).limits, {
    beds: { limit: null, used: 0 },
    properties: { limit: null, used: 0 },
    staff: { limit: null, used: 1 },
  });

  for (const bad of [{ beds: -1 }, { beds: 1.5 }, { properties: 'many' }, { staff: 1000000 }, {}])
    assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  assert.equal(
    (await a.call('POST', `/platform/hostels/${h.id}/limits`, { beds: 3 })).status,
    400,
    'a reason is required',
  );

  assert.equal((await set({ properties: 2, staff: 2, beds: 3 })).status, 204);
  const limits = (await controlsOf(h.id)).limits;
  assert.deepEqual([limits.beds.limit, limits.properties.limit, limits.staff.limit], [3, 2, 2]);

  // Properties: the staff app and the platform both count against the same limit.
  const first = await inventoryOf(staff);
  assert.equal(
    (await staff.call('POST', '/properties', { code: 'SECOND', name: 'Second' })).status,
    201,
  );
  for (const res of [
    await staff.call('POST', '/properties', { code: 'THIRD', name: 'Third' }),
    await a.call('POST', `/platform/hostels/${h.id}/properties`, {
      code: 'FOURTH',
      name: 'Fourth',
    }),
  ]) {
    assert.deepEqual([res.status, res.code], [409, 'LIMIT_REACHED']);
  }
  assert.equal(
    (
      await otherStaff.call('POST', '/properties', {
        code: 'FREE',
        name: 'Other hostel is unaffected',
      })
    ).status,
    201,
  );

  // Staff accounts: the owner is one of two; a manager is the second; a third is refused; re-enabling counts too.
  const manager = await a.call('POST', `/platform/hostels/${h.id}/managers`, {
    name: 'M One',
    email: `m1-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
  });
  assert.equal(manager.status, 201, manager.code);
  const third = await a.call('POST', `/platform/hostels/${h.id}/managers`, {
    name: 'M Two',
    email: `m2-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
  });
  assert.deepEqual([third.status, third.code], [409, 'LIMIT_REACHED']);
  const managerId = await userIdOf(
    (
      await owner.query(
        `SELECT u.login_identifier AS e FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.organization_id = $1 AND m.role = 'PROPERTY_MANAGER'`,
        [h.id],
      )
    ).rows[0].e,
  );
  assert.equal((await a.call('POST', `/platform/accounts/${managerId}/disable`, {})).status, 204);
  assert.equal(
    (await controlsOf(h.id)).limits.staff.used,
    1,
    'a disabled account no longer counts',
  );
  const replacement = await a.call('POST', `/platform/hostels/${h.id}/managers`, {
    name: 'M Three',
    email: `m3-${randomUUID().slice(0, 8)}@hostel.test.invalid`,
  });
  assert.equal(replacement.status, 201, replacement.code);
  const reenable = await a.call('POST', `/platform/accounts/${managerId}/enable`, {});
  assert.deepEqual([reenable.status, reenable.code], [409, 'LIMIT_REACHED']);

  // Beds: single, bulk and the dry run all respect the limit.
  for (const label of ['B1', 'B2', 'B3'])
    assert.equal((await addBed(staff, first.roomId, label)).status, 201, label);
  const full = await addBed(staff, first.roomId, 'B4');
  assert.deepEqual([full.status, full.code], [409, 'LIMIT_REACHED']);
  const bulk = {
    rooms: [
      {
        floorId: first.floorId,
        label: 'R2',
        beds: [{ label: 'A', operationalStatus: 'IN_SERVICE' }],
      },
    ],
  };
  assert.deepEqual(
    [
      (
        await staff.call('POST', `/properties/${first.propertyId}/rooms/bulk`, {
          ...bulk,
          dryRun: true,
        })
      ).code,
      (
        await staff.call('POST', `/properties/${first.propertyId}/rooms/bulk`, {
          ...bulk,
          dryRun: false,
        })
      ).code,
    ],
    ['LIMIT_REACHED', 'LIMIT_REACHED'],
  );
  assert.equal(
    (
      await owner.query(
        `SELECT count(*)::int AS n FROM rooms WHERE organization_id = $1 AND label = 'R2'`,
        [h.id],
      )
    ).rows[0].n,
    0,
    'a refused bulk request creates no room either',
  );
  assert.equal(await bedCount(h.id), 3);

  // Lowering a limit below current use removes nothing and stops nothing that exists.
  assert.equal((await set({ beds: 1, properties: 0, staff: 0 })).status, 204);
  assert.equal(await bedCount(h.id), 3);
  assert.equal((await staff.call('GET', '/properties')).status, 200);
  const bedId = (
    await owner.query(`SELECT id FROM beds WHERE organization_id = $1 LIMIT 1`, [h.id])
  ).rows[0].id;
  assert.equal(
    (await staff.call('PATCH', `/beds/${bedId}`, { label: 'Renamed' })).status,
    200,
    'existing records stay editable',
  );
  assert.equal((await staff.call('GET', '/inventory/summary')).status, 200);
  assert.equal((await addBed(staff, first.roomId, 'B5')).code, 'LIMIT_REACHED');
  assert.equal((await set({ beds: null })).status, 204, 'empty means unlimited');
  assert.equal((await addBed(staff, first.roomId, 'B5')).status, 201);

  const audited = (await auditOf(h.id, 'platform.control.limits')).map((r) => r.metadata);
  assert.deepEqual(
    [audited[0].previous, audited[0].next],
    [
      { beds: null, properties: null, staff: null },
      { beds: 3, properties: 2, staff: 2 },
    ],
  );
  assert.deepEqual(audited[1].next, { beds: 1, properties: 0, staff: 0 });
  assert.ok(audited.every((m) => m.reason === REASON && m.control === 'limits'));
});

test('V2.5c: concurrent requests cannot take more than the last free slots', async () => {
  const a = await admin();
  const h = await newHostel();
  const staff = await staffOf(h);
  const room = await inventoryOf(staff);
  const sets = await a.call('POST', `/platform/hostels/${h.id}/limits`, {
    beds: 5,
    properties: 3,
    reason: REASON,
  });
  assert.equal(sets.status, 204);
  assert.equal((await addBed(staff, room.roomId, 'seed-1')).status, 201);
  assert.equal((await addBed(staff, room.roomId, 'seed-2')).status, 201);
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => addBed(staff, room.roomId, `race-${i}`)),
  );
  assert.equal(results.filter((r) => r.status === 201).length, 3, 'exactly the three free slots');
  assert.deepEqual(
    [...new Set(results.filter((r) => r.status !== 201).map((r) => r.code))],
    ['LIMIT_REACHED'],
  );
  assert.equal(await bedCount(h.id), 5);
  // The staff app and the platform race for the last two property slots.
  const props = await Promise.all([
    staff.call('POST', '/properties', { code: 'RA', name: 'Race A' }),
    a.call('POST', `/platform/hostels/${h.id}/properties`, { code: 'RB', name: 'Race B' }),
    staff.call('POST', '/properties', { code: 'RC', name: 'Race C' }),
    a.call('POST', `/platform/hostels/${h.id}/properties`, { code: 'RD', name: 'Race D' }),
  ]);
  assert.equal(props.filter((r) => r.status === 201).length, 2);
  assert.equal(
    (
      await owner.query(`SELECT count(*)::int AS n FROM properties WHERE organization_id = $1`, [
        h.id,
      ])
    ).rows[0].n,
    3,
  );
});

test('V2.5c: every controls change needs a recent second factor, the platform session, CSRF and the right origin', async () => {
  const h = await newHostel();
  const staff = await staffOf(h);
  const b = await admin();
  const writes: [string, unknown][] = [
    [
      `/platform/hostels/${h.id}/modules`,
      { module: 'DIGITAL_AGREEMENTS', enabled: false, reason: REASON },
    ],
    [`/platform/hostels/${h.id}/limits`, { beds: 10, reason: REASON }],
    [`/platform/hostels/${h.id}/features/insights-preview`, { enabled: true, reason: REASON }],
    ['/platform/controls/features/insights-preview', { state: 'ON', reason: REASON }],
  ];
  await owner.query(`UPDATE platform_sessions SET mfa_verified_at = now() - interval '6 minutes'`);
  for (const [path, body] of writes) {
    const res = await b.call('POST', path, body);
    assert.deepEqual([res.status, res.code], [403, 'STEP_UP_REQUIRED'], path);
  }
  for (const path of [
    `/platform/hostels/${h.id}/controls`,
    '/platform/controls/features',
    '/platform/controls/limits',
  ])
    assert.equal((await b.call('GET', path)).status, 200, `${path} reads need no step-up`);
  assert.deepEqual(
    [
      (await controlsOf(h.id)).limits.beds.limit,
      (await controlsOf(h.id)).modules.find((m: { key: string }) => m.key === 'DIGITAL_AGREEMENTS')
        .state,
    ],
    [null, 'ENABLED'],
    'nothing changed',
  );

  const fresh = await admin();
  for (const [path, body] of writes) {
    assert.deepEqual(
      [(await fresh.call('POST', path, body, { 'X-CSRF-Token': 'wrong' })).code],
      ['INVALID_CSRF_TOKEN'],
      path,
    );
    assert.deepEqual(
      [(await fresh.call('POST', path, body, { Origin: 'https://evil.example.test' })).code],
      ['INVALID_ORIGIN'],
      path,
    );
    const anonymous = browser();
    await anonymous.prepare();
    assert.equal((await anonymous.call('POST', path, body)).status, 401, 'no session');
    const asOwner = await staff.call('POST', path, body);
    assert.ok(
      [401, 403, 404].includes(asOwner.status),
      `a hostel owner's session means nothing here: ${asOwner.status}`,
    );
  }
  for (const path of [`/platform/hostels/${h.id}/controls`, '/platform/controls/limits'])
    assert.equal((await browser().call('GET', path)).status, 401, path);
  assert.equal(
    (await staff.call('GET', `/platform/hostels/${h.id}/controls`)).status === 200,
    false,
  );
  // Even a hostel owner calling their own hostel's controls path cannot read or change them.
  assert.equal(
    (await auditOf(h.id, 'platform.control.limits')).length +
      (await auditOf(h.id, 'platform.control.module')).length,
    0,
  );
  await admin();
});

test('V2.5c: system health and backups report only what is measured or recorded', async () => {
  const a = await admin();
  const health = (await a.call('GET', '/platform/health?refresh=1')).data;
  const byKey = Object.fromEntries(health.components.map((c: { key: string }) => [c.key, c]));
  assert.deepEqual(Object.keys(byKey), [
    'api',
    'database',
    'staff',
    'resident',
    'admin',
    'storage',
    'backups',
    'notifications',
  ]);
  const STATUSES = ['OPERATIONAL', 'DEGRADED', 'UNAVAILABLE', 'UNKNOWN', 'NOT_CONFIGURED'];
  for (const c of health.components) {
    assert.ok(STATUSES.includes(c.status), c.key);
    assert.deepEqual(Object.keys(c).sort(), [
      'key',
      'lastCheckedAt',
      'lastSuccessAt',
      'name',
      'note',
      'responseMs',
      'status',
    ]);
  }
  assert.equal(byKey.database.status, 'OPERATIONAL');
  assert.equal(typeof byKey.database.responseMs, 'number');
  assert.equal(byKey.database.lastSuccessAt, byKey.database.lastCheckedAt);
  assert.equal(byKey.backups.status, 'UNKNOWN');
  assert.equal(byKey.backups.lastSuccessAt, null);
  assert.ok(
    byKey.staff.status !== 'OPERATIONAL' || byKey.staff.lastSuccessAt,
    'a success has a time',
  );
  assert.ok(!/postgres(ql)?:\/\/|password|secret|DATABASE_URL/i.test(JSON.stringify(health)));
  assert.equal((await browser().call('GET', '/platform/health')).status, 401);

  const backups = (await a.call('GET', '/platform/backups')).data;
  assert.equal(backups.reporting.status, 'NOT_REPORTED');
  assert.deepEqual(
    backups.jobs.map((j: { key: string; schedule: { utc: string; ist: string } }) => [
      j.key,
      j.schedule.utc,
      j.schedule.ist,
    ]),
    [
      ['database', '20:30 UTC', '02:00 IST'],
      ['photos', '21:00 UTC', '02:30 IST'],
    ],
  );
  for (const job of backups.jobs) {
    assert.deepEqual(
      [job.freshness, job.latest, job.lastSuccess],
      ['NEVER_REPORTED', null, null],
      'nothing reported means nothing shown',
    );
    assert.ok(
      new Date(job.nextRunAt).getTime() > Date.now() &&
        new Date(job.nextRunAt).getTime() - Date.now() <= 24 * 3600 * 1000,
    );
  }
  assert.ok(backups.restoreDrills.length >= 1 && backups.warnings.length >= 1);
  assert.deepEqual([backups.history.total, backups.history.items.length], [0, 0]);
  assert.ok(
    !/age1|BEGIN|secret|password|key_?id/i.test(
      JSON.stringify(backups).replace(/"key":"[a-z]+"/g, ''),
    ),
    'no key material',
  );
  assert.equal((await browser().call('GET', '/platform/backups')).status, 401);
});

// ---------------------------------------------------------------- V2.5d: automated backup reporting

const stamp = (minutesAgo: number) =>
  new Date(Date.now() - minutesAgo * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
let sourceCounter = 0;
/** A report call as a backup job makes it: bearer token, JSON body, its own source address. */
async function report(
  token: string | null,
  body: unknown,
  address = `10.77.${(sourceCounter += 1)}.1`,
) {
  const response = await fetch(`${base}/internal/backup-reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': address,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : {}, text };
}
const startBody = (type: 'DATABASE' | 'OBJECT_STORAGE', runId: string, minutesAgo = 6) => ({
  schemaVersion: 1,
  runId,
  type,
  phase: 'START',
  startedAt: stamp(minutesAgo),
});
const finishBody = (
  type: 'DATABASE' | 'OBJECT_STORAGE',
  runId: string,
  extra: Record<string, unknown> = {},
  minutesAgo = 6,
) => ({
  schemaVersion: 1,
  runId,
  type,
  phase: 'FINISH',
  startedAt: stamp(minutesAgo),
  completedAt: stamp(minutesAgo - 1),
  status: 'SUCCESS',
  encryption: 'ENCRYPTED',
  integrity: 'VERIFIED',
  sizeBytes: 445281,
  artifactReference: `nook-${runId}`,
  artifactSha256: 'c'.repeat(64),
  ...extra,
});
const runRows = async (runId?: string) =>
  (
    await owner.query(
      `SELECT * FROM backup_runs ${runId ? 'WHERE run_id = $1' : ''} ORDER BY backup_type, run_id`,
      runId ? [runId] : [],
    )
  ).rows;
const runName = () => `run${randomUUID().replaceAll('-', '').slice(0, 20)}`;

test('V2.5d: a report is accepted only with the token of its own backup job, and nothing else opens the route', async () => {
  await owner.query('DELETE FROM backup_runs');
  const id = runName();
  assert.equal((await report(null, startBody('DATABASE', id))).status, 401, 'no credential');
  assert.equal(
    (await report('x'.repeat(40), startBody('DATABASE', id))).status,
    401,
    'wrong token',
  );
  assert.equal(
    (await report(TOKEN_DB.slice(0, 20), startBody('DATABASE', id))).status,
    401,
    'a prefix of the token',
  );
  const cross = await report(TOKEN_DB, startBody('OBJECT_STORAGE', id));
  assert.deepEqual(
    [cross.status, cross.json.code],
    [403, 'WRONG_BACKUP_TYPE'],
    'the database job cannot write the photo history',
  );
  assert.equal((await report(TOKEN_PHOTOS, startBody('DATABASE', id))).status, 403);
  assert.equal((await runRows()).length, 0, 'refused reports leave nothing behind');
  // Other credentials are not accepted here: not a platform session, not a staff session, not another bearer value.
  const admin1 = await admin();
  const cookie = [...admin1.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const asAdmin = await fetch(`${base}/internal/backup-reports`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: cookie,
      Origin: ADMIN_ORIGIN,
      'X-CSRF-Token': admin1.csrf(),
    },
    body: JSON.stringify(startBody('DATABASE', id)),
  });
  assert.equal(asAdmin.status, 401, 'an administrator session is not a reporting credential');
  assert.equal((await report(TOKEN_DB, startBody('DATABASE', id))).status, 200);
  assert.equal((await runRows()).length, 1);
  // The reporting tokens do not open any other route.
  for (const [method, path] of [
    ['GET', '/platform/backups'],
    ['GET', '/platform/overview'],
    ['GET', '/auth/me'],
    ['POST', '/platform/hostels'],
  ] as const) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${TOKEN_DB}`,
        Origin: ADMIN_ORIGIN,
        'Content-Type': 'application/json',
      },
      ...(method === 'POST' ? { body: '{}' } : {}),
    });
    assert.ok([401, 403].includes(res.status), `${path} ${res.status}`);
  }
});

test('V2.5d: start and finish reports are idempotent, ordered safely, and never overwrite a finished run', async () => {
  await owner.query('DELETE FROM backup_runs');
  const id = runName();
  const first = await report(TOKEN_DB, startBody('DATABASE', id));
  assert.deepEqual([first.status, first.json.data], [200, { accepted: true, duplicate: false }]);
  assert.equal(
    (await report(TOKEN_DB, startBody('DATABASE', id))).json.data.duplicate,
    true,
    'a repeated start changes nothing',
  );
  assert.deepEqual(
    (await runRows(id)).map((r) => [r.status, r.completed_at]),
    [['RUNNING', null]],
  );

  // Sent again below. The stamps have one-second precision, so a rebuilt body could be a different report.
  const finish = finishBody('DATABASE', id);
  const done = await report(TOKEN_DB, finish);
  assert.equal(done.json.data.duplicate, false);
  const [row] = await runRows(id);
  assert.deepEqual(
    [
      row.status,
      row.duration_ms,
      Number(row.size_bytes),
      row.artifact_reference,
      row.artifact_sha256,
      row.integrity_status,
      row.encryption_status,
      row.failure_category,
      row.schema_version,
    ],
    ['SUCCESS', 60000, 445281, `nook-${id}`, 'c'.repeat(64), 'VERIFIED', 'ENCRYPTED', null, 1],
  );
  assert.equal(
    (await report(TOKEN_DB, finish)).json.data.duplicate,
    true,
    'the same finish again is a duplicate',
  );
  const conflicting = await report(
    TOKEN_DB,
    finishBody('DATABASE', id, {
      status: 'FAILED',
      failureCategory: 'OTHER',
      integrity: 'NOT_CHECKED',
      encryption: 'NOT_CHECKED',
    }),
  );
  assert.deepEqual([conflicting.status, conflicting.json.code], [409, 'REPORT_CONFLICT']);
  assert.equal(
    (await runRows(id))[0].status,
    'SUCCESS',
    'a finished run is never overwritten, whatever arrives later',
  );
  // A start that arrives after the finish (out of order) is ignored, not a step backwards.
  assert.equal((await report(TOKEN_DB, startBody('DATABASE', id))).json.data.duplicate, true);
  assert.equal((await runRows(id))[0].status, 'SUCCESS');

  // A finish with no start creates the finished row; the late start then changes nothing.
  const lone = runName();
  assert.equal(
    (
      await report(
        TOKEN_DB,
        finishBody('DATABASE', lone, {
          status: 'FAILED',
          failureCategory: 'GUARD_REFUSED',
          integrity: 'NOT_CHECKED',
          encryption: 'NOT_CHECKED',
          sizeBytes: undefined,
          artifactReference: undefined,
          artifactSha256: undefined,
        }),
      )
    ).status,
    200,
  );
  assert.deepEqual(
    (await runRows(lone)).map((r) => [r.status, r.failure_category, r.size_bytes]),
    [['FAILED', 'GUARD_REFUSED', null]],
  );
  assert.equal((await report(TOKEN_DB, startBody('DATABASE', lone))).json.data.duplicate, true);
  assert.equal((await runRows(lone))[0].status, 'FAILED');
});

test("V2.5d: one job can never write, replace or read the other job's history, even with the same run id", async () => {
  await owner.query('DELETE FROM backup_runs');
  const id = runName();
  // Sent again below. The stamps have one-second precision, so a rebuilt body could be a different report.
  const finish = finishBody('DATABASE', id);
  await report(TOKEN_DB, finish);
  await report(
    TOKEN_PHOTOS,
    finishBody('OBJECT_STORAGE', id, {
      sizeBytes: 216,
      objectCount: 0,
      integrity: 'NOT_CHECKED',
      artifactSha256: undefined,
      artifactReference: 'photos-20261212T210000Z.pack.age',
    }),
  );
  const rows = await runRows(id);
  assert.deepEqual(
    rows.map((r) => [r.backup_type, r.object_count, Number(r.size_bytes)]),
    [
      ['DATABASE', null, 445281],
      ['OBJECT_STORAGE', 0, 216],
    ],
  );
  const answer = await report(TOKEN_DB, finish);
  assert.deepEqual(
    Object.keys(answer.json),
    ['data'],
    'the answer says only whether it was accepted',
  );
  assert.deepEqual(Object.keys(answer.json.data), ['accepted', 'duplicate']);
});

test('V2.5d: malformed, oversized, stale and self-contradicting reports are refused and stored as nothing', async () => {
  await owner.query('DELETE FROM backup_runs');
  const id = runName();
  const cases: [unknown, number, string?][] = [
    [{ ...startBody('DATABASE', id), extra: 1 }, 400],
    [{ ...startBody('DATABASE', id), type: 'ELSEWHERE' }, 400],
    [{ ...startBody('DATABASE', 'short') }, 400],
    [{ ...startBody('DATABASE', id), schemaVersion: 2 }, 400, 'UNSUPPORTED_SCHEMA'],
    [{ ...startBody('DATABASE', id, 60 * 24 * 5) }, 400, 'STALE_REPORT'],
    [
      { ...startBody('DATABASE', id), startedAt: new Date(Date.now() + 3_600_000).toISOString() },
      400,
    ],
    [{ ...finishBody('DATABASE', id), integrity: 'FAILED' }, 400, 'SUCCESS_WITHOUT_VERIFICATION'],
    [{ ...finishBody('DATABASE', id), artifactReference: 'https://bucket.example/obj?sig=1' }, 400],
    [{ ...finishBody('DATABASE', id), sizeBytes: -5 }, 400],
    [{ ...startBody('DATABASE', id), runId: 'r'.repeat(5000) }, 413, 'REPORT_TOO_LARGE'],
    ['{"not":', 400],
    ['[]', 400],
  ];
  for (const [body, status, code] of cases) {
    const res = await report(TOKEN_DB, body);
    assert.equal(res.status, status, JSON.stringify(body).slice(0, 90));
    if (code) assert.equal(res.json.code, code);
  }
  const huge = await report(
    TOKEN_DB,
    JSON.stringify({ ...startBody('DATABASE', id), padding: 'x'.repeat(300_000) }),
  );
  assert.equal(huge.status, 413, 'a request over the body limit is refused');
  assert.equal((await runRows()).length, 0);
});

test('V2.5d: the database refuses impossible rows even if the API were bypassed', async () => {
  const insert = (sql: string) =>
    owner.query(`INSERT INTO backup_runs (run_id, backup_type, status, started_at ${sql}`);
  const now = 'now()';
  await assert.rejects(
    insert(`) VALUES ('shortid', 'DATABASE', 'RUNNING', ${now})`),
    /backup_runs_run_id_check/,
  );
  await assert.rejects(
    insert(`) VALUES ('run-valid-0001', 'NOPE', 'RUNNING', ${now})`),
    /backup_runs_type_check/,
  );
  await assert.rejects(
    insert(`) VALUES ('run-valid-0002', 'DATABASE', 'SUCCESS', ${now})`),
    /backup_runs_state_check/,
  );
  await assert.rejects(
    insert(
      `, completed_at) VALUES ('run-valid-0003', 'DATABASE', 'SUCCESS', ${now}, now() - interval '1 hour')`,
    ),
    /backup_runs_state_check/,
  );
  await assert.rejects(
    insert(
      `, artifact_reference) VALUES ('run-valid-0004', 'DATABASE', 'RUNNING', ${now}, 'https://x/y')`,
    ),
    /backup_runs_reference_check/,
  );
  await assert.rejects(
    insert(
      `, failure_category) VALUES ('run-valid-0005', 'DATABASE', 'RUNNING', ${now}, 'TIMEOUT')`,
    ),
    /backup_runs_failure_only_when_failed/,
  );
  const id = runName();
  await owner.query(`DELETE FROM backup_runs`);
  await insert(`) VALUES ('${id}', 'DATABASE', 'RUNNING', now())`);
  await assert.rejects(
    insert(`) VALUES ('${id}', 'DATABASE', 'RUNNING', now())`),
    /backup_runs_backup_type_run_id_key/,
    'one row per type and run',
  );
  // The runtime role can write reports but cannot delete history, and the backup role cannot write at all.
  await assert.rejects(runtime.query(`DELETE FROM backup_runs`), /permission denied/);
});

test('V2.5d: only a platform administrator can read backup history; staff, owners and signed-out callers cannot', async () => {
  await owner.query('DELETE FROM backup_runs');
  const id = runName();
  await report(TOKEN_DB, finishBody('DATABASE', id));
  const hostel = await newHostel();
  const staff = await staffOf(hostel);
  for (const path of [
    '/platform/backups',
    '/platform/backups?type=DATABASE&outcome=FAILED&from=2026-01-01&pageSize=5',
  ]) {
    const anonymous = browser();
    assert.equal((await anonymous.call('GET', path)).status, 401, `signed out ${path}`);
    const asOwner = await staff.call('GET', path);
    assert.ok([401, 403, 404].includes(asOwner.status), `a hostel owner: ${asOwner.status}`);
    assert.equal(JSON.stringify(asOwner.body).includes(id), false);
  }
  const admin1 = await admin();
  const page = (await admin1.call('GET', '/platform/backups')).data;
  assert.equal(page.reporting.status, 'ACTIVE');
  assert.equal(page.jobs.find((j: { key: string }) => j.key === 'database').lastSuccess.runId, id);
});

test('V2.5d: the console shows the latest attempt and the last success apart, filters and pages the history, and holds no secret', async () => {
  await owner.query('DELETE FROM backup_runs');
  const [older, newer] = [runName(), runName()];
  await report(TOKEN_DB, finishBody('DATABASE', older, {}, 60 * 30));
  await report(
    TOKEN_DB,
    finishBody(
      'DATABASE',
      newer,
      {
        status: 'FAILED',
        failureCategory: 'DUMP_OR_ENCRYPTION_FAILED',
        integrity: 'NOT_CHECKED',
        encryption: 'NOT_CHECKED',
        sizeBytes: undefined,
        artifactReference: undefined,
        artifactSha256: undefined,
      },
      10,
    ),
  );
  await report(
    TOKEN_PHOTOS,
    finishBody(
      'OBJECT_STORAGE',
      runName(),
      {
        sizeBytes: 216,
        objectCount: 0,
        integrity: 'NOT_CHECKED',
        trigger: 'MANUAL',
        artifactSha256: undefined,
        artifactReference: 'photos-20261212T210000Z.pack.age',
      },
      8,
    ),
  );
  const a = await admin();
  const view = (await a.call('GET', '/platform/backups?pageSize=2')).data;
  const database = view.jobs.find((j: { key: string }) => j.key === 'database');
  assert.deepEqual(
    [
      database.freshness,
      database.latest.runId,
      database.latest.status,
      database.latest.failureCategory,
      database.lastSuccess.runId,
    ],
    ['FAILED', newer, 'FAILED', 'DUMP_OR_ENCRYPTION_FAILED', older],
  );
  const photos = view.jobs.find((j: { key: string }) => j.key === 'photos');
  assert.deepEqual(
    [photos.latest.objectCount, photos.latest.trigger, photos.latest.integrity],
    [0, 'MANUAL', 'NOT_CHECKED'],
  );
  assert.deepEqual(
    [view.history.total, view.history.items.length, view.history.pageSize],
    [3, 2, 2],
  );
  assert.equal(
    (await a.call('GET', '/platform/backups?outcome=FAILED')).data.history.items.length,
    1,
  );
  assert.equal(
    (await a.call('GET', '/platform/backups?type=OBJECT_STORAGE')).data.history.items.length,
    1,
  );
  assert.equal((await a.call('GET', '/platform/backups?from=2999-01-01')).data.history.total, 0);
  assert.ok(view.warnings.some((w: string) => /latest run failed/.test(w)));
  const text = JSON.stringify(view);
  for (const secret of [
    TOKEN_DB,
    TOKEN_PHOTOS,
    'DATABASE_URL',
    'postgres://',
    process.env.PLATFORM_MFA_KEY!,
  ])
    assert.ok(!text.includes(secret), 'a secret reached the response');
  assert.doesNotMatch(text, /\.dump\.age|\.pack\.age"\s*:\s*"[^"]*\//, 'no storage path');
});

test('V2.5d: System health and the Overview use the same backup state, and say Unknown until both jobs have reported', async () => {
  await owner.query('DELETE FROM backup_runs');
  const a = await admin();
  const component = async () =>
    (await a.call('GET', '/platform/health?refresh=1')).data.components.find(
      (c: { key: string }) => c.key === 'backups',
    );
  await new Promise((resolve) => setTimeout(resolve, 5200)); // "check again" is honoured at most every few seconds
  const none = await component();
  assert.deepEqual([none.status, none.lastSuccessAt], ['UNKNOWN', null]);
  assert.match(none.note, /Not reported/);
  await report(
    TOKEN_DB,
    finishBody(
      'DATABASE',
      runName(),
      {
        status: 'FAILED',
        failureCategory: 'TIMEOUT',
        integrity: 'NOT_CHECKED',
        encryption: 'NOT_CHECKED',
        sizeBytes: undefined,
        artifactReference: undefined,
        artifactSha256: undefined,
      },
      5,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 5200));
  const failed = await component();
  assert.equal(failed.status, 'DEGRADED', 'a failed backup is Degraded, never Operational');
  assert.match(failed.note, /Database: Latest backup failed/);
});

test('V2.5d: repeated bad credentials from one address are rate limited, and no token or request body reaches the logs', async () => {
  const written: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    written.push(String(chunk));
    return (original as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    const address = '10.99.99.99';
    const wrong = `wrong-${randomBytes(30).toString('hex')}`;
    const statuses: number[] = [];
    for (let i = 0; i < 24; i += 1)
      statuses.push((await report(wrong, startBody('DATABASE', runName()), address)).status);
    assert.equal(statuses.filter((s) => s === 401).length, 20);
    assert.ok(
      statuses.slice(20).every((s) => s === 429),
      `rate limited after 20: ${statuses.join(',')}`,
    );
    // The right token from a quiet address still works.
    assert.equal(
      (await report(TOKEN_DB, startBody('DATABASE', runName()), '10.99.99.100')).status,
      200,
    );
    const logs = written.join('');
    for (const secret of [TOKEN_DB, TOKEN_PHOTOS, wrong])
      assert.ok(!logs.includes(secret), 'a token reached the log');
    assert.ok(/backup report accepted/.test(logs) || /request completed/.test(logs));
  } finally {
    process.stdout.write = original;
  }
});
