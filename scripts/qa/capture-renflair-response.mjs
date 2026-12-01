#!/usr/bin/env node
// OWNER-RUN contract capture for the Renflair WhatsApp OTP API (version 2). The assistant does not run this and never sees your key.
//
// PURPOSE: record what Renflair REALLY replies, as OBSERVED evidence, so the adapter's success/error validation can be built from facts.
// The output file has your API key, your phone number and the one-time code replaced by [KEY], [PHONE], [OTP]. Paste its contents back.
// It is observed evidence from ONE real request. It is NOT Renflair's written contract, it does NOT classify the reply as success or
// error, and it cannot show whether WhatsApp delivered the message: you report that yourself in the "ownerReport" part of the file.
//
// SECRETS: the API key is read ONLY from the environment (RENFLAIR_API_KEY). The tool REFUSES any argument that could carry a secret,
// because command-line arguments end up in your shell history and in the process list.
//
//   1) DRY RUN (default; no request is made; shows which number would be used):
//        RENFLAIR_API_KEY=... RENFLAIR_TEST_PHONE=<your own 10-digit mobile> node capture-renflair-response.mjs --case valid
//   2) SEND (one real request; one real WhatsApp message to YOUR number, about 0.12 rupees). Retype the last four digits the dry run showed:
//        RENFLAIR_API_KEY=... RENFLAIR_TEST_PHONE=<your number> node capture-renflair-response.mjs --case valid --send --i-own-this-number --confirm-last4 NNNN
//   3) ERROR SAMPLE (deliberately invalid key, needs no real key; no real message expected):
//        RENFLAIR_TEST_PHONE=<your number> node capture-renflair-response.mjs --case invalid-key --send --i-own-this-number --confirm-last4 NNNN
//
// SAFETY: GET only, official host only (a loopback http URL is accepted solely so the tool can be tested), redirects are NOT followed,
// 10-second timeout, at most 4 KiB of the reply is kept, the request URL and the key are never printed or stored, the file is mode 0600,
// and the file is not written at all if a final self-check still finds a secret in it.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';

const VERSION = 2;
const REVISION = 3;
const OFFICIAL = 'https://whatsapp.renflair.in/V1.php';
const INVALID_KEY = 'INVALID-KEY-FOR-RESPONSE-CAPTURE-ONLY';
const MAX_BODY = 4096;
const refuse = (message) => {
  console.error(`REFUSED: ${message}`);
  process.exit(2);
};

// ---- strict argument parsing: only these arguments exist. Anything else is refused WITHOUT echoing its value (it could be a secret).
const VALUE_FLAGS = new Set(['--case', '--out', '--confirm-last4']);
const BOOL_FLAGS = new Set(['--send', '--i-own-this-number']);
const SECRET_LIKE =
  /^--(api|apikey|api-key|key|token|secret|password|phone|number|mobile|otp|code)(=|$)/i;
const opts = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const token = argv[i];
  const name = token.split('=')[0];
  if (SECRET_LIKE.test(token))
    refuse(
      `${name} is not accepted: secrets and numbers are never passed as arguments (they would stay in your shell history). Use the environment variables named in the header.`,
    );
  if (token.includes('=') && token.startsWith('--'))
    refuse('flag=value is not accepted: write an allowed flag and its value as separate words');
  if (VALUE_FLAGS.has(token)) {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) refuse(`${token} needs a value`);
    if (token in opts) refuse(`${token} was given twice`);
    opts[token] = value;
    i++;
  } else if (BOOL_FLAGS.has(token)) {
    opts[token] = true;
  } else if (token.startsWith('--')) {
    refuse('unknown argument (withheld: it could contain a secret)');
  } else {
    refuse(
      'unexpected value on the command line (withheld: it could be a secret). Secrets go in environment variables only.',
    );
  }
}

const kase = opts['--case'] ?? 'valid';
if (!['valid', 'invalid-key'].includes(kase)) refuse('--case must be valid or invalid-key');
const outDir = opts['--out'] ?? process.cwd();

let base;
try {
  base = new URL(process.env.RENFLAIR_BASE_URL ?? OFFICIAL);
} catch {
  refuse('RENFLAIR_BASE_URL is not a URL');
}
// A loopback test server is accepted ONLY with an explicit switch, so a stale RENFLAIR_BASE_URL can never send your real key to a local port.
const loopback =
  process.env.RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS === '1' &&
  ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) &&
  base.protocol === 'http:';
if (base.href !== new URL(OFFICIAL).href && !loopback)
  refuse(
    'only the official Renflair host is allowed (a loopback test server needs RENFLAIR_ALLOW_LOOPBACK_FOR_TESTS=1 and is for testing the tool only)',
  );

// ---- the number: yours, from the environment, never a documentation example or a support number
const phone = process.env.RENFLAIR_TEST_PHONE ?? '';
// Real use needs a mobile-format number (Indian mobiles start with 6-9). When, and ONLY when, the destination is the verified loopback test
// server (explicit switch, http, loopback host: `loopback` above), a 10-digit number starting with 5 is also accepted: it cannot belong to any
// subscriber, so tests never need a real-looking number. The deny-list below applies in both modes.
const numberRule = loopback ? /^[5-9]\d{9}$/ : /^[6-9]\d{9}$/;
if (!numberRule.test(phone))
  refuse('RENFLAIR_TEST_PHONE must be your own 10-digit Indian mobile number (no +91)');
const PLACEHOLDERS = new Set([
  '9876543210',
  '9876543211',
  '9123456789',
  '9000000000',
  '7797461382',
]); // docs example, common test numbers, Renflair's support number
const ascending = '01234567890123456789',
  descending = '98765432109876543210';
const isRun = (n) => {
  for (let i = 0; i + 7 <= n.length; i++) {
    const s = n.slice(i, i + 7);
    if (ascending.includes(s) || descending.includes(s)) return true;
  }
  return false;
};
if (PLACEHOLDERS.has(phone) || /^(\d)\1{9}$/.test(phone) || isRun(phone))
  refuse(
    'that number looks like a documentation example, a support number or a placeholder (it could belong to a stranger). Use your own mobile number.',
  );

const key = kase === 'valid' ? (process.env.RENFLAIR_API_KEY ?? '').trim() : INVALID_KEY; // trimmed: a stray newline must not become part of the key
if (kase === 'valid' && key.length < 16)
  refuse('RENFLAIR_API_KEY must be set in the environment (at least 16 characters)');

const timeoutMs = Math.min(
  30000,
  Math.max(100, Number(process.env.RENFLAIR_TIMEOUT_MS ?? 10000) || 10000),
);
const otp = String(randomInt(100000, 1000000)); // six digits, like the vendor sample
const url = new URL(base.href);
url.searchParams.set('API', key);
url.searchParams.set('PHONE', phone);
url.searchParams.set('OTP', otp);
url.searchParams.set('COUNTRY', '91');

// ---- redaction: every form a reply could echo a secret in
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const gap = '[\\s.\\-()]*';
const spaced = (digits) => digits.split('').map(escapeRe).join(gap);
const jsonEscaped = JSON.stringify(key).slice(1, -1);
const unicodeEscaped = (upper) =>
  [...key]
    .map((c) => (/[A-Za-z0-9]/.test(c) ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
    .join('')
    .replace(/\\u([0-9a-f]{4})/g, (m, h) => `\\u${upper ? h.toUpperCase() : h}`);
const keyForms = [
  ...new Set([
    key,
    encodeURIComponent(key),
    encodeURI(key),
    new URLSearchParams({ k: key }).toString().slice(2),
    key.replace(/ /g, '+'),
    encodeURIComponent(encodeURIComponent(key)), // a key inside a URL that is itself inside a URL (redirect targets)
    jsonEscaped,
    jsonEscaped.replace(/\//g, '\\/'), // JSON string forms; PHP's json_encode writes "/" as "\/"
    key
      .split('')
      .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
      .join(''),
    key
      .split('')
      .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase())
      .join(''),
    unicodeEscaped(false),
    unicodeEscaped(true), // \uXXXX escapes
  ]),
].filter((k) => k.length >= 4);
// Matching is case-insensitive so lower-case percent-hex (%2b for %2B) is caught too.
const keyRegex = new RegExp(
  keyForms
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join('|'),
  'gi',
);
const urlForms = [
  ...new Set([url.href, url.search, url.pathname + url.search, url.search.slice(1)]),
].filter((u) => u.length > 8);
function redact(text) {
  let out = String(text);
  for (const form of urlForms) out = out.split(form).join('[REQUEST-URL]');
  out = out.replace(keyRegex, '[KEY]');
  out = out.replace(
    /([?&;\s"'])(API|PHONE|OTP|COUNTRY)=([^&\s"'<>]*)/gi,
    (m, pre, name) =>
      `${pre}${name}=[${/^API$/i.test(name) ? 'KEY' : /^PHONE$/i.test(name) ? 'PHONE' : /^OTP$/i.test(name) ? 'OTP' : 'COUNTRY'}]`,
  );
  out = out.replace(
    new RegExp(`(?:\\+?${gap}(?:0{0,2}91)${gap})?${spaced(phone)}`, 'g'),
    '[PHONE]',
  );
  out = out.replace(new RegExp(`(?<!\\d)${spaced(otp)}(?!\\d)`, 'g'), '[OTP]');
  return out;
}
const leaks = (text) => {
  const t = String(text);
  return (
    new RegExp(keyRegex.source, 'i').test(t) ||
    new RegExp(spaced(phone)).test(t) ||
    new RegExp(`(?<!\\d)${spaced(otp)}(?!\\d)`).test(t) ||
    urlForms.some((u) => t.includes(u))
  );
};

// ---- confirm the destination BEFORE anything is sent
const last4 = phone.slice(-4);
const mode = opts['--send'] ? 'SEND' : 'DRY RUN';
console.log(
  `${mode}: case=${kase}; destination is the number in RENFLAIR_TEST_PHONE, ending ${last4}; six-digit code; official host=${base.href === new URL(OFFICIAL).href}`,
);
if (!opts['--send']) {
  console.log(
    `Dry run only: no request was made. To send ONE request, check that the number above ends in the digits of YOUR mobile, then add: --send --i-own-this-number --confirm-last4 ${last4}`,
  );
  process.exit(0);
}
if (!opts['--i-own-this-number'])
  refuse(
    '--send needs --i-own-this-number: this sends one real WhatsApp message to the number you set',
  );
if (opts['--confirm-last4'] !== last4)
  refuse(
    '--send needs --confirm-last4 with the last four digits of the destination number (shown by the dry run). A mismatch means the number in your environment is not the one you meant.',
  );

const record = {
  tool: 'capture-renflair-response',
  version: VERSION,
  revision: REVISION,
  evidence: 'observed',
  disclaimer:
    "OBSERVED evidence from ONE real request. This tool does not classify the reply as success or error, it is not Renflair's written contract, and it cannot show whether WhatsApp delivered the message. Fill in ownerReport yourself.",
  intent:
    kase === 'valid'
      ? 'success-sample: valid key; the owner expects a message to arrive'
      : 'error-sample: deliberately invalid key; no message expected',
  case: kase,
  at: new Date().toISOString(),
  host: base.hostname,
  method: 'GET',
  redirect: 'manual',
};
const started = Date.now();
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), timeoutMs);
try {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'manual',
    signal: controller.signal,
  });
  record.status = response.status;
  record.httpClass = `${Math.floor(response.status / 100)}xx`;
  record.statusText = redact(response.statusText);
  record.headers = {};
  for (const name of [
    'content-type',
    'content-length',
    'retry-after',
    'cache-control',
    'date',
    'server',
    'location',
  ]) {
    const value = response.headers.get(name);
    if (value !== null) record.headers[name] = redact(value);
  }
  for (const [name, value] of response.headers)
    if (/ratelimit|rate-limit|x-request-id/i.test(name)) record.headers[name] = redact(value);
  const reader = response.body?.getReader();
  const chunks = [];
  let total = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    chunks.push(value);
    if (total > MAX_BODY) {
      await reader.cancel().catch(() => undefined);
      record.bodyTruncated = true;
      break;
    }
  }
  clearTimeout(timer);
  // A truncated body may cut through a secret and defeat full-secret redaction. Keep no body in that case.
  const bytes = record.bodyTruncated
    ? Buffer.alloc(0)
    : Buffer.concat(chunks.map((c) => Buffer.from(c)));
  const raw = bytes.toString('utf8');
  record.bodyBytesKept = bytes.length;
  record.body = redact(raw);
  try {
    const parsed = JSON.parse(raw);
    record.bodyIsJson = true;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      record.jsonKeys = Object.fromEntries(
        Object.entries(parsed).map(([k, v]) => [
          redact(k),
          v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v,
        ]),
      );
    }
  } catch {
    record.bodyIsJson = false;
  }
  record.notes = [];
  if (kase === 'invalid-key' && record.httpClass === '2xx')
    record.notes.push(
      'The deliberately invalid key got an HTTP 2xx. If the body reports the error, the BODY, not the status, is what separates success from failure for this API.',
    );
  if (kase === 'valid' && record.httpClass !== '2xx')
    record.notes.push(
      `The valid key got HTTP ${record.status}: check the key, the account balance and the number before relying on this sample.`,
    );
  if (record.httpClass === '3xx') record.notes.push('A redirect was received and NOT followed.');
} catch (error) {
  record.error =
    error instanceof Error && error.name === 'AbortError' ? 'AbortError' : 'RequestError';
  record.errorNote =
    record.error === 'AbortError'
      ? `no reply within ${timeoutMs} ms`
      : 'the request failed before a reply (details withheld: they can contain the URL)';
} finally {
  clearTimeout(timer);
}
record.durationMs = Date.now() - started;
record.limits = [
  "This is ONE observation, not a guarantee and not Renflair's written contract.",
  'It can show at most that Renflair answered the request; it cannot show that WhatsApp delivered a message.',
  'It does not classify the reply as success or error. A success sample never proves how errors look, and an error sample never proves what success looks like.',
];
record.ownerReport =
  kase === 'valid'
    ? {
        instructions:
          'SUCCESS observation. Fill these in yourself before pasting the file back. Do NOT write the code, your number or your key.',
        messageArrivedOnWhatsApp: null,
        secondsUntilItArrived: null,
        messageTextAsReceived: null,
        messageStatesAnExpiry: null,
        anyOtherNotes: null,
      }
    : {
        instructions:
          'ERROR observation. Fill these in yourself before pasting the file back. Do NOT write the code, your number or your key.',
        messageArrivedOnWhatsApp: null,
        documentedErrorInformation: null,
        anyOtherNotes: null,
      };

const output = JSON.stringify(record, null, 2) + '\n';
// The self-check looks only at what came from the reply (a random code could by chance match digits in our own timestamp).
const fromReply = JSON.stringify({
  s: record.statusText,
  h: record.headers,
  b: record.body,
  k: record.jsonKeys,
  e: record.errorNote,
});
if (leaks(fromReply)) {
  console.error(
    'REFUSED: the final self-check found a secret that redaction did not remove, so NOTHING was written. The request WAS already sent, so a WhatsApp message may have arrived: note what you saw on your phone and tell the engineer. Do not paste the reply anywhere.',
  );
  process.exit(3);
}
const file = join(outDir, `renflair-capture-${kase}-${record.at.replace(/[:.]/g, '-')}.json`);
writeFileSync(file, output, { mode: 0o600, flag: 'wx' }); // 'wx': never overwrite an earlier capture
chmodSync(file, 0o600);
console.log(
  JSON.stringify({
    file,
    status: record.status ?? null,
    httpClass: record.httpClass ?? null,
    bodyIsJson: record.bodyIsJson ?? null,
    error: record.error ?? null,
  }),
);
console.log(
  'Saved (observed evidence only). Open the file, fill in the ownerReport section, then paste its contents back. It has [KEY], [PHONE] and [OTP] in place of your secrets; do not paste your key.',
);
