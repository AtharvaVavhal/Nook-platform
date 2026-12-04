import assert from 'node:assert/strict';
import test from 'node:test';
import { api, ApiError, post } from './api';

interface Call {
  url: string;
  init: RequestInit;
}

/** Replaces fetch with a script of replies and records what was sent. */
function replies(...queue: [number, unknown][]): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const [status, body] = queue.shift()!;
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}
const header = (call: Call, name: string) =>
  (call.init.headers as Record<string, string> | undefined)?.[name];

// These run in order: the CSRF token is module state, kept in memory as in the browser.
test('reads send cookies and no CSRF token, and call only platform routes', async () => {
  const calls = replies([200, { data: { ok: 1 } }]);
  assert.deepEqual(await api('/auth/me'), { ok: 1 });
  assert.equal(calls[0]!.url, '/api/v1/platform/auth/me');
  assert.equal(calls[0]!.init.method, 'GET');
  assert.equal(calls[0]!.init.credentials, 'include');
  assert.equal(header(calls[0]!, 'X-CSRF-Token'), undefined);
});

test('a write fetches the token once, then reuses it', async () => {
  const calls = replies([200, { data: { csrfToken: 't1' } }], [204, null], [204, null]);
  await post('/auth/logout');
  await post('/auth/logout');
  assert.deepEqual(
    calls.map((c) => c.url.replace('/api/v1/platform', '')),
    ['/auth/csrf', '/auth/logout', '/auth/logout'],
  );
  assert.equal(header(calls[2]!, 'X-CSRF-Token'), 't1');
});

test('a rejected token is thrown away and a new one fetched next time', async () => {
  let calls = replies([403, { code: 'INVALID_CSRF_TOKEN' }]);
  await assert.rejects(post('/auth/logout'), { code: 'INVALID_CSRF_TOKEN', status: 403 });
  calls = replies([200, { data: { csrfToken: 't2' } }], [204, null]);
  await post('/auth/logout');
  assert.equal(header(calls[1]!, 'X-CSRF-Token'), 't2');
});

test('errors become plain sentences and never echo server internals', async () => {
  replies([401, { code: 'INVALID_CREDENTIALS', message: 'internal detail' }]);
  await assert.rejects(api('/x'), (error: ApiError) => {
    assert.match(error.message, /Wrong e-mail or password/);
    return true;
  });
  replies([500, { message: 'stack trace here' }]);
  await assert.rejects(api('/x'), { message: 'Request failed (500).' });
  globalThis.fetch = (async () => {
    throw new TypeError('offline');
  }) as typeof fetch;
  await assert.rejects(api('/x'), { code: 'NETWORK', status: 0 });
});
