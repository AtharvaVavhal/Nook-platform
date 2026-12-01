#!/usr/bin/env node
// Post-deploy verification of a running Nook API. Read-only apart from one optional sign-in/sign-out pair.
//
//   node scripts/ops/verify-api.mjs --base https://api.trynook.in --web-origin https://app.trynook.in
//   VERIFY_EMAIL=... VERIFY_PASSWORD=... node scripts/ops/verify-api.mjs --base ... --web-origin ...   (adds authenticated checks)
//
// Credentials are read from the environment only, never from arguments, and are never printed.
// It creates no organization, property, booking, invoice or payment. Exit code 0 only if every check passes.
// Functional depth (tenant isolation, booking and bed allocation, finance) is covered by the integration suite
// (apps/api/test/integration) against a disposable database; this script proves the DEPLOYED service is wired correctly.
import { parseArgs } from 'node:util';
import tls from 'node:tls';
import process from 'node:process';
import console from 'node:console';
import { URL } from 'node:url';

const { values } = parseArgs({
  options: { base: { type: 'string' }, 'web-origin': { type: 'string' } },
});
if (!values.base || !values['web-origin']) {
  console.error(
    'usage: verify-api.mjs --base <https://api-host> --web-origin <https://web-origin>',
  );
  process.exit(64);
}
const BASE = values.base.replace(/\/$/, '');
const WEB = values['web-origin'].replace(/\/$/, '');
const API = `${BASE}/api/v1`;
const isHttps = BASE.startsWith('https://');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const call = (path, init = {}) =>
  globalThis.fetch(`${API}${path}`, { redirect: 'manual', ...init });
const json = async (res) => res.json().catch(() => null);
const noInternals = (text) =>
  !/\bat\s.+\(.+:\d+:\d+\)|node_modules|postgres(ql)?:\/\/|PrismaClient|password/i.test(text);

// 1. Health and dependency health
{
  const res = await call('/health');
  const body = await json(res);
  check(
    'GET /health is 200 ok',
    res.status === 200 && body?.status === 'ok',
    `status ${res.status}`,
  );
  check('response carries X-Request-Id', Boolean(res.headers.get('x-request-id')));
  const db = await call('/health/database');
  const dbBody = await json(db);
  check(
    'GET /health/database is 200 (API reaches PostgreSQL)',
    db.status === 200 && dbBody?.status === 'ok',
    `status ${db.status}`,
  );
}

// 2. Transport and security headers
{
  const res = await call('/health');
  const h = (n) => res.headers.get(n);
  check('x-content-type-options: nosniff', h('x-content-type-options') === 'nosniff');
  check('no x-powered-by header', h('x-powered-by') === null);
  if (isHttps)
    check(
      'strict-transport-security present',
      /max-age=\d+/.test(h('strict-transport-security') ?? ''),
    );
  check(
    'health response is not an HTML error page',
    (h('content-type') ?? '').includes('application/json'),
  );
}
if (isHttps) {
  const { hostname, port } = new URL(BASE);
  const info = await new Promise((resolve) => {
    const socket = tls.connect(
      { host: hostname, port: Number(port || 443), servername: hostname, rejectUnauthorized: true },
      () => {
        const cert = socket.getPeerCertificate();
        resolve({
          ok: socket.authorized,
          protocol: socket.getProtocol(),
          validTo: cert.valid_to,
          daysLeft: (Date.parse(cert.valid_to) - Date.now()) / 864e5,
        });
        socket.end();
      },
    );
    socket.on('error', (e) => resolve({ ok: false, error: e.code }));
  });
  check(
    'TLS certificate trusted and hostname matches',
    info.ok === true,
    info.error ?? info.protocol,
  );
  check(
    'TLS certificate has more than 14 days left',
    (info.daysLeft ?? 0) > 14,
    info.validTo ?? '',
  );
  check('TLS 1.2 or newer', ['TLSv1.2', 'TLSv1.3'].includes(info.protocol ?? ''));
  const plain = await globalThis.fetch(`http://${hostname}/api/v1/health`, { redirect: 'manual' }).catch(
    () => null,
  );
  check(
    'plain HTTP is redirected or refused (not served)',
    plain === null || (plain.status >= 300 && plain.status < 400),
  );
}

// 3. Error handling: no internals, correct codes
{
  const missing = await call('/no-such-route');
  const text = await missing.text();
  check(
    'unknown route is 404 without internals',
    missing.status === 404 && noInternals(text),
    `status ${missing.status}`,
  );
  const bad = await call('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: WEB },
    body: '{"email": ',
  });
  const badText = await bad.text();
  check(
    'malformed JSON is a 4xx without internals',
    bad.status >= 400 && bad.status < 500 && noInternals(badText),
    `status ${bad.status}`,
  );
  const uuid = await call('/properties/not-a-uuid');
  check('protected route with a bad id never 5xx', uuid.status < 500, `status ${uuid.status}`);
}

// 4. Authentication and authorization boundaries (unauthenticated)
for (const path of [
  '/auth/me',
  '/properties',
  '/finance/invoices',
  '/finance/outstanding',
  '/corrections',
  '/transfers/history',
]) {
  const res = await call(path);
  check(`unauthenticated GET ${path} is 401`, res.status === 401, `status ${res.status}`);
}
{
  const res = await call('/properties', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: WEB },
    body: '{}',
  });
  check(
    'unauthenticated POST /properties is 401 or 403',
    [401, 403].includes(res.status),
    `status ${res.status}`,
  );
  const wrong = await call('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: WEB },
    body: JSON.stringify({ email: 'nobody@example.invalid', password: 'not-a-real-password' }),
  });
  const wrongText = await wrong.text();
  check(
    'login with unknown user is 401 and says nothing specific',
    wrong.status === 401 && !/not found|no such user|exists/i.test(wrongText),
    `status ${wrong.status}`,
  );
  check(
    'failed login sets no session cookie',
    !(wrong.headers.get('set-cookie') ?? '').includes('nook_session='),
  );
  const foreign = await call('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ email: 'nobody@example.invalid', password: 'x' }),
  });
  check(
    'login from a foreign Origin is refused (403)',
    foreign.status === 403,
    `status ${foreign.status}`,
  );
}

// 5. CORS: exactly one origin
{
  const ok = await call('/health', { headers: { origin: WEB } });
  check(
    'CORS allows the web origin with credentials',
    ok.headers.get('access-control-allow-origin') === WEB &&
      ok.headers.get('access-control-allow-credentials') === 'true',
  );
  const evil = await call('/health', { headers: { origin: 'https://evil.example' } });
  check(
    'CORS gives a foreign origin nothing',
    evil.headers.get('access-control-allow-origin') === null,
  );
  const pre = await call('/auth/login', {
    method: 'OPTIONS',
    headers: {
      origin: WEB,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,x-csrf-token',
    },
  });
  check(
    'CORS preflight from the web origin succeeds',
    pre.status < 300 && pre.headers.get('access-control-allow-origin') === WEB,
    `status ${pre.status}`,
  );
}

// 6. Optional authenticated checks (no writes)
const email = process.env.VERIFY_EMAIL;
const password = process.env.VERIFY_PASSWORD;
if (email && password) {
  const login = await call('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: WEB },
    body: JSON.stringify({ email, password }),
  });
  const setCookies = login.headers.getSetCookie();
  const session = setCookies.find((c) => c.startsWith('nook_session='));
  const csrfCookie = setCookies.find((c) => c.startsWith('nook_csrf='));
  check('login succeeds', login.status === 200, `status ${login.status}`);
  if (login.status === 200 && session && csrfCookie) {
    const flags = session.toLowerCase();
    check(
      'session cookie is HttpOnly, SameSite=Strict, no Domain',
      flags.includes('httponly') && flags.includes('samesite=strict') && !flags.includes('domain='),
    );
    if (isHttps) check('session cookie is Secure', flags.includes('secure'));
    check('login response is not cacheable', login.headers.get('cache-control') === 'no-store');
    const cookie = [session, csrfCookie].map((c) => c.split(';')[0]).join('; ');
    const me = await call('/auth/me', { headers: { cookie } });
    const meBody = await json(me);
    check(
      'GET /auth/me with the session is 200',
      me.status === 200 && Boolean(meBody?.data?.user?.id),
    );
    const mustChange = meBody?.data?.user?.passwordChangeRequired === true;
    const props = await call('/properties', { headers: { cookie } });
    check(
      mustChange
        ? 'forced-password-change gate blocks other routes (403)'
        : 'GET /properties with the session is 200',
      mustChange ? props.status === 403 : props.status === 200,
      `status ${props.status}`,
    );
    const noCsrf = await call('/auth/logout', { method: 'POST', headers: { cookie, origin: WEB } });
    check(
      'logout without a CSRF token is refused (403)',
      noCsrf.status === 403,
      `status ${noCsrf.status}`,
    );
    const token = (await json(await call('/auth/csrf', { headers: { cookie } })))?.data?.csrfToken;
    const out = await call('/auth/logout', {
      method: 'POST',
      headers: { cookie, origin: WEB, 'x-csrf-token': token ?? '' },
    });
    check('logout with a CSRF token is 200', out.status === 200, `status ${out.status}`);
    const after = await call('/auth/me', { headers: { cookie } });
    check('the session is dead after logout (401)', after.status === 401, `status ${after.status}`);
  }
} else {
  console.log('SKIP  authenticated checks (set VERIFY_EMAIL and VERIFY_PASSWORD to run them)');
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
