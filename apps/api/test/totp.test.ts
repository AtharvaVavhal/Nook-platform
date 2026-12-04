import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  base32Encode,
  decryptSecret,
  deviceToken,
  isKnownDevice,
  encryptSecret,
  hashRecoveryCode,
  matchTotpStep,
  newRecoveryCode,
  totpCode,
} from '../src/platform/totp.js';
import { isOriginAllowed } from '../src/app.setup.js';
import { parsePlatformConfig } from '../src/config.js';

const secret = Buffer.from('12345678901234567890');

test('TOTP matches the RFC 6238 SHA-1 test vectors', () => {
  const vectors: [number, string][] = [
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037'],
    [20000000000, '65353130'],
  ];
  for (const [time, expected] of vectors) {
    assert.equal(totpCode(secret, Math.floor(time / 30), 8), expected, `T=${time}`);
  }
  assert.equal(base32Encode(secret), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
});

test('a code is accepted one step either side and nowhere else', () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 30000);
  for (const offset of [-1, 0, 1]) {
    assert.equal(matchTotpStep(secret, totpCode(secret, step + offset), now), step + offset);
  }
  for (const offset of [-2, 2]) {
    assert.equal(matchTotpStep(secret, totpCode(secret, step + offset), now), null);
  }
  for (const bad of ['', '12345', '1234567', 'abcdef', ' 123456']) {
    assert.equal(matchTotpStep(secret, bad, now), null, bad);
  }
});

test('the stored secret is encrypted, bound to its owner and tamper evident', () => {
  const key = randomBytes(32);
  const stored = encryptSecret(secret, key, 'admin-a');
  assert.ok(!stored.includes(secret.toString('base64url')));
  assert.deepEqual(decryptSecret(stored, key, 'admin-a'), secret);
  assert.throws(() => decryptSecret(stored, key, 'admin-b'));
  assert.throws(() => decryptSecret(stored, randomBytes(32), 'admin-a'));
  assert.throws(() => decryptSecret(`${stored}x`.replace('v1.', 'v2.'), key, 'admin-a'));
});

test('recovery codes are distinct and compared ignoring case and separators', () => {
  const codes = new Set(Array.from({ length: 100 }, newRecoveryCode));
  assert.equal(codes.size, 100);
  const [code] = codes;
  assert.equal(hashRecoveryCode(code!), hashRecoveryCode(code!.toUpperCase().replaceAll('-', ' ')));
});

test('platform configuration is off by default and strict when on', () => {
  const key = randomBytes(32).toString('base64');
  assert.deepEqual(parsePlatformConfig({}, 'production', []), {});
  const on = { PLATFORM_WEB_ORIGIN: 'https://admin.example.test', PLATFORM_MFA_KEY: key };
  assert.equal(
    parsePlatformConfig(on, 'production', []).platformWebOrigin,
    'https://admin.example.test',
  );
  for (const [env, others] of [
    [{ ...on, PLATFORM_MFA_KEY: 'short' }, []],
    [{ ...on, PLATFORM_MFA_KEY: undefined }, []],
    [{ ...on, PLATFORM_WEB_ORIGIN: 'http://admin.example.test' }, []],
    [{ ...on, PLATFORM_WEB_ORIGIN: 'https://admin.example.test/path' }, []],
    [on, ['https://admin.example.test']],
  ] as const) {
    assert.throws(() => parsePlatformConfig(env, 'production', others));
  }
});

test('CORS: only the platform origin reaches platform routes, and it reaches nothing else', () => {
  const config = {
    webOrigin: 'https://app.example.test',
    residentWebOrigin: 'https://resident.example.test',
    platformWebOrigin: 'https://admin.example.test',
  };
  const admin = config.platformWebOrigin;
  assert.equal(isOriginAllowed(config, admin, '/api/v1/platform/auth/me'), true);
  for (const origin of [config.webOrigin, config.residentWebOrigin]) {
    assert.equal(isOriginAllowed(config, origin, '/api/v1/platform/auth/me'), false);
    assert.equal(isOriginAllowed(config, origin, '/api/v1/PLATFORM/sessions'), false);
  }
  for (const path of ['/api/v1/auth/me', '/api/v1/residents', '/api/v1/platformx', '/api/v1/me']) {
    assert.equal(isOriginAllowed(config, admin, path), false, path);
  }
});

test('a device token is bound to the e-mail, the key and its expiry', () => {
  const key = randomBytes(32);
  const token = deviceToken(key, 'a@example.test', 2000);
  assert.equal(isKnownDevice(key, 'a@example.test', token, 1000), true);
  assert.equal(isKnownDevice(key, 'b@example.test', token, 1000), false);
  assert.equal(isKnownDevice(randomBytes(32), 'a@example.test', token, 1000), false);
  assert.equal(isKnownDevice(key, 'a@example.test', token, 2000), false, 'expired');
  assert.equal(isKnownDevice(key, 'a@example.test', token.replace('2000', '9000'), 1000), false);
  for (const bad of [undefined, '', '9000', '9000.x']) {
    assert.equal(isKnownDevice(key, 'a@example.test', bad, 1000), false);
  }
});
