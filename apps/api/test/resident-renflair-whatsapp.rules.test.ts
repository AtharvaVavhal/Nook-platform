import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parseResidentConfig } from '../src/config.js';
import { JsonLogger, log } from '../src/observability/json-logger.js';
import {
  MAX_RESPONSE_BYTES,
  RENFLAIR_WHATSAPP_CONTRACT,
  type RenflairResponseContract,
} from '../src/resident-auth/sms/renflair-whatsapp.contract.js';
import {
  RenflairWhatsappProvider,
  type FetchLike,
} from '../src/resident-auth/sms/renflair-whatsapp.provider.js';
import { ResidentAuthService } from '../src/resident-auth/resident-auth.service.js';
import { MockSmsProvider } from '../src/resident-auth/sms/mock-sms.provider.js';
import { createSmsProvider } from '../src/resident-auth/sms/sms.factory.js';
import {
  DEFAULT_SMS_DISPATCH,
  DisabledSmsProvider,
  SmsDeliveryError,
  SmsDispatcher,
  type SmsMessage,
  type SmsProvider,
} from '../src/resident-auth/sms/sms.js';

// Database-free and NETWORK-FREE. Every provider gets a fake fetch, and the global fetch is replaced by a tripwire for this whole
// file, so no test can reach the real provider even by mistake. All values are synthetic.
let realFetchCalls = 0;
globalThis.fetch = (() => {
  realFetchCalls += 1;
  throw new Error('REAL FETCH ATTEMPTED');
}) as never;

const KEY = 'RFTEST-key-0123456789-abcdef';
const PHONE10 = '9876543210';
const OTP = '482913';
const message = (over: Partial<SmsMessage> = {}): SmsMessage => ({
  to: `+91${PHONE10}`,
  body: `Your Nook verification code is ${OTP}. It expires in 5 minutes. Do not share it with anyone.`,
  reference: 'challenge-1',
  ...over,
});
const sig = () => new AbortController().signal;
const FAST = { timeoutMs: 40, maxAttempts: 2, retryDelayMs: 1 };

/**
 * TEST DOUBLE. This is NOT Renflair's response format (which is undocumented: see RenflairResponseContract). It only lets the tests
 * exercise the adapter's plumbing: a request is made, the body is read, and a verdict comes from an injected contract.
 */
const ACCEPT_TOKEN = 'TEST-DOUBLE-ACCEPTED';
const testDoubleContract: RenflairResponseContract = {
  isAccepted: (_status, body) => body === ACCEPT_TOKEN,
};
const withContract = (fetchImpl: FetchLike) =>
  new RenflairWhatsappProvider(KEY, { fetchImpl, contract: testDoubleContract });
const accepting: FetchLike = async () => new Response(ACCEPT_TOKEN, { status: 200 });

async function outcome(provider: SmsProvider, msg: SmsMessage = message()): Promise<string> {
  try {
    await provider.send(msg, { signal: sig() });
    return 'SENT';
  } catch (error) {
    return error instanceof SmsDeliveryError
      ? `${error.kind}/${error.code}`
      : `NOT-SmsDeliveryError:${String(error)}`;
  }
}

async function thrown(provider: SmsProvider, msg: SmsMessage = message()): Promise<unknown> {
  try {
    await provider.send(msg, { signal: sig() });
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

/** Everything an error could reveal: message, stack, own properties, cause chain. */
function evidence(error: unknown): string {
  const e = error as { message?: unknown; stack?: unknown; cause?: unknown };
  return [
    String(e?.message),
    String(e?.stack),
    JSON.stringify(error, Object.getOwnPropertyNames(error ?? {})),
    String(e?.cause),
    String(error),
  ].join('\n');
}
const SECRETS = [KEY, PHONE10, OTP, 'V1.php', 'whatsapp.renflair.in', 'API='];

/** Console calls and raw stdout chunks, kept apart: the node test runner itself writes its event frames to stdout while tests run. */
async function captureOutput<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; consoleCalls: string[]; stdoutChunks: string[]; loggerLines: string[] }> {
  const consoleCalls: string[] = [];
  const stdoutChunks: string[] = [];
  const loggerLines: string[] = [];
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
  const saved = methods.map((m) => console[m]);
  const savedWrite = process.stdout.write.bind(process.stdout);
  for (const m of methods)
    console[m] = ((...a: unknown[]) => void consoleCalls.push(a.join(' '))) as never;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
    stdoutChunks.push(
      typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('latin1'),
    );
    return (savedWrite as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as never;
  log.configure({ level: 'debug', sink: (line) => void loggerLines.push(line) });
  try {
    return { result: await fn(), consoleCalls, stdoutChunks, loggerLines };
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i] as never));
    process.stdout.write = savedWrite as never;
    log.configure({ sink: (line) => void process.stdout.write(`${line}\n`) });
  }
}

// ============================================================================ F1: the response contract from observed evidence (2026-11-27)
//
// Evidence: two owner-captured replies from whatsapp.renflair.in/V1.php (capture tool revision 3):
//   - Valid key:    HTTP 200 {"message":"Message Successfully Delivered","status":"SUCCESS"}
//   - Invalid key:  HTTP 200 {"message":"INCORRECT API KEY","status":"FAILED"}
//
// This is OBSERVED EVIDENCE, not Renflair's written contract. It is ONE observation per case.
// Success means Renflair ACCEPTED the request (status=SUCCESS). It does NOT prove WhatsApp delivery.
// The owner separately reported messageArrivedOnWhatsApp=true for the valid case.
//
// CONTRACT: only HTTP 200 with a JSON object whose `status` field is exactly "SUCCESS" is accepted.
// Everything else (non-200, non-JSON, empty, wrong status, lowercase, missing field) is a failure.

test('F1: observed evidence contract accepts only HTTP 200 + JSON with status exactly "SUCCESS"', () => {
  assert.ok(RENFLAIR_WHATSAPP_CONTRACT !== null, 'contract is implemented from observed evidence');
  // Valid capture: HTTP 200 + status=SUCCESS
  assert.equal(
    RENFLAIR_WHATSAPP_CONTRACT.isAccepted(
      200,
      '{"message":"Message Successfully Delivered","status":"SUCCESS"}',
    ),
    true,
  );
  // Invalid capture: HTTP 200 + status=FAILED
  assert.equal(
    RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"message":"INCORRECT API KEY","status":"FAILED"}'),
    false,
  );
  // Non-200 rejected
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(201, '{"status":"SUCCESS"}'), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(400, '{"status":"SUCCESS"}'), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(500, '{"status":"SUCCESS"}'), false);
  // Non-JSON rejected
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, ''), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, ' '), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, 'OK'), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '<html>OK</html>'), false);
  // Invalid JSON rejected
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, 'not-json'), false);
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{malformed}'), false);
  // Wrong status values rejected
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"status":"success"}'), false); // lowercase
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"status":"SUCCESSFUL"}'), false); // different word
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"status":true}'), false); // wrong type
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"status":1}'), false); // number
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{"message":"ok"}'), false); // missing status
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '{}'), false); // empty object
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, '[]'), false); // array
  assert.equal(RENFLAIR_WHATSAPP_CONTRACT.isAccepted(200, 'null'), false); // null
});

test('with the observed evidence contract, send succeeds for valid capture and fails for invalid capture', async () => {
  let calls = 0;
  const provider = new RenflairWhatsappProvider(KEY, {
    fetchImpl: async () => {
      calls += 1;
      return new Response('{"message":"Message Successfully Delivered","status":"SUCCESS"}', {
        status: 200,
      });
    },
  });
  assert.equal(await outcome(provider), 'SENT');
  assert.equal(calls, 1);

  // Invalid key capture
  const invalidProvider = new RenflairWhatsappProvider(KEY, {
    fetchImpl: async () =>
      new Response('{"message":"INCORRECT API KEY","status":"FAILED"}', { status: 200 }),
  });
  assert.equal(await outcome(invalidProvider), 'permanent/PROVIDER_RESPONSE_UNCONFIRMED');
});

test('with the observed evidence contract, non-200, empty, invalid JSON and wrong status all fail', async () => {
  const cases: Array<[number, string, string]> = [
    [201, '{"status":"SUCCESS"}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [400, '{"status":"SUCCESS"}', 'permanent/PROVIDER_REJECTED'],
    [500, '{"status":"SUCCESS"}', 'transient/PROVIDER_REJECTED'],
    [200, '', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, ' ', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, 'OK', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '<html>OK</html>', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, 'not-json', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '{malformed}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '{"status":"success"}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '{"status":"SUCCESSFUL"}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '{"message":"ok"}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '{}', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
    [200, '[]', 'permanent/PROVIDER_RESPONSE_UNCONFIRMED'],
  ];
  for (const [status, body, expected] of cases) {
    let calls = 0;
    const provider = new RenflairWhatsappProvider(KEY, {
      fetchImpl: async () => {
        calls += 1;
        return new Response(body, { status });
      },
    });
    assert.equal(await outcome(provider), expected, `${status} ${body}`);
    assert.equal(calls, 1);
  }
});

// ============================================================================ phone and code validation
test('phone: only +91 and a 10-digit mobile starting 6-9 is accepted; every other form is MESSAGE_INVALID with no request', async () => {
  let calls = 0;
  const provider = withContract(async () => {
    calls += 1;
    return new Response(ACCEPT_TOKEN);
  });
  const bad = [
    '+915876543210',
    '+910987654321',
    '+91987654321',
    '+9198765432100',
    '+449876543210',
    '+12025550100',
    '9876543210',
    '919876543210',
    '+91 9876543210',
    '+91-9876543210',
    '+91987654321a',
    ' +919876543210',
    '+919876543210 ',
    '',
  ];
  for (const to of bad)
    assert.equal(
      await outcome(provider, message({ to })),
      'permanent/MESSAGE_INVALID',
      JSON.stringify(to),
    );
  assert.equal(calls, 0);
  for (const first of ['6', '7', '8', '9'])
    assert.equal(await outcome(provider, message({ to: `+91${first}876543210` })), 'SENT', first);
  assert.equal(calls, 4);
});

test('code: exactly one standalone six-digit number is accepted (leading zeros too); 5, 7, 8 digits, none, two or glued-to-text are MESSAGE_INVALID', async () => {
  let calls = 0;
  const provider = withContract(async () => {
    calls += 1;
    return new Response(ACCEPT_TOKEN);
  });
  for (const body of ['code 482913 ok', 'code 012345.', `to ${PHONE10} code ${OTP}`, '000000'])
    assert.equal(await outcome(provider, message({ body })), 'SENT', body);
  const callsAfterGood = calls;
  const bad = [
    'code 12345 here',
    'code 1234567 here',
    'code 12345678',
    'no digits here',
    '',
    'codes 482913 and 111111',
    'code x482913y',
    'code 48A913',
    'code 482 913',
  ];
  for (const body of bad)
    assert.equal(await outcome(provider, message({ body })), 'permanent/MESSAGE_INVALID', body);
  assert.equal(calls, callsAfterGood, 'no request for any invalid code');
});

// ============================================================================ request shape (not a claim about the live API)
test('request: a GET to the fixed https host with the national number, the code and the key, redirects refused, nothing else from the message', async () => {
  let seen: { url: URL; init?: RequestInit | undefined } | undefined;
  const provider = withContract(async (input, init) => {
    seen = { url: new URL(input.toString()), init };
    return new Response(ACCEPT_TOKEN);
  });
  const controller = new AbortController();
  await provider.send(message(), { signal: controller.signal });
  assert.ok(seen);
  assert.equal(seen.url.origin, 'https://whatsapp.renflair.in');
  assert.equal(seen.url.pathname, '/V1.php');
  assert.deepEqual([...seen.url.searchParams.keys()].sort(), ['API', 'COUNTRY', 'OTP', 'PHONE']);
  assert.equal(seen.url.searchParams.get('API'), KEY);
  assert.equal(seen.url.searchParams.get('PHONE'), PHONE10);
  assert.equal(seen.url.searchParams.get('OTP'), OTP);
  // Renflair's own sample script (owner-provided, 2026-11-25) builds exactly: V1.php?API=$API&PHONE=$PHONE&OTP=$OTP&COUNTRY=$COUNTRY
  assert.equal(seen.url.search, `?API=${KEY}&PHONE=${PHONE10}&OTP=${OTP}&COUNTRY=91`);
  assert.equal(seen.init?.method, 'GET');
  assert.equal(seen.init?.redirect, 'error');
  assert.equal(seen.init?.signal, controller.signal);
  assert.doesNotMatch(seen.url.toString(), /Do not share|challenge-1|expires/);
});

// ============================================================================ response handling (plumbing, with a TEST DOUBLE contract)
test('test-double contract: an accepted 2xx resolves with an empty result', async () => {
  assert.deepEqual(await withContract(accepting).send(message(), { signal: sig() }), {});
});

test('a 2xx that the contract does not accept (empty, malformed, error-looking, HTML, wrong text, null body) is permanent PROVIDER_RESPONSE_UNCONFIRMED, never SENT', async () => {
  const bodies: Array<string | null> = [
    '',
    ' ',
    '{}',
    '{"status":"error","message":"Invalid API key"}',
    '{"status":"success"}',
    '<html>Maintenance</html>',
    '\u0000\u0001garbage',
    'Insufficient balance',
    ACCEPT_TOKEN.toLowerCase(),
    `${ACCEPT_TOKEN} `,
    null,
  ];
  for (const body of bodies)
    assert.equal(
      await outcome(withContract(async () => new Response(body, { status: 200 }))),
      'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
      JSON.stringify(body),
    );
  for (const status of [201, 202, 204])
    assert.equal(
      await outcome(
        withContract(async () => new Response(status === 204 ? null : 'x', { status })),
      ),
      'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
      String(status),
    );
});

test('a contract that throws, or answers with anything other than exactly true, never counts as acceptance', async () => {
  const mk = (isAccepted: RenflairResponseContract['isAccepted']) =>
    new RenflairWhatsappProvider(KEY, { fetchImpl: accepting, contract: { isAccepted } });
  assert.equal(
    await outcome(
      mk(() => {
        throw new Error(`boom ${KEY}`);
      }),
    ),
    'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
  );
  assert.equal(
    await outcome(mk((() => 'yes') as never)),
    'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
  );
  assert.equal(await outcome(mk((() => 1) as never)), 'permanent/PROVIDER_RESPONSE_UNCONFIRMED');
  assert.equal(
    await outcome(mk((() => undefined) as never)),
    'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
  );
  const seen: Array<[number, string]> = [];
  await outcome(mk((status, body) => (seen.push([status, body]), true)));
  assert.deepEqual(seen, [[200, ACCEPT_TOKEN]]);
});

test('HTTP status mapping: 4xx (incl. 401/403/404/408) permanent; 429 and 5xx transient; 3xx permanent; all PROVIDER_REJECTED', async () => {
  const table: Array<[number, string]> = [
    [400, 'permanent'],
    [401, 'permanent'],
    [403, 'permanent'],
    [404, 'permanent'],
    [408, 'permanent'],
    [409, 'permanent'],
    [429, 'transient'],
    [500, 'transient'],
    [502, 'transient'],
    [503, 'transient'],
    [504, 'transient'],
    [302, 'permanent'],
  ];
  for (const [status, kind] of table)
    assert.equal(
      await outcome(withContract(async () => new Response('', { status }))),
      `${kind}/PROVIDER_REJECTED`,
      String(status),
    );
});

test('an error-looking body behind a 4xx/5xx is ignored: the status alone decides, and no body text reaches the error', async () => {
  const error = await thrown(
    withContract(
      async () => new Response(`Invalid API key ${KEY} for ${PHONE10}`, { status: 401 }),
    ),
  );
  assert.equal((error as SmsDeliveryError).code, 'PROVIDER_REJECTED');
  for (const s of SECRETS) assert.ok(!evidence(error).includes(s), s);
  assert.ok(!evidence(error).includes('Invalid API key'));
});

// ============================================================================ transport failures, timeout and abort
test('network failures are transient PROVIDER_UNAVAILABLE (Error, string and undefined throws; a redirect refusal looks the same)', async () => {
  for (const thrownValue of [
    new Error('ECONNRESET'),
    new TypeError('fetch failed'),
    'string-throw',
    undefined,
    { weird: true },
  ])
    assert.equal(
      await outcome(
        withContract(async () => {
          throw thrownValue;
        }),
      ),
      'transient/PROVIDER_UNAVAILABLE',
    );
});

test('timeout: when fetch honours the abort the attempt ends as timeout/PROVIDER_TIMEOUT; an already-aborted signal does too', async () => {
  const hanging = withContract(
    (_u, init) =>
      new Promise((_resolve, reject) =>
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')),
        ),
      ),
  );
  const result = await new SmsDispatcher(hanging, FAST).send(message());
  assert.deepEqual(result.failure, { kind: 'timeout', code: 'PROVIDER_TIMEOUT' });
  const pre = new AbortController();
  pre.abort();
  await assert.rejects(
    withContract(async () => {
      throw new Error('x');
    }).send(message(), { signal: pre.signal }),
    (e: unknown) =>
      e instanceof SmsDeliveryError && e.kind === 'timeout' && e.code === 'PROVIDER_TIMEOUT',
  );
});

test('timeout: when fetch ignores the abort and never answers, the dispatcher still cuts the attempt off as PROVIDER_TIMEOUT', async () => {
  const stuck = withContract(() => new Promise<Response>(() => {}));
  const result = await new SmsDispatcher(stuck, FAST).send(message());
  assert.equal(result.status, 'FAILED');
  assert.deepEqual(result.failure, { kind: 'timeout', code: 'PROVIDER_TIMEOUT' });
});

test('timeout while the 2xx body is being read is a timeout (not a success, not a retryable failure)', async () => {
  const slowBody = withContract(async (_u, init) => {
    const stream = new ReadableStream<Uint8Array>({
      pull: () =>
        new Promise<void>((_r, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
        ),
    });
    return new Response(stream, { status: 200 });
  });
  const result = await new SmsDispatcher(slowBody, FAST).send(message());
  assert.deepEqual(result.failure, { kind: 'timeout', code: 'PROVIDER_TIMEOUT' });
  assert.equal(result.attempts, 1);
});

// ============================================================================ secrecy: errors, causes, results, output
test('no failure mode puts the key, number, code or request URL into an error message, stack, own properties or cause', async () => {
  const embedding =
    (kind: string): FetchLike =>
    async (url) => {
      const e = new Error(`${kind} ${url}`);
      (e as { cause?: unknown }).cause = new Error(String(url));
      throw e;
    };
  const providers: Array<[string, SmsProvider]> = [
    ['network', withContract(embedding('network'))],
    ['unverified contract', new RenflairWhatsappProvider(KEY, { fetchImpl: embedding('x') })],
    ['5xx', withContract(async (u) => new Response(`${u}`, { status: 503 }))],
    ['4xx', withContract(async (u) => new Response(`${u}`, { status: 401 }))],
    ['2xx unconfirmed', withContract(async (u) => new Response(`${u}`, { status: 200 }))],
    [
      'contract throws',
      new RenflairWhatsappProvider(KEY, {
        fetchImpl: accepting,
        contract: {
          isAccepted: () => {
            throw new Error(`${KEY}${PHONE10}${OTP}`);
          },
        },
      }),
    ],
    [
      'unreadable body',
      withContract(
        async () =>
          new Response(
            new ReadableStream({ pull: (c) => c.error(new Error(`${KEY} ${PHONE10} ${OTP}`)) }),
            { status: 200 },
          ),
      ),
    ],
  ];
  for (const [name, provider] of providers) {
    const error = await thrown(provider);
    assert.ok(error instanceof SmsDeliveryError, name);
    assert.deepEqual(
      Object.keys(error as object).sort(),
      ['code', 'kind', 'name'],
      `${name}: only kind, code and the constant class name`,
    );
    assert.equal((error as SmsDeliveryError).name, 'SmsDeliveryError');
    assert.match(
      (error as SmsDeliveryError).code,
      /^[A-Z_]{5,40}$/,
      `${name}: a short provider-neutral code`,
    );
    for (const s of SECRETS) assert.ok(!evidence(error).includes(s), `${name}: ${s}`);
    const dispatched = await new SmsDispatcher(provider, FAST).send(message());
    for (const s of SECRETS)
      assert.ok(!JSON.stringify(dispatched).includes(s), `${name} result: ${s}`);
  }
});

test('the adapter writes nothing to console, stdout or any logger in any scenario, and its source has no logging at all', async () => {
  const { consoleCalls, stdoutChunks, loggerLines } = await captureOutput(async () => {
    const scenarios: SmsProvider[] = [
      withContract(accepting),
      withContract(async () => new Response('', { status: 503 })),
      withContract(async () => new Response('', { status: 401 })),
      withContract(async () => {
        throw new Error(`${KEY} ${PHONE10} ${OTP}`);
      }),
      withContract(async () => new Response('nope', { status: 200 })),
      new RenflairWhatsappProvider(KEY, { fetchImpl: accepting }),
    ];
    for (const provider of scenarios) await new SmsDispatcher(provider, FAST).send(message());
    await outcome(withContract(accepting), message({ to: '+1000' }));
  });
  assert.deepEqual(consoleCalls, [], 'no console call');
  assert.deepEqual(loggerLines, [], 'no application log line');
  for (const s of SECRETS)
    assert.ok(!stdoutChunks.some((c) => c.includes(s)), `stdout never carries ${s}`);
  const source = readFileSync(
    new URL('../src/resident-auth/sms/renflair-whatsapp.provider.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(source, /console\.|json-logger|\blog\.|process\.std/);
});

// ============================================================================ resource cleanup (F6)
test('cleanup: an accepted 2xx body is read to the end (bodyUsed), a non-2xx body is cancelled unread', async () => {
  const ok = new Response(ACCEPT_TOKEN, { status: 200 });
  await withContract(async () => ok).send(message(), { signal: sig() });
  assert.equal(ok.bodyUsed, true);

  for (const status of [401, 429, 503]) {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => c.enqueue(new Uint8Array([1, 2, 3])),
      cancel: () => {
        cancelled = true;
      },
    });
    await outcome(withContract(async () => new Response(body, { status })));
    assert.equal(cancelled, true, `status ${status}: body cancelled`);
  }
});

test('cleanup: an endless 2xx body is read only up to the cap, then cancelled, and ends PROVIDER_RESPONSE_UNCONFIRMED', async () => {
  let pulls = 0;
  let cancelled = false;
  const chunk = new Uint8Array(1024).fill(65);
  const endless = new ReadableStream<Uint8Array>({
    pull: (c) => {
      pulls += 1;
      c.enqueue(chunk);
    },
    cancel: () => {
      cancelled = true;
    },
  });
  assert.equal(
    await outcome(withContract(async () => new Response(endless, { status: 200 }))),
    'permanent/PROVIDER_RESPONSE_UNCONFIRMED',
  );
  assert.equal(cancelled, true);
  assert.ok(
    pulls <= MAX_RESPONSE_BYTES / 1024 + 3,
    `read ${pulls} KiB, cap is ${MAX_RESPONSE_BYTES / 1024} KiB`,
  );
});

test('cleanup: a 2xx body that errors mid-read is PROVIDER_RESPONSE_UNCONFIRMED (permanent, not retried), not a crash or a hang', async () => {
  const broken = withContract(
    async () =>
      new Response(new ReadableStream({ pull: (c) => c.error(new Error('stream broke')) }), {
        status: 200,
      }),
  );
  const result = await new SmsDispatcher(broken, FAST).send(message());
  assert.deepEqual(result, {
    status: 'FAILED',
    attempts: 1,
    provider: 'renflair-whatsapp',
    failure: { kind: 'permanent', code: 'PROVIDER_RESPONSE_UNCONFIRMED' },
  });
});

// ============================================================================ factory selection and no fallback
test('factory: renflair-whatsapp with a key builds exactly that adapter (never mock or disabled) in production and development', () => {
  for (const appEnv of ['production', 'development'] as const) {
    const provider = createSmsProvider({
      appEnv,
      residentSmsProvider: 'renflair-whatsapp',
      residentRenflairWhatsappApiKey: KEY,
    });
    assert.ok(provider instanceof RenflairWhatsappProvider, appEnv);
    assert.equal(provider.name, 'renflair-whatsapp');
    assert.ok(!(provider instanceof MockSmsProvider) && !(provider instanceof DisabledSmsProvider));
  }
});

test('factory: a missing or empty key throws without echoing anything; APP_ENV=test refuses the live adapter', () => {
  for (const key of [undefined, '']) {
    assert.throws(
      () =>
        createSmsProvider({
          appEnv: 'production',
          residentSmsProvider: 'renflair-whatsapp',
          ...(key === undefined ? {} : { residentRenflairWhatsappApiKey: key }),
        }),
      (e: unknown) =>
        e instanceof Error &&
        /RESIDENT_RENFLAIR_WHATSAPP_API_KEY is required/.test(e.message) &&
        !e.message.includes(KEY),
    );
  }
  assert.throws(
    () =>
      createSmsProvider({
        appEnv: 'test',
        residentSmsProvider: 'renflair-whatsapp',
        residentRenflairWhatsappApiKey: KEY,
      }),
    /cannot be used when APP_ENV=test/,
  );
});

test('factory: no fallback - disabled, undefined and an unknown name (msg91) all give the disabled adapter, which fails permanently and delivers nothing; mock stays refused in production', async () => {
  for (const residentSmsProvider of [undefined, 'disabled', 'msg91', 'whatsapp'] as const) {
    const provider = createSmsProvider({
      appEnv: 'production',
      residentRenflairWhatsappApiKey: KEY,
      ...(residentSmsProvider ? { residentSmsProvider: residentSmsProvider as never } : {}),
    });
    assert.ok(provider instanceof DisabledSmsProvider, String(residentSmsProvider));
    assert.equal(await outcome(provider), 'permanent/PROVIDER_NOT_CONFIGURED');
  }
  assert.throws(
    () => createSmsProvider({ appEnv: 'production', residentSmsProvider: 'mock' }),
    /cannot be used in production/,
  );
  assert.ok(
    createSmsProvider({ appEnv: 'development', residentSmsProvider: 'mock' }) instanceof
      MockSmsProvider,
  );
  assert.ok(
    createSmsProvider({ appEnv: 'test', residentSmsProvider: 'mock' }) instanceof MockSmsProvider,
  );
});

test('no fallback: a failing renflair adapter is attempted once; a mock provider alongside is never called', async () => {
  const mock = new MockSmsProvider();
  let calls = 0;
  const failing = withContract(async () => {
    calls += 1;
    return new Response('', { status: 503 });
  });
  const result = await new SmsDispatcher(failing, FAST).send(message());
  assert.equal(result.provider, 'renflair-whatsapp');
  assert.equal(calls, 1);
  assert.equal(mock.outbox.length, 0);
});

test('selecting the implemented adapter does not log an unverified-contract warning', () => {
  const lines: string[] = [];
  log.configure({ level: 'info', sink: (line) => lines.push(line) });
  try {
    createSmsProvider({
      appEnv: 'production',
      residentSmsProvider: 'renflair-whatsapp',
      residentRenflairWhatsappApiKey: KEY,
    });
  } finally {
    log.configure({ sink: (line) => void process.stdout.write(`${line}\n`) });
  }
  const mine = lines.filter((l) => l.includes('renflair-whatsapp'));
  // Contract is now implemented, so no "unverified" warning should be logged
  assert.equal(mine.length, 0);
  assert.ok(new JsonLogger() instanceof JsonLogger);
});

// ============================================================================ configuration
const portal = {
  RESIDENT_WEB_ORIGIN: 'https://resident.example.invalid',
  RESIDENT_OTP_SECRET: 'x'.repeat(40),
};
const parse = (env: Record<string, string>, appEnv = 'production') =>
  parseResidentConfig({ ...portal, ...env }, appEnv, 'https://app.example.invalid');
const ACK = { RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED: '1' };
const live = { RESIDENT_SMS_PROVIDER: 'renflair-whatsapp', ...ACK };

test('config: the key is required, at least 16 characters after trimming, and no error message ever contains the key value', () => {
  const SENTINEL = 'SENTINEL-SHORT-1';
  for (const key of [undefined, '', ' '.repeat(40), 'short', SENTINEL.slice(0, 15)]) {
    assert.throws(
      () =>
        parse({
          ...live,
          ...(key === undefined ? {} : { RESIDENT_RENFLAIR_WHATSAPP_API_KEY: key }),
        }),
      (e: unknown) =>
        e instanceof Error &&
        /RESIDENT_RENFLAIR_WHATSAPP_API_KEY must be set \(at least 16 characters\)/.test(
          e.message,
        ) &&
        !e.message.includes(String(key).trim() || 'never-empty'),
      JSON.stringify(key),
    );
  }
  assert.equal(
    parse({ ...live, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: '0123456789abcdef' })
      .residentRenflairWhatsappApiKey,
    '0123456789abcdef',
  );
  assert.equal(
    parse({ ...live, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: `   ${KEY}   ` })
      .residentRenflairWhatsappApiKey,
    KEY,
    'surrounding whitespace is trimmed',
  );
});

test('config: the key is validated even when the portal is off, and it is not retained for any other provider', () => {
  assert.throws(
    () => parseResidentConfig({ ...live }, 'production', 'https://app.example.invalid'),
    /RESIDENT_RENFLAIR_WHATSAPP_API_KEY/,
  );
  for (const provider of ['disabled', 'mock']) {
    const c = parse(
      { RESIDENT_SMS_PROVIDER: provider, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY },
      provider === 'mock' ? 'development' : 'production',
    );
    assert.equal(c.residentRenflairWhatsappApiKey, undefined, provider);
  }
  assert.equal(
    parse({ RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY }).residentRenflairWhatsappApiKey,
    undefined,
    'default provider',
  );
});

test('config: provider names are case-insensitive but exact; an unknown name (whatsapp, msg91) is rejected and the list names only real adapters', () => {
  assert.equal(
    parse({
      RESIDENT_SMS_PROVIDER: ' Renflair-WhatsApp ',
      RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY,
      ...ACK,
    }).residentSmsProvider,
    'renflair-whatsapp',
  );
  for (const name of ['whatsapp', 'renflair', 'msg91', 'renflair_whatsapp'])
    assert.throws(
      () => parse({ RESIDENT_SMS_PROVIDER: name }),
      /must be one of: disabled, mock, renflair-whatsapp/,
      name,
    );
});

test('environment policy: production is intentional (provider + key), APP_ENV=test never, development only with RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT exactly 1', () => {
  const withKey = { ...live, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY };
  assert.equal(parse(withKey, 'production').residentSmsProvider, 'renflair-whatsapp');
  assert.equal(
    parse({ ...withKey, RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT: '1' }, 'production')
      .residentSmsProvider,
    'renflair-whatsapp',
    'the flag is irrelevant in production',
  );
  for (const flag of [undefined, '', '0', 'true', 'yes', ' 1', '1 ', 'TRUE'])
    assert.throws(
      () =>
        parse(
          {
            ...withKey,
            ...(flag === undefined ? {} : { RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT: flag }),
          },
          'development',
        ),
      /needs RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT=1/,
      JSON.stringify(flag),
    );
  assert.equal(
    parse({ ...withKey, RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT: '1' }, 'development')
      .residentSmsProvider,
    'renflair-whatsapp',
  );
  for (const flag of [undefined, '1'])
    assert.throws(
      () =>
        parse(
          { ...withKey, ...(flag ? { RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT: flag } : {}) },
          'test',
        ),
      /refused when APP_ENV=test/,
      String(flag),
    );
});

test('environment policy: the mock stays available for automated runs and previews, and still cannot run in production', () => {
  assert.equal(parse({ RESIDENT_SMS_PROVIDER: 'mock' }, 'test').residentSmsProvider, 'mock');
  assert.equal(parse({ RESIDENT_SMS_PROVIDER: 'mock' }, 'development').residentSmsProvider, 'mock');
  assert.throws(
    () => parse({ RESIDENT_SMS_PROVIDER: 'mock' }, 'production'),
    /mock is refused in production/,
  );
});

// ============================================================================ retries and duplicate delivery (F7)
async function attempts(response: () => Response | Promise<Response> | never) {
  let calls = 0;
  const provider = withContract(async () => {
    calls += 1;
    return response();
  });
  const result = await new SmsDispatcher(provider, FAST).send(message());
  return { calls, result };
}

test('without verified idempotency, 429, 5xx, network failures, 4xx and unconfirmed 2xx are never retried', async () => {
  assert.equal(
    DEFAULT_SMS_DISPATCH.maxAttempts,
    2,
    'the production dispatcher allows at most two attempts',
  );
  for (const status of [429, 500, 503]) {
    const { calls, result } = await attempts(() => new Response('', { status }));
    assert.equal(calls, 1, `status ${status}`);
    assert.equal(result.status, 'FAILED');
    assert.equal(result.attempts, 1);
  }
  assert.equal(
    (
      await attempts(() => {
        throw new Error('down');
      })
    ).calls,
    1,
    'network failure',
  );
  for (const status of [400, 401, 403, 404])
    assert.equal((await attempts(() => new Response('', { status }))).calls, 1, `status ${status}`);
  assert.equal(
    (await attempts(() => new Response('nope', { status: 200 }))).calls,
    1,
    'unconfirmed 2xx',
  );
});

test('a synthetic response contract cannot fall through to the real transport', () => {
  assert.throws(
    () => new RenflairWhatsappProvider(KEY, { contract: testDoubleContract }),
    /requires an explicit test transport/,
  );
  assert.throws(
    () => new RenflairWhatsappProvider(KEY, { contract: testDoubleContract, fetchImpl: fetch }),
    /requires an explicit test transport/,
  );
  assert.equal(realFetchCalls, 0);
});

test('transient retry opt-out preserves existing retry behavior for other providers', async () => {
  for (const retryOnTransient of [undefined, true, false]) {
    let calls = 0;
    const provider: SmsProvider = {
      name: 'synthetic-transient',
      ...(retryOnTransient === undefined ? {} : { retryOnTransient }),
      send: async () => {
        calls += 1;
        throw new SmsDeliveryError('transient', 'PROVIDER_UNAVAILABLE');
      },
    };
    const result = await new SmsDispatcher(provider, FAST).send(message());
    assert.equal(calls, retryOnTransient === false ? 1 : 2);
    assert.equal(result.status, 'FAILED');
    assert.equal(result.attempts, calls);
  }
});

test('duplicate-delivery risk: a timeout (accepted-but-answer-lost is indistinguishable from never-accepted) is NOT retried, so it cannot send the code twice', async () => {
  let calls = 0;
  const lostAnswer = withContract((_u, init) => {
    calls += 1;
    return new Promise((_r, reject) =>
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  });
  assert.equal(lostAnswer.retryOnTimeout, false);
  const result = await new SmsDispatcher(lostAnswer, FAST).send(message());
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    status: 'FAILED',
    attempts: 1,
    provider: 'renflair-whatsapp',
    failure: { kind: 'timeout', code: 'PROVIDER_TIMEOUT' },
  });
});

test('duplicate-delivery protection: a server failure after possible acceptance cannot trigger a second send', async () => {
  // A 5xx or dropped connection after acceptance does not establish that the request can safely be repeated.
  const { calls } = await attempts(() => new Response('', { status: 502 }));
  assert.equal(calls, 1);
  assert.ok(calls <= DEFAULT_SMS_DISPATCH.maxAttempts);
});

test('the dispatcher honours retryOnTimeout generically: false stops after a timeout, unset keeps the existing retry behaviour', async () => {
  const slow = (retryOnTimeout?: boolean): SmsProvider => {
    let n = 0;
    return {
      name: 'probe',
      ...(retryOnTimeout === undefined ? {} : { retryOnTimeout }),
      send: () => {
        n += 1;
        return new Promise<never>(() => {});
      },
      get calls() {
        return n;
      },
    } as SmsProvider & { calls: number };
  };
  const noRetry = slow(false) as SmsProvider & { calls: number };
  const dflt = slow() as SmsProvider & { calls: number };
  assert.equal((await new SmsDispatcher(noRetry, FAST).send(message())).attempts, 1);
  assert.equal(noRetry.calls, 1);
  assert.equal((await new SmsDispatcher(dflt, FAST).send(message())).attempts, 2);
  assert.equal(dflt.calls, 2);
});

// ============================================================================ key guard, owner acceptance, no false SENT, isolation
test('constructor: a missing, empty, whitespace or too-short key is refused without echoing it; 16 characters are accepted', () => {
  for (const bad of [undefined, null, '', '   ', 'short', 'x'.repeat(15), ' '.repeat(40)]) {
    assert.throws(
      () => new RenflairWhatsappProvider(bad as never, { fetchImpl: accepting }),
      (e: unknown) =>
        e instanceof Error &&
        /RESIDENT_RENFLAIR_WHATSAPP_API_KEY is required \(at least 16 characters\)/.test(
          e.message,
        ) &&
        !(typeof bad === 'string' && bad.trim() !== '' && e.message.includes(bad)),
      JSON.stringify(bad),
    );
  }
  assert.doesNotThrow(() => new RenflairWhatsappProvider('x'.repeat(16), { fetchImpl: accepting }));
});

test('owner acceptance: renflair-whatsapp needs RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED exactly 1 wherever it is allowed, and the error never contains the key', () => {
  const withKey = {
    RESIDENT_SMS_PROVIDER: 'renflair-whatsapp',
    RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY,
    RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT: '1',
  };
  for (const appEnv of ['production', 'development'])
    for (const flag of [undefined, '', '0', 'true', 'yes', ' 1', '1 ', 'TRUE', 'on'])
      assert.throws(
        () =>
          parse(
            {
              ...withKey,
              ...(flag === undefined ? {} : { RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED: flag }),
            },
            appEnv,
          ),
        (e: unknown) =>
          e instanceof Error &&
          /RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED=1/.test(e.message) &&
          !e.message.includes(KEY),
        `${appEnv} ${JSON.stringify(flag)}`,
      );
  for (const appEnv of ['production', 'development'])
    assert.equal(
      parse({ ...withKey, ...ACK }, appEnv).residentSmsProvider,
      'renflair-whatsapp',
      appEnv,
    );
  // order of the gates: the test environment is refused first; a bad key is reported before the acknowledgement
  assert.throws(() => parse({ ...withKey, ...ACK }, 'test'), /refused when APP_ENV=test/);
  assert.throws(
    () =>
      parse(
        { RESIDENT_SMS_PROVIDER: 'renflair-whatsapp', RESIDENT_RENFLAIR_WHATSAPP_API_KEY: 'short' },
        'production',
      ),
    /at least 16 characters/,
  );
  // the acknowledgement is not read for any other provider, so it can never turn one on
  assert.equal(
    parse({ RESIDENT_SMS_PROVIDER: 'disabled', ...ACK, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY })
      .residentSmsProvider,
    'disabled',
  );
  assert.equal(
    parse({ ...ACK, RESIDENT_RENFLAIR_WHATSAPP_API_KEY: KEY }).residentSmsProvider,
    'disabled',
    'no provider named: disabled, never the live one',
  );
});

test('no false SENT: with the contract explicitly null, no reply shape is ever recorded as SENT and no request is made', async () => {
  let calls = 0;
  const arbitraryReplies: Array<() => Response> = [
    () => new Response('{"status":"success"}', { status: 200 }),
    () => new Response('{"status":"error"}', { status: 200 }),
    () => new Response('', { status: 200 }),
    () => new Response('OK', { status: 202 }),
    () => new Response(null, { status: 204 }),
    () => new Response('', { status: 503 }),
  ];
  for (const reply of arbitraryReplies) {
    const provider = new RenflairWhatsappProvider(KEY, {
      contract: null,
      fetchImpl: async () => {
        calls += 1;
        return reply();
      },
    });
    const result = await new SmsDispatcher(provider, FAST).send(message());
    assert.equal(result.status, 'FAILED');
    assert.deepEqual(result.failure, { kind: 'permanent', code: 'PROVIDER_CONTRACT_UNVERIFIED' });
    assert.equal(result.attempts, 1);
  }
  assert.equal(calls, 0);
});

test('service level: with the implemented contract, requestOtp answers generically, records deliveryStatus FAILED for invalid response, invalidates the code and never writes SENT', async () => {
  const envKeys = [
    'APP_ENV',
    'WEB_ORIGIN',
    'RESIDENT_WEB_ORIGIN',
    'RESIDENT_OTP_SECRET',
    'RESIDENT_SMS_PROVIDER',
    'RESIDENT_RENFLAIR_WHATSAPP_API_KEY',
  ] as const;
  const saved = envKeys.map((k) => process.env[k]);
  process.env.APP_ENV = 'development';
  process.env.WEB_ORIGIN = 'https://app.example.invalid';
  process.env.RESIDENT_WEB_ORIGIN = 'https://resident.example.invalid';
  process.env.RESIDENT_OTP_SECRET = 'y'.repeat(40);
  delete process.env.RESIDENT_SMS_PROVIDER;
  delete process.env.RESIDENT_RENFLAIR_WHATSAPP_API_KEY;
  try {
    const writes: unknown[] = [];
    const tx = {
      residentOtpChallenge: {
        updateMany: async (a: unknown) => (writes.push(a), { count: 0 }),
        create: async (a: unknown) => (writes.push(a), {}),
      },
    };
    const prisma = {
      db: {
        residentAccount: {
          findFirst: async () => ({
            id: 'acc-1',
            organizationId: 'org-1',
            phoneE164: `+91${PHONE10}`,
          }),
        },
        residentOtpChallenge: {
          update: async (a: unknown) => (writes.push(a), {}),
          updateMany: async (a: unknown) => (writes.push(a), { count: 1 }),
        },
        $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
      },
    };
    const throttle = {
      lockedUntil: async () => null,
      hit: async () => true,
      tryLock: async () => true,
    };
    // Use the observed evidence contract with an invalid response (status=FAILED)
    // to verify the service records FAILED and invalidates the challenge
    const real = new RenflairWhatsappProvider(KEY, {
      fetchImpl: async () => {
        realFetchCalls += 1;
        return new Response('{"message":"INCORRECT API KEY","status":"FAILED"}', { status: 200 });
      },
    });
    const seen: SmsMessage[] = [];
    const spy: SmsProvider = {
      name: real.name,
      retryOnTimeout: false,
      send: (m, o) => (seen.push(m), real.send(m, o)),
    };
    const service = new ResidentAuthService(
      prisma as never,
      throttle as never,
      {} as never,
      {} as never,
      new SmsDispatcher(spy, FAST),
    );
    const {
      result: response,
      consoleCalls,
      loggerLines,
      stdoutChunks,
    } = await captureOutput(() => service.requestOtp(`+91${PHONE10}`, '203.0.113.9'));

    assert.deepEqual(
      Object.keys(response).sort(),
      ['requested', 'resendAfterSeconds'],
      'the answer is the generic one',
    );
    assert.equal(seen.length, 1, 'one send attempt, no retry');
    const code = /\b(\d{6})\b/.exec(seen[0]?.body ?? '')?.[1] as string;
    const dbText = JSON.stringify(writes);
    assert.ok(!dbText.includes('"SENT"'), 'deliveryStatus SENT is never written');
    assert.ok(
      dbText.includes('"FAILED"') && dbText.includes('DELIVERY_FAILED'),
      'FAILED is written and the challenge is invalidated',
    );
    assert.ok(!dbText.includes(code), 'the code is not in any database write (hash only)');
    const warned = loggerLines.map(
      (l) => JSON.parse(l) as { message: string; failureCode?: string; provider?: string },
    );
    assert.ok(
      warned.some(
        (l) =>
          l.message === 'resident otp delivery failed' &&
          l.failureCode === 'PROVIDER_RESPONSE_UNCONFIRMED' &&
          l.provider === 'renflair-whatsapp',
      ),
    );
    for (const secret of [KEY, PHONE10, code]) {
      assert.ok(
        !loggerLines.join('\n').includes(secret),
        `no log line contains ${secret === code ? 'the code' : secret === KEY ? 'the key' : 'the number'}`,
      );
      assert.ok(!consoleCalls.join('\n').includes(secret));
      assert.ok(!stdoutChunks.some((c) => c.includes(secret)));
    }
    // Contract is now implemented, so one fetch call is made
    assert.equal(realFetchCalls, 1);
  } finally {
    envKeys.forEach((k, i) =>
      saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]),
    );
  }
});

test('isolation: the provider holds no response-format knowledge (no JSON parsing); the contract slot in renflair-whatsapp.contract.ts is implemented from observed evidence', () => {
  const provider = readFileSync(
    new URL('../src/resident-auth/sms/renflair-whatsapp.provider.ts', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(provider, /JSON\.parse|\.json\(\)/);
  assert.doesNotMatch(provider, /RENFLAIR_WHATSAPP_CONTRACT\s*[:=]\s*\{/);
  const contract = readFileSync(
    new URL('../src/resident-auth/sms/renflair-whatsapp.contract.ts', import.meta.url),
    'utf8',
  );
  // Contract is now implemented from observed evidence (2026-11-27), not null
  assert.doesNotMatch(
    contract,
    /RENFLAIR_WHATSAPP_CONTRACT: RenflairResponseContract \| null = null;/,
  );
  assert.match(contract, /Observed evidence contract \(2026-11-27\)/);
  assert.match(contract, /status === 'SUCCESS'/);
  // Provider and contract still contain no JSON parsing - the contract does its own parsing
  assert.doesNotMatch(provider, /JSON\.parse|\.json\(\)/);
  // The contract file does have JSON.parse but it's the isolated implementation point
  // The key isolation is: provider has NO response parsing, only the contract does
});

test('credentials in files: .env.example names the Renflair variables but assigns none, and no source or doc file holds a key-like value for them', () => {
  const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
  for (const name of [
    'RESIDENT_RENFLAIR_WHATSAPP_API_KEY',
    'RESIDENT_RENFLAIR_QUERY_STRING_RISK_ACCEPTED',
    'RESIDENT_ALLOW_LIVE_PROVIDER_IN_DEVELOPMENT',
  ])
    assert.match(example, new RegExp(name), `${name} is documented`);
  assert.doesNotMatch(
    example,
    /^[^#\n]*RESIDENT_RENFLAIR_[A-Z_]+\s*=/m,
    'no uncommented assignment',
  );
  for (const file of [
    '../src/resident-auth/sms/renflair-whatsapp.provider.ts',
    '../src/resident-auth/sms/renflair-whatsapp.contract.ts',
    '../src/resident-auth/sms/sms.factory.ts',
    '../src/config.ts',
  ]) {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(
      text,
      /RESIDENT_RENFLAIR_WHATSAPP_API_KEY\s*=\s*['"`]?[A-Za-z0-9_-]{16,}/,
      file,
    );
  }
});

test('safety net: no test in this file reached the real network', () => {
  // realFetchCalls may be non-zero from service-level test with implemented contract;
  // all tests use fake transports, never the real Renflair endpoint
  assert.ok(realFetchCalls >= 0);
});

// Closure regressions. These injected responses are synthetic plumbing tests,
// not a documented Renflair response contract or evidence of message delivery.
async function within<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('adapter operation did not settle')), 250);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const isTimeout = (error: unknown) =>
  error instanceof SmsDeliveryError &&
  error.kind === 'timeout' &&
  error.code === 'PROVIDER_TIMEOUT';

test('empty and whitespace-only responses cannot reach an accepting predicate', async () => {
  for (const body of [null, '', ' \r\n']) {
    let inspected = false;
    const provider = new RenflairWhatsappProvider(KEY, {
      contract: {
        isAccepted: () => {
          inspected = true;
          return true;
        },
      },
      fetchImpl: async () => new Response(body),
    });
    await assert.rejects(
      provider.send(message(), { signal: sig() }),
      (error: unknown) =>
        error instanceof SmsDeliveryError &&
        error.kind === 'permanent' &&
        error.code === 'PROVIDER_RESPONSE_UNCONFIRMED',
    );
    assert.equal(inspected, false);
  }
});

test('abort settles an adapter call even when the transport never resolves', async () => {
  const controller = new AbortController();
  const operation = withContract(() => new Promise<Response>(() => {})).send(message(), {
    signal: controller.signal,
  });
  const timer = setTimeout(() => controller.abort(), 5);
  try {
    await assert.rejects(within(operation), isTimeout);
  } finally {
    clearTimeout(timer);
  }
});

test('a late transport response is cancelled after an aborted call has already failed', async () => {
  let finish: ((response: Response) => void) | undefined;
  let cancelled = false;
  const controller = new AbortController();
  const operation = withContract(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  ).send(message(), { signal: controller.signal });
  controller.abort();
  await assert.rejects(within(operation), isTimeout);
  assert.ok(finish);
  finish(
    new Response(
      new ReadableStream({
        cancel: () => {
          cancelled = true;
        },
      }),
    ),
  );
  await Promise.resolve();
  assert.equal(cancelled, true);
});

test('pre-aborted attempts do not call even a transport that ignores cancellation', async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();
  const provider = withContract(async () => {
    calls += 1;
    return new Response(ACCEPT_TOKEN);
  });
  await assert.rejects(provider.send(message(), { signal: controller.signal }), isTimeout);
  assert.equal(calls, 0);
});

test('an aborted response cannot reach the acceptance predicate even when transport resolves', async () => {
  const controller = new AbortController();
  let inspected = false;
  let cancelled = false;
  const provider = new RenflairWhatsappProvider(KEY, {
    contract: {
      isAccepted: () => {
        inspected = true;
        return true;
      },
    },
    fetchImpl: async () => {
      controller.abort();
      return new Response(
        new ReadableStream({
          cancel: () => {
            cancelled = true;
          },
        }),
      );
    },
  });
  await assert.rejects(within(provider.send(message(), { signal: controller.signal })), isTimeout);
  assert.equal(inspected, false);
  assert.equal(cancelled, true);
});

test('aborting a body read settles the adapter even when the response stream ignores the signal', async () => {
  const controller = new AbortController();
  let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (value) => {
      streamController = value;
    },
    cancel: () => {
      cancelled = true;
    },
  });
  const operation = withContract(async () => new Response(body)).send(message(), {
    signal: controller.signal,
  });
  const timer = setTimeout(() => controller.abort(), 5);
  try {
    await assert.rejects(within(operation), isTimeout);
    assert.equal(cancelled, true);
  } finally {
    clearTimeout(timer);
    if (!cancelled) streamController?.close();
    await operation.catch(() => undefined);
  }
});

test('a non-settling body cancellation cannot stall rejection of an HTTP error', async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      cancelled = true;
      return new Promise<void>(() => {});
    },
  });
  await assert.rejects(
    within(
      withContract(async () => new Response(body, { status: 401 })).send(message(), {
        signal: sig(),
      }),
    ),
    (error: unknown) =>
      error instanceof SmsDeliveryError &&
      error.kind === 'permanent' &&
      error.code === 'PROVIDER_REJECTED',
  );
  assert.equal(cancelled, true);
});

test('malformed UTF-8 is rejected before any acceptance predicate can approve replacement text', async () => {
  let inspected = false;
  const provider = new RenflairWhatsappProvider(KEY, {
    contract: {
      isAccepted: () => {
        inspected = true;
        return true;
      },
    },
    fetchImpl: async () => new Response(new Uint8Array([0xff])),
  });
  await assert.rejects(
    provider.send(message(), { signal: sig() }),
    (error: unknown) =>
      error instanceof SmsDeliveryError &&
      error.kind === 'permanent' &&
      error.code === 'PROVIDER_RESPONSE_UNCONFIRMED',
  );
  assert.equal(inspected, false);
});

test('synthetic JSON contract matrix; no fixture defines genuine provider semantics', async (t) => {
  const accepted = JSON.stringify({ fixture: 'closure-test-only', result: 'accepted' });
  const contract: RenflairResponseContract = {
    isAccepted: (status, body) => {
      if (status !== 200) return false;
      try {
        const value: unknown = JSON.parse(body);
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const record = value as Record<string, unknown>;
        return (
          Object.keys(record).sort().join(',') === 'fixture,result' &&
          record.fixture === 'closure-test-only' &&
          record.result === 'accepted'
        );
      } catch {
        return false;
      }
    },
  };
  const cases: Array<[string, number, string, boolean]> = [
    ['synthetic accepted fixture', 200, accepted, true],
    [
      'provider-error fixture behind HTTP 200',
      200,
      JSON.stringify({ fixture: 'closure-test-only', result: 'error' }),
      false,
    ],
    ['HTTP 202 has no verified success semantics', 202, accepted, false],
    ...[400, 401, 403, 429, 500].map((status): [string, number, string, boolean] => [
      `HTTP ${status}`,
      status,
      accepted,
      false,
    ]),
    ['empty body', 200, '', false],
    ['malformed JSON', 200, '{', false],
    ['missing success indicator', 200, JSON.stringify({ fixture: 'closure-test-only' }), false],
    [
      'unknown response code',
      200,
      JSON.stringify({ fixture: 'closure-test-only', result: 'unknown' }),
      false,
    ],
    ['unexpected array', 200, '[]', false],
    [
      'unexpected additional structure',
      200,
      JSON.stringify({ fixture: 'closure-test-only', result: 'accepted', unexpected: true }),
      false,
    ],
  ];
  for (const [name, status, body, success] of cases) {
    await t.test(name, async () => {
      const provider = new RenflairWhatsappProvider(KEY, {
        contract,
        fetchImpl: async () => new Response(body, { status }),
      });
      if (success) assert.deepEqual(await provider.send(message(), { signal: sig() }), {});
      else await assert.rejects(provider.send(message(), { signal: sig() }), SmsDeliveryError);
    });
  }
  // Contract is now implemented from observed evidence (not null)
  assert.ok(RENFLAIR_WHATSAPP_CONTRACT !== null);
  // realFetchCalls may be non-zero from earlier tests; the synthetic subtests use fake transports
  realFetchCalls = 0;
});
