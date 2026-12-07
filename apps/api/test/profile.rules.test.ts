import assert from 'node:assert/strict';
import test from 'node:test';
import {
  completionIssues,
  isMinor,
  photoStatus,
  parseContactsInput,
  parseDetailsInput,
} from '../src/resident-self/profile.rules.js';

const today = new Date('2026-12-07T00:00:00Z');
const adult = new Date('2000-01-01T00:00:00Z');
const minor = new Date('2009-06-01T00:00:00Z');
const base = {
  addressLine1: '12 MG Road',
  city: 'Pune',
  district: 'Pune',
  state: 'Maharashtra',
  pinCode: '411004',
};
const codes = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return (e as { response: { issues: { field: string; code: string }[] } }).response.issues.map(
      (i) => `${i.field}:${i.code}`,
    );
  }
  return [];
};

test('details: country defaults to India only on submission; students need institution, course and year', () => {
  const ok = parseDetailsInput({
    ...base,
    occupation: 'STUDENT',
    institution: 'COEP',
    course: 'B.Tech',
    academicYear: 'Second',
  });
  assert.equal(ok.country, 'India');
  assert.equal(ok.addressLine2, null);
  assert.deepEqual(
    codes(() => parseDetailsInput({ ...base, occupation: 'STUDENT' })),
    ['institution:REQUIRED', 'course:REQUIRED', 'academicYear:REQUIRED'],
  );
});

test('details: professionals need an employer, designation is optional, other needs nothing, mixed fields are refused', () => {
  assert.equal(
    parseDetailsInput({ ...base, occupation: 'WORKING', employer: 'Acme Ltd' }).designation,
    null,
  );
  assert.deepEqual(
    codes(() => parseDetailsInput({ ...base, occupation: 'WORKING' })),
    ['employer:REQUIRED'],
  );
  assert.equal(parseDetailsInput({ ...base, occupation: 'OTHER' }).institution, null);
  assert.deepEqual(
    codes(() => parseDetailsInput({ ...base, occupation: 'OTHER', employer: 'Acme' })),
    ['employer:NOT_APPLICABLE'],
  );
  assert.deepEqual(
    codes(() =>
      parseDetailsInput({ ...base, occupation: 'WORKING', employer: 'Acme', course: 'x1' }),
    ),
    ['course:NOT_APPLICABLE'],
  );
});

test('details: PIN, unknown fields, control characters and oversize values are refused', () => {
  for (const pinCode of ['41100', '0411004', 'abcdef', 411004])
    assert.ok(
      codes(() => parseDetailsInput({ ...base, pinCode, occupation: 'OTHER' })).includes(
        'pinCode:INVALID',
      ),
    );
  assert.ok(
    codes(() => parseDetailsInput({ ...base, occupation: 'OTHER', aadhaar: '1' })).includes(
      'aadhaar:UNKNOWN_FIELD',
    ),
  );
  assert.ok(
    codes(() =>
      parseDetailsInput({ ...base, addressLine1: 'a\u0000b c', occupation: 'OTHER' }),
    ).includes('addressLine1:INVALID'),
  );
  assert.ok(
    codes(() => parseDetailsInput({ ...base, city: 'x'.repeat(81), occupation: 'OTHER' })).includes(
      'city:TOO_LONG',
    ),
  );
});

const ctx = (over: Partial<Parameters<typeof parseContactsInput>[1]> = {}) => ({
  residentPhone: '+919800000001',
  dateOfBirth: adult,
  onFile: { name: null, phone: null, relation: null },
  today,
  ...over,
});
const mum = { name: 'Sunita Patil', relation: 'Mother', phone: '98 7654 3210' };

test('contacts: an adult may give only an emergency contact; the number is normalised', () => {
  const r = parseContactsInput({ emergency: mum }, ctx());
  assert.equal(r.guardian, null);
  assert.equal(r.emergency?.phone, '+919876543210');
});

test('contacts: a minor must name a guardian; guardian can also be the emergency contact', () => {
  assert.deepEqual(
    codes(() => parseContactsInput({ emergency: mum }, ctx({ dateOfBirth: minor }))),
    ['guardian:GUARDIAN_REQUIRED_FOR_MINOR'],
  );
  const r = parseContactsInput(
    { guardian: mum, sameAsGuardian: true },
    ctx({ dateOfBirth: minor }),
  );
  assert.equal(r.emergency?.name, 'Sunita Patil');
  assert.equal(isMinor(minor, today), true);
});

test("contacts: the resident's own number, a duplicate number and half-filled contacts are caught", () => {
  assert.deepEqual(
    codes(() => parseContactsInput({ emergency: { ...mum, phone: '+91 98000 00001' } }, ctx())),
    ['emergency.phone:CONTACT_IS_SELF'],
  );
  assert.deepEqual(
    codes(() =>
      parseContactsInput({ guardian: mum, emergency: { ...mum, name: 'Other Person' } }, ctx()),
    ),
    ['emergency.phone:CONTACT_DUPLICATE'],
  );
  // The same person typed as both guardian and emergency contact is one person in two roles, not an error.
  const shared = parseContactsInput(
    { guardian: mum, emergency: { ...mum, relation: 'Mother' } },
    ctx(),
  );
  assert.equal(shared.emergency?.phone, shared.guardian?.phone);
  assert.deepEqual(
    codes(() =>
      parseContactsInput({ emergency: { name: 'Sunita Patil', relation: 'Mother' } }, ctx()),
    ),
    ['emergency.phone:REQUIRED'],
  );
  assert.deepEqual(
    codes(() => parseContactsInput({ emergency: { ...mum, phone: '12345' } }, ctx())),
    ['emergency.phone:INVALID'],
  );
  assert.deepEqual(
    codes(() => parseContactsInput({}, ctx())),
    ['emergency:REQUIRED'],
  );
});

test('contacts: a contact management already holds cannot be changed, but a missing relationship can be added', () => {
  const held = { name: 'Sunita Patil', phone: '+919876543210', relation: null };
  assert.equal(
    parseContactsInput({ emergency: mum }, ctx({ onFile: held })).emergency?.relation,
    'Mother',
  );
  assert.deepEqual(
    codes(() =>
      parseContactsInput({ emergency: { ...mum, phone: '9811111111' } }, ctx({ onFile: held })),
    ),
    ['emergency.phone:LOCKED_BY_MANAGEMENT'],
  );
  assert.deepEqual(
    codes(() =>
      parseContactsInput({ emergency: { ...mum, name: 'Someone Else' } }, ctx({ onFile: held })),
    ),
    ['emergency.name:LOCKED_BY_MANAGEMENT'],
  );
});

test('completion: minors need the guardian acknowledgement and a REQUIRED photo policy needs a photo', () => {
  const ready = {
    detailsSubmitted: true,
    contactsSubmitted: true,
    minor: false,
    guardianAcknowledged: false,
    photoPolicy: 'OPTIONAL',
    hasPhoto: false,
    guardianConsentRecorded: false,
  };
  assert.deepEqual(completionIssues(ready), []);
  assert.equal(
    completionIssues({ ...ready, minor: true })[0]?.code,
    'GUARDIAN_ACKNOWLEDGEMENT_REQUIRED',
  );
  assert.equal(completionIssues({ ...ready, photoPolicy: 'REQUIRED' })[0]?.field, 'photo');
  // A minor without management-recorded guardian consent cannot add a photo, so a REQUIRED policy is not demanded of them.
  const minor = { ...ready, minor: true, guardianAcknowledged: true, photoPolicy: 'REQUIRED' };
  assert.deepEqual(completionIssues(minor), []);
  assert.equal(completionIssues({ ...minor, guardianConsentRecorded: true })[0]?.field, 'photo');
  assert.equal(completionIssues({ ...ready, detailsSubmitted: false })[0]?.field, 'details');
  // Storage unreachable: a REQUIRED photograph is not demanded, so the resident is never trapped. Reachable (or unknown) still demands it.
  const required = { ...ready, photoPolicy: 'REQUIRED' };
  assert.deepEqual(completionIssues({ ...required, storageReachable: false }), []);
  assert.equal(completionIssues({ ...required, storageReachable: true })[0]?.field, 'photo');
  assert.equal(completionIssues(required)[0]?.field, 'photo');
  // Details and contacts are still demanded when storage is down.
  assert.equal(
    completionIssues({ ...required, storageReachable: false, detailsSubmitted: false })[0]?.field,
    'details',
  );
});

test('photo status: one rule for the resident dashboard and the owner portal', () => {
  const base = {
    policy: 'REQUIRED',
    hasPhoto: false,
    minor: false,
    guardianConsentRecorded: false,
  };
  assert.equal(photoStatus(base), 'MISSING');
  assert.equal(photoStatus({ ...base, hasPhoto: true }), 'PROVIDED');
  // A policy that does not require a photograph never reports one missing.
  assert.equal(photoStatus({ ...base, policy: 'OPTIONAL' }), 'NOT_REQUIRED');
  assert.equal(photoStatus({ ...base, policy: 'OFF' }), 'NOT_REQUIRED');
  // A minor without management-recorded consent is waiting on the hostel, not on themselves; once recorded it is missing.
  assert.equal(photoStatus({ ...base, minor: true }), 'AWAITING_GUARDIAN_CONSENT');
  assert.equal(photoStatus({ ...base, minor: true, guardianConsentRecorded: true }), 'MISSING');
  // Having a photograph wins, including under a different policy or for a minor.
  assert.equal(photoStatus({ ...base, policy: 'OPTIONAL', hasPhoto: true }), 'PROVIDED');
  assert.equal(photoStatus({ ...base, minor: true, hasPhoto: true }), 'PROVIDED');
});
