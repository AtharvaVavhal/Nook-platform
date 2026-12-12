import assert from 'node:assert/strict';
import test from 'node:test';
import {
  newRunId,
  photoFailureCategory,
  reportTarget,
  sendReport,
} from '../src/backup-reporting/backup-report.client.js';

const TOKEN = 'report-token-0123456789-abcdefghijklmnopqrstuv';
const target = { url: 'https://api.example.test/api/v1/internal/backup-reports', token: TOKEN };
const reply = (status: number) => (async () => new Response(null, { status })) as typeof fetch;

test('the address must be https, or plain http only on the private network or loopback; no credentials, query or short token', () => {
  const ok = (url: string, token = TOKEN) =>
    reportTarget({ BACKUP_REPORT_URL: url, BACKUP_REPORT_TOKEN: token });
  assert.ok(ok('https://api.trynook.in/api/v1/internal/backup-reports'));
  assert.ok(ok('http://nook-api.railway.internal:8080/api/v1/internal/backup-reports'));
  assert.ok(ok('http://127.0.0.1:3000/x'));
  for (const bad of [
    'http://api.trynook.in/x',
    'http://example.com/x',
    'https://user:pw@api.example.test/x',
    'https://api.example.test/x?t=1',
    'ftp://x',
    'not a url',
    '',
  ])
    assert.equal(ok(bad), null, bad);
  assert.equal(ok('https://api.example.test/x', 'short'), null);
  assert.equal(reportTarget({}), null);
});

test('run ids are unique and fit the API contract', () => {
  const ids = new Set(Array.from({ length: 50 }, newRunId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{8,64}$/);
});

test('delivery: accepted, refused for good, retried on a server error, bounded on a timeout, and never thrown', async () => {
  assert.equal(await sendReport(null, {}), 'not-configured');
  assert.equal(await sendReport(target, { a: 1 }, { fetcher: reply(200) }), 'delivered');
  let calls = 0;
  const refuse = (async () => {
    calls += 1;
    return new Response(null, { status: 401 });
  }) as typeof fetch;
  assert.equal(await sendReport(target, {}, { fetcher: refuse, retryMs: 0 }), 'rejected');
  assert.equal(calls, 1, 'a refusal is not retried');
  let tries = 0;
  const flaky = (async () => {
    tries += 1;
    return new Response(null, { status: tries === 1 ? 503 : 200 });
  }) as typeof fetch;
  assert.equal(await sendReport(target, {}, { fetcher: flaky, retryMs: 0 }), 'delivered');
  assert.equal(tries, 2);
  let always = 0;
  const down = (async () => {
    always += 1;
    return new Response(null, { status: 500 });
  }) as typeof fetch;
  assert.equal(
    await sendReport(target, {}, { fetcher: down, retryMs: 0, attempts: 3 }),
    'server-error',
  );
  assert.equal(always, 3, 'a small, bounded number of attempts');
  const broken = (async () => {
    throw new TypeError('fetch failed: connect ECONNREFUSED 10.1.2.3:443');
  }) as typeof fetch;
  assert.equal(await sendReport(target, {}, { fetcher: broken, retryMs: 0 }), 'network');
});

test('a server that never answers is cut off by the timeout', async () => {
  const hang = ((_url: string, init?: RequestInit) =>
    new Promise((_resolve, reject) =>
      init?.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('x'), { name: 'TimeoutError' })),
      ),
    )) as unknown as typeof fetch;
  const started = Date.now();
  assert.equal(
    await sendReport(target, {}, { fetcher: hang, timeoutMs: 50, attempts: 2, retryMs: 0 }),
    'timeout',
  );
  assert.ok(Date.now() - started < 2000);
});

test('the token travels only in the Authorization header, and redirects are not followed', async () => {
  let seen: RequestInit | undefined;
  const spy = (async (_u: string, init?: RequestInit) => {
    seen = init;
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
  await sendReport(target, { runId: 'x' }, { fetcher: spy });
  assert.equal((seen!.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
  assert.ok(!String(seen!.body).includes(TOKEN));
  assert.equal(seen!.redirect, 'manual');
});

test('a photo backup error gets the right category: "storage" is not an encryption failure', () => {
  for (const [message, category] of [
    ['age failed (1): bad recipient', 'DUMP_OR_ENCRYPTION_FAILED'],
    ['age is not installed or could not be started', 'DUMP_OR_ENCRYPTION_FAILED'],
    ['AGE_RECIPIENTS must hold one or more public age recipients (age1...)', 'CONFIGURATION'],
    ['PHOTO_STORAGE_UNAVAILABLE: the storage bucket did not answer', 'STORAGE_UNAVAILABLE'],
    ['The stored snapshot does not match what was written', 'STORAGE_UNAVAILABLE'],
  ] as const)
    assert.equal(photoFailureCategory(message), category, message);
});
