import assert from 'node:assert/strict';
import test from 'node:test';
import { issueText, summaryOf, summaryTitle, targetFor } from './issueMessages.js';

/** Every code apps/api/src/resident-self/profile.rules.ts can send. A new server code must be worded here. */
const SERVER_CODES = [
  'REQUIRED',
  'INVALID',
  'TOO_LONG',
  'NOT_APPLICABLE',
  'UNKNOWN_FIELD',
  'CONTACT_IS_SELF',
  'CONTACT_DUPLICATE',
  'GUARDIAN_REQUIRED_FOR_MINOR',
  'LOCKED_BY_MANAGEMENT',
];
const FIELDS = [
  'addressLine1',
  'city',
  'district',
  'state',
  'pinCode',
  'occupation',
  'institution',
  'course',
  'academicYear',
  'employer',
  'guardian',
  'emergency',
  'emergency.name',
  'emergency.relation',
  'emergency.phone',
  'guardian.phone',
  'extra.phone',
];

test('every server code has a specific message for every field, never the generic fallback', () => {
  for (const code of SERVER_CODES)
    for (const field of FIELDS) {
      const text = issueText(field, code);
      assert.ok(text.length > 10, `${field}/${code}`);
      assert.notEqual(text, 'Please check this.', `${field}/${code}`);
      assert.doesNotMatch(text, /^This is needed\.$/, `${field}/${code}`);
    }
});

test('messages say what to do and name the field', () => {
  assert.equal(issueText('city', 'REQUIRED'), 'Enter your city.');
  assert.equal(issueText('pinCode', 'REQUIRED'), 'Enter your 6-digit PIN code.');
  assert.match(issueText('pinCode', 'INVALID'), /6 digits/);
  assert.match(issueText('emergency', 'REQUIRED'), /emergency contact/);
  assert.match(issueText('emergency.phone', 'INVALID'), /10-digit mobile number/);
  assert.match(issueText('emergency.phone', 'CONTACT_IS_SELF'), /your own number/);
  assert.match(issueText('occupation', 'REQUIRED'), /student, working/);
  assert.match(issueText('employer', 'REQUIRED'), /company or organisation/);
  assert.match(issueText('academicYear', 'REQUIRED'), /year of study/);
});

test('an unknown code still gets safe wording', () => {
  assert.equal(issueText('city', 'SOMETHING_NEW'), 'Please check this.');
});

test('each message points at the input that fixes it', () => {
  assert.equal(targetFor('city'), 'i-city');
  assert.equal(targetFor('occupation'), 'i-occupation');
  assert.equal(targetFor('emergency'), 'c-emergency-name');
  assert.equal(targetFor('guardian'), 'c-guardian-name');
  assert.equal(targetFor('emergency.phone'), 'c-emergency-phone');
  assert.equal(targetFor('extra.relation'), 'c-extra-relation');
});

test('the summary keeps server order and shows one message per field', () => {
  const items = summaryOf([
    { field: 'emergency.phone', code: 'CONTACT_IS_SELF' },
    { field: 'guardian.phone', code: 'CONTACT_IS_SELF' },
    { field: 'emergency.phone', code: 'CONTACT_DUPLICATE' },
  ]);
  assert.deepEqual(
    items.map((i) => i.field),
    ['emergency.phone', 'guardian.phone'],
  );
  assert.match(items[0]!.message, /your own number/);
  assert.equal(summaryTitle(1), '1 thing needs your attention');
  assert.equal(summaryTitle(6), '6 things need your attention');
});
