import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIELDS,
  PROPERTY_PROFILE_ENABLED,
  serverErrors,
  validate,
  valuesFrom,
  type FormValues,
} from './propertyProfile';

const filled: FormValues = {
  displayName: '',
  addressLine1: '  12,  Test Lane ',
  addressLine2: '',
  city: 'Pune',
  state: 'Maharashtra',
  pinCode: '411 001',
  contactPhone: '(020) 5555-0100',
};

test('the screen is off unless a build switches it on', () => {
  assert.equal(PROPERTY_PROFILE_ENABLED, false);
});

test('a good form becomes the whole profile, cleaned the way the API cleans it', () => {
  assert.deepEqual(validate(filled), {
    errors: {},
    input: {
      displayName: null,
      addressLine1: '12, Test Lane',
      addressLine2: null,
      city: 'Pune',
      state: 'Maharashtra',
      pinCode: '411001',
      contactPhone: '02055550100',
    },
  });
});

test('every required field is named when empty, and optional ones are not', () => {
  const empty = Object.fromEntries(FIELDS.map((f) => [f, ''])) as FormValues;
  assert.deepEqual(Object.keys(validate(empty).errors), [
    'addressLine1',
    'city',
    'state',
    'pinCode',
    'contactPhone',
  ]);
});

test('bad lengths, PIN codes, phone numbers and hidden characters are refused', () => {
  const bad: Array<[keyof FormValues, string]> = [
    ['addressLine1', '12'],
    ['city', 'P'],
    ['state', '--'],
    ['displayName', 'x'.repeat(101)],
    ['pinCode', '011001'],
    ['pinCode', '41100'],
    ['contactPhone', '12345'],
    ['contactPhone', '0000000000'],
    ['city', 'Pu\u202Ene'],
  ];
  for (const [field, value] of bad)
    assert.deepEqual(
      Object.keys(validate({ ...filled, [field]: value }).errors),
      [field],
      `${field}: ${JSON.stringify(value)}`,
    );
});

test('length is counted in characters, as the API counts it', () => {
  assert.deepEqual(validate({ ...filled, displayName: '𝐀'.repeat(100) }).errors, {});
});

test('the API refusals land on their fields, and unknown ones are left out', () => {
  assert.deepEqual(
    Object.keys(
      serverErrors([
        { field: 'pinCode', code: 'INVALID_PIN_CODE' },
        { field: 'organizationId', code: 'UNKNOWN_FIELD' },
      ]),
    ),
    ['pinCode'],
  );
  assert.deepEqual(serverErrors(undefined), {});
});

test('a property without a profile starts with an empty form', () => {
  const values = valuesFrom({
    propertyId: 'p',
    propertyName: 'Test',
    complete: false,
    profile: null,
  });
  assert.deepEqual(Object.values(values), Array(FIELDS.length).fill(''));
});
