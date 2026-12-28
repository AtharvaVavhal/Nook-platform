import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { parsePropertyProfile } from '../src/property-profile/property-profile.input.js';

const valid = {
  addressLine1: '12 Example Road',
  city: 'Pune',
  state: 'Maharashtra',
  pinCode: '411001',
  contactPhone: '+91 20 0000 1234',
};

const refused = (body: unknown, field: string, code: string) =>
  assert.throws(
    () => parsePropertyProfile(body),
    (error: unknown) => {
      assert.ok(error instanceof BadRequestException);
      assert.deepEqual((error.getResponse() as { details: unknown }).details, [{ field, code }]);
      return true;
    },
  );

test('a complete profile is normalised; optional fields default to null', () => {
  assert.deepEqual(
    parsePropertyProfile({
      ...valid,
      displayName: '  Example   Residency ',
      addressLine2: '   ',
      pinCode: '411 001',
      contactPhone: '(020) 0000-1234',
    }),
    {
      displayName: 'Example Residency',
      addressLine1: '12 Example Road',
      addressLine2: null,
      city: 'Pune',
      state: 'Maharashtra',
      pinCode: '411001',
      contactPhone: '02000001234',
    },
  );
  assert.equal(parsePropertyProfile(valid).contactPhone, '+912000001234');
});

test('address and reception number are required', () => {
  for (const field of Object.keys(valid)) {
    for (const value of [undefined, null, '', '   ']) {
      refused({ ...valid, [field]: value }, field, 'REQUIRED');
    }
  }
});

test('Indian scripts are accepted and counted as characters', () => {
  const profile = parsePropertyProfile({
    ...valid,
    displayName: 'श्री\u200D निवास',
    city: 'पुणे',
    state: 'महाराष्ट्र',
  });
  assert.equal(profile.city, 'पुणे');
  assert.equal(profile.state, 'महाराष्ट्र');
});

test('lengths, types and hidden characters are refused', () => {
  refused({ ...valid, addressLine1: 'abcd' }, 'addressLine1', 'TOO_SHORT');
  refused({ ...valid, addressLine1: 'a'.repeat(121) }, 'addressLine1', 'TOO_LONG');
  refused({ ...valid, city: 'x'.repeat(61) }, 'city', 'TOO_LONG');
  refused({ ...valid, displayName: 'x'.repeat(101) }, 'displayName', 'TOO_LONG');
  refused({ ...valid, city: 42 }, 'city', 'INVALID_STRING');
  refused({ ...valid, addressLine1: '-----' }, 'addressLine1', 'INVALID_VALUE');
  for (const mark of ['\u0000', '\n', '\t', '\u202E', '\u200B', '\u2028', '\u2066', '\uFEFF']) {
    refused({ ...valid, city: `Pu${mark}ne` }, 'city', 'INVALID_CHARACTERS');
  }
});

test('PIN codes and contact numbers', () => {
  for (const pinCode of ['011001', '41100', '4110011', '41100A']) {
    refused({ ...valid, pinCode }, 'pinCode', 'INVALID_PIN_CODE');
  }
  for (const contactPhone of [
    '1234567',
    '1234567890123456',
    '++912000001234',
    '91+2000001234',
    '0000000000',
    '99999 99999',
    'call reception',
  ]) {
    refused({ ...valid, contactPhone }, 'contactPhone', 'INVALID_PHONE');
  }
});

test('unknown fields are refused, including organisation and logo', () => {
  for (const key of ['organizationId', 'propertyId', 'logoObjectKey', 'addresLine2']) {
    refused({ ...valid, [key]: 'x' }, key, 'UNKNOWN_FIELD');
  }
  for (const body of [undefined, null, [], 'text']) {
    assert.throws(() => parsePropertyProfile(body));
  }
});
