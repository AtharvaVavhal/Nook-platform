// Tests the OWNER-RUN capture tool (v2, revision 3) against a LOCAL fake server only. Run with:  node capture-renflair-response.test.mjs
// Every child process runs with net-tripwire.mjs, which KILLS the process on any non-loopback request: these tests cannot reach Renflair.
// Original: The fake replies are TEST DOUBLES, not Renflair's format.
import { spawn } from 'node:child_process';
import { randomInt } from 'node:crypto';
import http from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TRIPWIRE = fileURLToPath(new URL('./net-tripwire.mjs', import.meta.url));
const TOOL = fileURLToPath(new URL('./capture-renflair-response.mjs', import.meta.url));
const KEY = 'FAKE+KEY/0123456789=abcdefgh'; // characters that URL-encode, to prove encoded echoes are redacted
const ENC = encodeURIComponent(KEY);
// Starts with 5: Indian mobile numbers start with 6-9, so this cannot belong to any subscriber. The tool accepts it ONLY against a verified
// loopback test server (explicit switch, http, loopback host); every other mode refuses it.
const PHONE = '5000000001';
const L4 = PHONE.slice(6);
/**
 * A mobile-format (6-9) number drawn fresh per run, used ONLY for dry-run checks that real mode still accepts such numbers: never stored,
 * never sent (a dry run makes no request, and the tripwire kills any non-loopback one).
 */
function throwawayMobileNumber() {
  for (;;) {
    const n = `${randomInt(6, 10)}${String(randomInt(0, 1_000_000_000)).padStart(9, '0')}`;
    const patterned =
      /(\d)\1{3}/.test(n) ||
      /0123|1234|2345|3456|4567|5678|6789|9876|8765|7654|6543|5432|4321|3210/.test(n);
    if (!patterned) return n;
  }
}
const OFF = { RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS: '0' };
let hits = [];
let behaviour = 'json-ok';
const server = http.createServer((req, res) => {
  hits.push(req.url);
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/redirected') {
    res.end('SHOULD NOT BE FETCHED');
    return;
  }
  const q = Object.fromEntries(u.searchParams);
  const p = q.PHONE ?? '';
  const o = q.OTP ?? '';
  switch (behaviour) {
    case 'json-ok':
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          status: 'TEST-DOUBLE',
          echoKey: q.API,
          echoPhone: p,
          echoOtp: o,
          combined: `91${p}`,
        }),
      );
      break;
    case 'echo-url':
      res.end(`received ${req.url} and http://127.0.0.1${req.url}`);
      break;
    case 'echo-odd-encoding':
      res.end(`GET /V1.php?API=${encodeURIComponent(q.API).toLowerCase()}&PHONE=${p}&OTP=${o} ok`);
      break;
    case 'echo-double-encoded':
      res.end(`redirect next=${encodeURIComponent(req.url)}`);
      break;
    case 'echo-json-escaped':
      res.setHeader('content-type', 'application/json');
      res.end(`{"api":"${JSON.stringify(q.API).slice(1, -1).replace(/\//g, '\\/')}","n":"ok"}`);
      break;
    case 'echo-unicode-escaped':
      res.end(
        `{"api":"${[...q.API].map((c) => (/[A-Za-z0-9]/.test(c) ? c : '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))).join('')}"}`,
      );
      break;
    case 'echo-lowercase-percent':
      res.end(
        `token ${encodeURIComponent(q.API).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())} end`,
      );
      break;
    case 'header-name-leak':
      res.setHeader(`x-request-id-${p}`, '1');
      res.end('ok');
      break;
    case 'echo-encoded-key':
      res.end(`api=${req.url.match(/API=([^&]*)/)[1]}`);
      break;
    case 'echo-formatted-phone':
      res.end(
        `to +91 ${p.slice(0, 5)} ${p.slice(5)}, ${p.slice(0, 5)}-${p.slice(5)}, 91${p}, 0091 ${p}, (${p.slice(0, 5)}) ${p.slice(5)}`,
      );
      break;
    case 'echo-spaced-otp':
      res.end(`code ${o.slice(0, 3)} ${o.slice(3)} / ${o.slice(0, 3)}-${o.slice(3)} / ${o}`);
      break;
    case 'echo-header':
      res.setHeader('x-request-id', `req-${q.API}`);
      res.setHeader('location', `/redirected?API=${q.API}`);
      res.statusCode = 200;
      res.end('ok');
      break;
    case 'json-key-names':
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ [p]: 'x', status: 'ok' }));
      break;
    case 'error-401':
      res.statusCode = 401;
      res.setHeader('content-type', 'application/json');
      res.setHeader('retry-after', '7');
      res.setHeader('x-ratelimit-remaining', '0');
      res.end(JSON.stringify({ status: 'error', message: `bad key ${q.API}` }));
      break;
    case 'invalid-200':
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ status: 'error', message: 'invalid key' }));
      break;
    case 'html':
      res.setHeader('content-type', 'text/html');
      res.end(`<html>maintenance for ${p}</html>`);
      break;
    case 'redirect':
      res.statusCode = 302;
      res.setHeader('location', '/redirected');
      res.end();
      break;
    case 'truncated-key':
      res.end('x'.repeat(4090) + q.API);
      break;
    case 'echo-full-unicode':
      res.end(
        [...q.API].map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')).join(''),
      );
      break;
    case 'huge':
      res.setHeader('content-type', 'text/plain');
      res.end('A'.repeat(100000));
      break;
    case 'hang':
      break;
    default:
      res.end('ok');
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/V1.php`;

async function run(args, env = {}) {
  const out = mkdtempSync(join(tmpdir(), 'cap-'));
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, [TOOL, ...args, '--out', out], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS: '1',
        ...env,
        NODE_OPTIONS: `--import ${TRIPWIRE}`,
      },
    });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const killer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.on('close', (status) => {
      clearTimeout(killer);
      resolve({ status, stdout, stderr });
    });
  });
  const files = readdirSync(out);
  const file = files[0] ? join(out, files[0]) : null;
  return {
    r,
    file,
    record: file ? JSON.parse(readFileSync(file, 'utf8')) : null,
    text: file ? readFileSync(file, 'utf8') : '',
    all: `${r.stdout}\n${r.stderr}${file ? '\n' + readFileSync(file, 'utf8') : ''}`,
  };
}
const results = [];
const check = (name, ok, extra = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  [' + extra + ']' : ''}`);
};
const E = { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: PHONE, RENFLAIR_BASE_URL: base };
const SEND = ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', L4];
const SEND_INVALID = [
  '--case',
  'invalid-key',
  '--send',
  '--i-own-this-number',
  '--confirm-last4',
  L4,
];

// ===== A. secrets are never accepted on the command line, and are never echoed back
hits = [];
const SECRET = 'SUPER-SECRET-VALUE-1234567890';
for (const [name, args] of [
  ['--api-key VALUE', ['--case', 'valid', '--api-key', SECRET]],
  ['--key=VALUE', ['--case', 'valid', `--key=${SECRET}`]],
  ['--apikey VALUE', ['--apikey', SECRET]],
  ['--token VALUE', ['--token', SECRET]],
  ['--secret=VALUE', [`--secret=${SECRET}`]],
  ['--phone VALUE', ['--phone', PHONE]],
  ['--number=VALUE', [`--number=${PHONE}`]],
  ['--otp VALUE', ['--otp', '123456']],
  ['an unknown flag', ['--verbose']],
  ['unknown flag containing a secret', [`--${SECRET}`]],
  ['unknown flag name containing a secret and equals', [`--${SECRET}=value`]],
  ['an unknown flag with =VALUE', [`--debug=${SECRET}`]],
  ['a bare positional value', [SECRET]],
  ['a duplicate --case', ['--case', 'valid', '--case', 'invalid-key']],
  ['--case with no value', ['--case']],
]) {
  const { r, file } = await run(args, E);
  check(`refuses: ${name}`, r.status === 2 && /REFUSED/.test(r.stderr) && !file);
  if (/--(api-key|key=|apikey|token|secret=|phone|number=|otp)/.test(name))
    check(`  ...with the explanation about shell history: ${name}`, /shell history/.test(r.stderr));
  check(
    `  ...and does not echo the value: ${name}`,
    !`${r.stdout}${r.stderr}`.includes(SECRET) && !`${r.stdout}${r.stderr}`.includes(KEY),
  );
}
check('argument refusals made no request', hits.length === 0, `${hits.length} hits`);

// ===== B. input refusals: nothing may be sent
hits = [];
const refusals = [
  ['no phone', SEND, { RENFLAIR_API_KEY: KEY, RENFLAIR_BASE_URL: base }],
  ['phone with +91', SEND, { ...E, RENFLAIR_TEST_PHONE: `+91${PHONE}` }],
  [
    'phone with a leading 4 (not a mobile number in any mode)',
    SEND,
    { ...E, RENFLAIR_TEST_PHONE: '4000000001' },
  ],
  // the leading-5 allowance exists ONLY for a verified loopback destination
  [
    'leading-5 number in real mode (switch off, official host)',
    SEND,
    { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: PHONE, ...OFF },
  ],
  [
    'leading-5 number with the switch on but the official host as destination',
    SEND,
    { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: PHONE },
  ],
  [
    'leading-5 number, switch on, external host',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'http://evil.example/V1.php' },
  ],
  [
    'leading-5 number, loopback over https',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'https://127.0.0.1:9/V1.php' },
  ],
  ['leading-5 number, loopback address but the switch is off', SEND, { ...E, ...OFF }],
  [
    'leading-5 number, switch set to "true" instead of exactly 1',
    SEND,
    { ...E, RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS: 'true' },
  ],
  ['leading-5 number, malformed destination URL', SEND, { ...E, RENFLAIR_BASE_URL: 'not a url' }],
  [
    'leading-5 number, host that only starts with 127.0.0.1',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'http://127.0.0.1.evil.example/V1.php' },
  ],
  [
    'leading-5 number, userinfo trick (localhost@evil.example)',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'http://localhost@evil.example/V1.php' },
  ],
  [
    'Renflair documentation example number',
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '3210'],
    { ...E, RENFLAIR_TEST_PHONE: '9876543210' },
  ],
  [
    "Renflair's own support number",
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '1382'],
    { ...E, RENFLAIR_TEST_PHONE: '7797461382' },
  ],
  [
    "Renflair's own support number in real mode",
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '1382'],
    { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: '7797461382', ...OFF },
  ],
  [
    'repeated digits',
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '9999'],
    { ...E, RENFLAIR_TEST_PHONE: '9999999999' },
  ],
  [
    'an ascending run (9801234567)',
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '4567'],
    { ...E, RENFLAIR_TEST_PHONE: '9801234567' },
  ],
  [
    'a descending run (9887654321)',
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '4321'],
    { ...E, RENFLAIR_TEST_PHONE: '9887654321' },
  ],
  ['missing key (valid case)', SEND, { RENFLAIR_TEST_PHONE: PHONE, RENFLAIR_BASE_URL: base }],
  ['short key', SEND, { ...E, RENFLAIR_API_KEY: 'short' }],
  ['unknown case', ['--case', 'bogus', '--send', '--i-own-this-number', '--confirm-last4', L4], E],
  ['--send without --i-own-this-number', ['--case', 'valid', '--send', '--confirm-last4', L4], E],
  ['--send without --confirm-last4', ['--case', 'valid', '--send', '--i-own-this-number'], E],
  [
    '--confirm-last4 for a different number (stale environment)',
    ['--case', 'valid', '--send', '--i-own-this-number', '--confirm-last4', '0000'],
    E,
  ],
  [
    'non-official, non-loopback host',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'https://evil.example/V1.php' },
  ],
  [
    'loopback over https is not the test shortcut',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'https://127.0.0.1:9/V1.php' },
  ],
  [
    'official host, other path',
    SEND,
    { ...E, RENFLAIR_BASE_URL: 'https://whatsapp.renflair.in/other.php' },
  ],
];
for (const [name, args, env] of refusals) {
  const { r, file } = await run(args, env);
  check(
    `refuses: ${name}`,
    r.status === 2 && /REFUSED/.test(r.stderr) && !file,
    `exit ${r.status}`,
  );
}
check('input refusals made no request', hits.length === 0, `${hits.length} hits`);

// ===== B2. the number rule: what is accepted, and where (dry runs make no request)
hits = [];
{
  const loopbackDry = await run(['--case', 'valid'], E);
  check(
    'leading-5 number: accepted by a dry run against the verified loopback test server',
    loopbackDry.r.status === 0 && /DRY RUN/.test(loopbackDry.r.stdout) && !loopbackDry.file,
    `exit ${loopbackDry.r.status}`,
  );
  const real = throwawayMobileNumber();
  for (const [label, env] of [
    [
      'real mode (switch off, official host)',
      { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: real, ...OFF },
    ],
    ['switch on with the official host', { RENFLAIR_API_KEY: KEY, RENFLAIR_TEST_PHONE: real }],
    ['loopback test server', { ...E, RENFLAIR_TEST_PHONE: real }],
  ]) {
    const dry = await run(['--case', 'valid'], env);
    check(
      `6-9 mobile-format number still accepted (dry run): ${label}`,
      dry.r.status === 0 &&
        /DRY RUN/.test(dry.r.stdout) &&
        !dry.file &&
        !dry.r.stdout.includes(real),
      `exit ${dry.r.status}`,
    );
  }
  const officialDry = await run(['--case', 'valid'], {
    RENFLAIR_API_KEY: KEY,
    RENFLAIR_TEST_PHONE: real,
    ...OFF,
  });
  check(
    'real mode still targets the official host only',
    /official host=true/.test(officialDry.r.stdout),
  );
}
check('number-rule dry runs made no request', hits.length === 0, `${hits.length} hits`);

// ===== C. dry run
hits = [];
{
  const { r, file } = await run(['--case', 'valid'], E);
  check(
    'dry run: exits 0, no request, no file, shows the destination ending and the exact flags to send',
    r.status === 0 &&
      !file &&
      hits.length === 0 &&
      r.stdout.includes(`ending ${L4}`) &&
      r.stdout.includes(`--confirm-last4 ${L4}`),
  );
  check(
    'dry run: never prints the key or the full number',
    !r.stdout.includes(KEY) && !r.stdout.includes(ENC) && !r.stdout.includes(PHONE),
  );
}

// ===== D. valid case, with redaction against every echo shape
behaviour = 'json-ok';
hits = [];
{
  const { file, record, all } = await run(SEND, E);
  const sentOtp = new URL(hits[0] ?? '/x', 'http://x').searchParams.get('OTP') ?? '000000';
  check(
    'valid case: exactly one GET with API, PHONE, OTP, COUNTRY in that order',
    hits.length === 1 &&
      /^\/V1\.php\?API=.+&PHONE=\d{10}&OTP=\d{6}&COUNTRY=91$/.test(hits[0] ?? ''),
    (hits[0] ?? '').replace(ENC, '[KEY]'),
  );
  check(
    'valid case: the key arrived intact (URL-encoded on the wire)',
    hits[0]?.includes(`API=${ENC}`),
  );
  check(
    'valid case: status, JSON flag, key types and httpClass recorded',
    record.status === 200 &&
      record.httpClass === '2xx' &&
      record.bodyIsJson === true &&
      record.jsonKeys?.status === 'string',
  );
  check(
    'REDACTION: no key (raw or encoded), number or code anywhere in stdout, stderr or the file',
    !all.includes(KEY) && !all.includes(ENC) && !all.includes(PHONE) && !all.includes(sentOtp),
  );
  check(
    'REDACTION: placeholders present',
    /\[KEY\]/.test(record.body) && /\[PHONE\]/.test(record.body) && /\[OTP\]/.test(record.body),
  );
  check('the request URL is never stored or printed', !/V1\.php\?/.test(all) && !('url' in record));
  check('file is mode 0600', (statSync(file).mode & 0o777) === 0o600);
  check(
    'LABELLING: evidence=observed, intent states success-sample, version 2',
    record.evidence === 'observed' && /^success-sample/.test(record.intent) && record.version === 2,
  );
  check(
    'LABELLING: the file says it does not classify success/error and is not the contract',
    /does not classify/.test(record.disclaimer) &&
      /not Renflair's written contract/.test(record.disclaimer),
  );
  check(
    'LABELLING: ownerReport asks the owner for arrival, timing, message text and expiry (all null, no secrets requested)',
    [
      'messageArrivedOnWhatsApp',
      'secondsUntilItArrived',
      'messageTextAsReceived',
      'messageStatesAnExpiry',
    ].every((k) => k in record.ownerReport && record.ownerReport[k] === null),
  );
}
for (const [mode, label, bad] of [
  [
    'echo-url',
    'a reply that echoes the FULL request URL (path and absolute)',
    (t) => /API=(?!\[KEY\])/.test(t) || t.includes(ENC) || /OTP=\d/.test(t) || t.includes(PHONE),
  ],
  [
    'echo-odd-encoding',
    'a reply echoing the key in an encoding NOT on the explicit list (lower-cased percent-encoding) inside API=…',
    (t) =>
      /API=(?!\[KEY\])/.test(t) || t.toLowerCase().includes(ENC.toLowerCase()) || t.includes(PHONE),
  ],
  [
    'echo-encoded-key',
    'a reply that echoes the URL-ENCODED key',
    (t) => t.includes(ENC) || t.includes(KEY),
  ],
  [
    'echo-formatted-phone',
    'a reply with the number grouped, hyphenated or prefixed ("+91 XXXXX XXXXX", "XXXXX-XXXXX", "0091 …", "(XXXXX) XXXXX")',
    (t) =>
      new RegExp(
        `${PHONE.slice(0, 4)}[\\s.\\-()]*${PHONE.slice(4, 6)}[\\s.\\-()]*${PHONE.slice(6)}|${PHONE.slice(0, 5)}[\\s.\\-()]*${PHONE.slice(5)}`,
      ).test(t),
  ],
  [
    'echo-spaced-otp',
    'a reply with the code spaced or hyphenated ("123 456", "123-456")',
    (t, otp) => new RegExp(`${otp.slice(0, 3)}[\\s-]?${otp.slice(3)}`).test(t),
  ],
  [
    'echo-header',
    'secrets echoed in response HEADERS (x-request-id, location)',
    (t) => t.includes(ENC) || t.includes(KEY),
  ],
  ['json-key-names', 'the number used as a JSON KEY name', (t) => t.includes(PHONE)],
]) {
  behaviour = mode;
  hits = [];
  const { record, all } = await run(SEND, E);
  const otp = new URL(hits[0] ?? '/x', 'http://x').searchParams.get('OTP') ?? '000000';
  check(`REDACTION: ${label}`, !!record && !bad(all, otp) && !all.includes(otp), mode);
}

// ===== E. invalid-key case
behaviour = 'error-401';
hits = [];
{
  const { record, all } = await run(SEND_INVALID, {
    RENFLAIR_TEST_PHONE: PHONE,
    RENFLAIR_BASE_URL: base,
  });
  check(
    'invalid-key: works without RENFLAIR_API_KEY and sends the fixed invalid key',
    hits.length === 1 &&
      new URL(hits[0], 'http://x').searchParams.get('API') ===
        'INVALID-KEY-FOR-RESPONSE-CAPTURE-ONLY',
  );
  check(
    'invalid-key: 401, retry-after and rate-limit headers recorded; intent states error-sample',
    record.status === 401 &&
      record.headers['retry-after'] === '7' &&
      record.headers['x-ratelimit-remaining'] === '0' &&
      /^error-sample/.test(record.intent),
  );
  check('invalid-key: no number leaked', !all.includes(PHONE));
}
{
  hits = [];
  await run(SEND_INVALID, E);
  check('invalid-key: a real key in the environment is NOT sent', !(hits[0] ?? '').includes(ENC));
}
behaviour = 'invalid-200';
{
  const { record } = await run(SEND_INVALID, {
    RENFLAIR_TEST_PHONE: PHONE,
    RENFLAIR_BASE_URL: base,
  });
  check(
    'invalid-key answered HTTP 200: recorded WITH a note that the body, not the status, carries the error',
    record.httpClass === '2xx' && record.notes?.some((n) => /BODY, not the status/.test(n)),
  );
}
behaviour = 'error-401';
{
  const { record } = await run(SEND, E);
  check(
    'valid key answered non-2xx: recorded WITH a note to check key, balance and number',
    record.httpClass === '4xx' && record.notes?.some((n) => /check the key/i.test(n)),
  );
}

// ===== F. other reply shapes and failures
behaviour = 'html';
{
  const { record, all } = await run(SEND, E);
  check(
    'non-JSON reply: captured as text, bodyIsJson=false, number redacted',
    record.bodyIsJson === false && /maintenance/.test(record.body) && !all.includes(PHONE),
  );
}
behaviour = 'redirect';
hits = [];
{
  const { record } = await run(SEND, E);
  check(
    'redirect: recorded (302 + location + note) and NOT followed',
    record.status === 302 &&
      record.headers.location === '/redirected' &&
      hits.length === 1 &&
      record.notes?.some((n) => /NOT followed/.test(n)),
  );
}
behaviour = 'huge';
{
  const { record } = await run(SEND, E);
  check(
    'oversized reply: body discarded and flagged to avoid partial-secret disclosure',
    record.bodyTruncated === true && record.bodyBytesKept === 0 && record.body === '',
  );
}
behaviour = 'hang';
{
  const t = Date.now();
  const { record } = await run(SEND, { ...E, RENFLAIR_TIMEOUT_MS: '400' });
  check(
    'timeout: AbortError recorded without a hang or URL',
    record.error === 'AbortError' &&
      /no reply within 400 ms/.test(record.errorNote) &&
      Date.now() - t < 8000,
  );
  check(
    'timeout: the file still carries the label and the ownerReport (a lost reply can still have arrived)',
    record.evidence === 'observed' && 'ownerReport' in record,
  );
}
{
  const { record, all } = await run(SEND, { ...E, RENFLAIR_BASE_URL: 'http://127.0.0.1:9/V1.php' });
  check(
    'connection failure: error class only, no key/number/URL',
    !!record.error &&
      !all.includes(KEY) &&
      !all.includes(ENC) &&
      !all.includes(PHONE) &&
      !/127\.0\.0\.1:9/.test(JSON.stringify(record)),
  );
}

// ===== F2. new redaction forms, the loopback switch, key trimming, the self-check, case-specific owner report
for (const [mode, label, bad] of [
  [
    'echo-double-encoded',
    'a DOUBLE-encoded URL (a redirect target holding the whole request)',
    (t) => t.includes(encodeURIComponent(ENC)) || t.includes(ENC) || /OTP%3D\d/.test(t),
  ],
  [
    'echo-json-escaped',
    'the key as a JSON string with PHP-style escaped slashes ("\\/")',
    (t) => t.includes('FAKE') && /0123456789/.test(t),
  ],
  [
    'echo-unicode-escaped',
    'the key with \\uXXXX escapes',
    (t) => /\\u002[bB]|\\u002[fF]|\\u003[dD]/.test(t) && t.includes('0123456789'),
  ],
  [
    'echo-lowercase-percent',
    'the key in LOWER-CASE percent-hex with no API= label',
    (t) => t.toLowerCase().includes(ENC.toLowerCase()),
  ],
]) {
  behaviour = mode;
  hits = [];
  const { record, all } = await run(SEND, E);
  const otp = new URL(hits[0] ?? '/x', 'http://x').searchParams.get('OTP') ?? '000000';
  check(
    `REDACTION: ${label}`,
    !!record &&
      !bad(all) &&
      !all.includes(otp) &&
      !all.includes(PHONE) &&
      /\[KEY\]|\[REQUEST-URL\]/.test(record.body),
    mode,
  );
}
behaviour = 'ok';
hits = [];
{
  const { r, file } = await run(SEND, { ...E, RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS: '' });
  check(
    'LOOPBACK: without RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS=1 a loopback base URL is refused (a stale variable cannot send your real key to a local port)',
    r.status === 2 &&
      /RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS/.test(r.stderr) &&
      !file &&
      hits.length === 0,
  );
}
hits = [];
{
  await run(SEND, { ...E, RENFLAIR_API_KEY: `${KEY}\n` });
  check(
    'KEY TRIMMING: a trailing newline in the environment variable is not sent as part of the key',
    hits.length === 1 && hits[0].includes(`API=${ENC}&PHONE=`) && !/%0A|%0a/.test(hits[0]),
  );
}
behaviour = 'header-name-leak';
hits = [];
{
  const { r, file, all } = await run(SEND, E);
  check(
    'SELF-CHECK: a secret that redaction leaves in place (a header NAME containing the number) makes the tool write NOTHING and exit 3',
    r.status === 3 && !file && hits.length === 1,
  );
  check(
    'SELF-CHECK: the refusal says the request WAS sent, so the owner reports what arrived on the phone',
    /request WAS already sent/.test(r.stderr),
  );
  check(
    'SELF-CHECK: nothing secret reached stdout or stderr',
    !all.includes(PHONE) && !all.includes(KEY) && !all.includes(ENC),
  );
}
behaviour = 'json-ok';
{
  const ok = await run(SEND, E);
  const bad = await run(SEND_INVALID, { RENFLAIR_TEST_PHONE: PHONE, RENFLAIR_BASE_URL: base });
  check(
    'OWNER REPORT (success sample): asks arrival, timing, text as received, expiry wording, notes',
    [
      'messageArrivedOnWhatsApp',
      'secondsUntilItArrived',
      'messageTextAsReceived',
      'messageStatesAnExpiry',
      'anyOtherNotes',
    ].every((k) => ok.record.ownerReport[k] === null) &&
      /^SUCCESS observation/.test(ok.record.ownerReport.instructions),
  );
  check(
    'OWNER REPORT (error sample): asks whether a message arrived and the documented error information; has no text/expiry fields',
    ['messageArrivedOnWhatsApp', 'documentedErrorInformation', 'anyOtherNotes'].every(
      (k) => bad.record.ownerReport[k] === null,
    ) &&
      !('messageTextAsReceived' in bad.record.ownerReport) &&
      /^ERROR observation/.test(bad.record.ownerReport.instructions),
  );
  check(
    'LIMITS: every file states it is one observation, shows at most that Renflair answered (not delivery), and that success never proves error handling',
    [ok.record, bad.record].every(
      (rec) =>
        rec.limits?.length === 3 &&
        /not a guarantee/.test(rec.limits[0]) &&
        /cannot show that WhatsApp delivered/.test(rec.limits[1]) &&
        /never proves/.test(rec.limits[2]),
    ),
  );
  check(
    'SUCCESS vs ERROR are distinguishable in the file itself: different intent, different owner report, same labels',
    ok.record.intent !== bad.record.intent &&
      ok.record.case === 'valid' &&
      bad.record.case === 'invalid-key' &&
      ok.record.evidence === 'observed' &&
      bad.record.evidence === 'observed' &&
      ok.record.revision === 3,
  );
}

behaviour = 'truncated-key';
{
  const { record } = await run(SEND, E);
  check(
    'REDACTION: truncated bodies are withheld rather than retaining a partial secret',
    record.bodyTruncated === true && record.body === '' && record.bodyBytesKept === 0,
  );
}
behaviour = 'echo-full-unicode';
{
  const { record } = await run(SEND, E);
  check(
    'REDACTION: fully unicode-escaped key is removed',
    !!record && !record.body.includes('\\u0046') && /\[KEY\]/.test(record.body),
  );
}

behaviour = 'truncated-key';
{
  const { record, all } = await run(SEND, E);
  check(
    'REDACTION: a key split by the body limit leaves no secret fragment',
    !!record && record.bodyTruncated && record.body === '' && !all.includes(KEY.slice(0, 6)),
  );
}

// ===== G. static review of the tool's own source
const source = readFileSync(TOOL, 'utf8');
check(
  'SOURCE: the key is read only from the environment, never from process.argv',
  /process\.env\.RENFLAIR_API_KEY/.test(source) &&
    !/argv[^;\n]*(key|KEY)/i.test(source.replace(/SECRET_LIKE[^\n]*\n/, '')),
);
check(
  'SOURCE: no console call mentions the key, the URL or the code',
  !source
    .split('\n')
    .some(
      (l) =>
        /console\.(log|error|warn|info)\(/.test(l) &&
        /(\$\{key\}|\$\{url|url\.href|\$\{otp\}|\bkey\b\))/.test(l),
    ),
);
check(
  'SOURCE: only the documented environment variables are read',
  [...source.matchAll(/process\.env\.([A-Z_]+)/g)].every((m) =>
    [
      'RENFLAIR_API_KEY',
      'RENFLAIR_TEST_PHONE',
      'RENFLAIR_BASE_URL',
      'RENFLAIR_TIMEOUT_MS',
      'RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS',
    ].includes(m[1]),
  ),
);
check(
  'SOURCE: GET only, redirects not followed, no request body',
  /method: 'GET'/.test(source) &&
    /redirect: 'manual'/.test(source) &&
    !/body:\s*(JSON|\w)/.test(source.split('fetch(')[1]?.split(')')[0] ?? ''),
);

check(
  'SOURCE: a capture is never overwritten (exclusive-create flag) and is written with mode 0600',
  /flag: 'wx'/.test(source) && /mode: 0o600/.test(source),
);
{
  // the harness's own tripwire: a child told to fetch a real host MUST die with exit 97, and a test cannot override NODE_OPTIONS
  const { spawnSync } = await import('node:child_process');
  const probe = spawnSync(
    process.execPath,
    ['-e', "fetch('https://example.invalid/x').then(() => console.log('NOT BLOCKED'))"],
    { env: { PATH: process.env.PATH, NODE_OPTIONS: `--import ${TRIPWIRE}` }, encoding: 'utf8' },
  );
  check(
    'HARNESS: the network tripwire kills a child that tries a non-loopback request (exit 97)',
    probe.status === 97 && !/NOT BLOCKED/.test(probe.stdout),
  );
  const harness = readFileSync(new URL(import.meta.url), 'utf8');
  check(
    'HARNESS: NODE_OPTIONS is set AFTER the per-test environment, so no test can disable the tripwire',
    /\.\.\.env,\s+NODE_OPTIONS: `--import \$\{TRIPWIRE\}`/.test(harness),
  );
}

server.closeAllConnections?.();
server.close();
const failed = results.filter((x) => !x).length;
console.log(`\n${results.length - failed}/${results.length} capture-tool checks passed`);
process.exit(failed ? 1 : 0);
