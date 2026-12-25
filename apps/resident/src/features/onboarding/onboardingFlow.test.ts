import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, errorFromResponse } from '../../api/errors.js';
import type { OnboardingInformation } from '../../api/types.js';
import {
  BLOCKERS,
  describeSaveFailure,
  knownBlockers,
  photoBlocksFinishing,
  STALE_MESSAGE,
} from './onboardingFlow.js';

const fail = (status: number, body: unknown) =>
  describeSaveFailure(errorFromResponse(status, body));
const info = (over: {
  policy?: 'OFF' | 'OPTIONAL' | 'REQUIRED';
  present?: boolean;
  minor?: boolean;
  consent?: boolean;
  details?: boolean;
  contacts?: boolean;
}): OnboardingInformation =>
  ({
    minor: over.minor ?? false,
    details: over.details === false ? null : { city: 'Pune' },
    detailsVerified: false,
    contacts: over.contacts === false ? null : { emergency: null },
    contactOnFile: null,
    contactsVerified: false,
    guardianAcknowledged: false,
    photo: {
      policy: over.policy ?? 'OPTIONAL',
      present: over.present ?? false,
      updatedAt: null,
      guardianConsentRecorded: over.consent ?? false,
    },
    openCorrections: [],
  }) as unknown as OnboardingInformation;

test('409 ONBOARDING_INCOMPLETE for a photo goes to the information screen, with the reason', () => {
  const out = fail(409, {
    code: 'ONBOARDING_INCOMPLETE',
    issues: [{ field: 'photo', code: 'REQUIRED' }],
  });
  assert.equal(out.kind, 'incomplete');
  assert.equal(out.kind === 'incomplete' && out.blocker, 'photo');
  assert.equal(out.kind === 'incomplete' && out.step, 2);
  assert.match(out.message, /needs a photo/);
});

test('409 ONBOARDING_INCOMPLETE routes details and contacts to their own screens, details first', () => {
  const both = fail(409, {
    code: 'ONBOARDING_INCOMPLETE',
    issues: [
      { field: 'contacts', code: 'REQUIRED' },
      { field: 'details', code: 'REQUIRED' },
    ],
  });
  assert.equal(both.kind === 'incomplete' && both.step, 2);
  const contacts = fail(409, {
    code: 'ONBOARDING_INCOMPLETE',
    issues: [{ field: 'contacts', code: 'REQUIRED' }],
  });
  assert.equal(contacts.kind === 'incomplete' && contacts.step, 3);
  assert.match(contacts.message, /emergency contact/);
});

test('409 ONBOARDING_INCOMPLETE for the guardian tick stays on the rules screen', () => {
  const out = fail(409, {
    code: 'ONBOARDING_INCOMPLETE',
    issues: [{ field: 'guardianAcknowledged', code: 'GUARDIAN_ACKNOWLEDGEMENT_REQUIRED' }],
  });
  assert.equal(out.kind === 'incomplete' && out.step, 6);
});

test('an incomplete refusal with no reason we know reloads instead of guessing', () => {
  assert.equal(fail(409, { code: 'ONBOARDING_INCOMPLETE' }).kind, 'stale');
  assert.equal(fail(409, { code: 'ONBOARDING_INCOMPLETE' }).message, STALE_MESSAGE);
});

test('409 ONBOARDING_CHANGED is a stale version: reload and say so', () => {
  const out = fail(409, { code: 'ONBOARDING_CHANGED' });
  assert.equal(out.kind, 'stale');
  assert.equal(out.message, STALE_MESSAGE);
});

test('each other confirmed answer gets its own explanation', () => {
  assert.match(fail(409, { code: 'NOTICE_VERSION_CHANGED' }).message, /rules were updated/);
  assert.match(fail(409, { code: 'ADMISSION_REQUIRED' }).message, /contact your hostel/);
  assert.match(fail(403, { code: 'HOSTEL_SERVICE_RESTRICTED' }).message, /paused/);
  assert.match(describeSaveFailure(new ApiError('network', 0)).message, /internet connection/);
  assert.equal(fail(503, { code: 'UNAVAILABLE' }).kind, 'busy');
  assert.equal(fail(429, {}).kind, 'busy');
  assert.equal(fail(500, {}).kind, 'other');
});

test('a photo blocks finishing only when required, missing and possible', () => {
  assert.equal(photoBlocksFinishing(info({ policy: 'REQUIRED' })), true);
  assert.equal(photoBlocksFinishing(info({ policy: 'REQUIRED', present: true })), false);
  assert.equal(photoBlocksFinishing(info({ policy: 'OPTIONAL' })), false);
  assert.equal(photoBlocksFinishing(info({ policy: 'OFF' })), false);
  // A minor cannot add one until a guardian's consent is recorded, so it cannot block them yet.
  assert.equal(photoBlocksFinishing(info({ policy: 'REQUIRED', minor: true })), false);
  assert.equal(
    photoBlocksFinishing(info({ policy: 'REQUIRED', minor: true, consent: true })),
    true,
  );
});

test('known blockers list what is missing, in fixing order', () => {
  assert.deepEqual(knownBlockers(info({ policy: 'REQUIRED' })), ['photo']);
  assert.deepEqual(knownBlockers(info({ details: false, contacts: false, policy: 'REQUIRED' })), [
    'details',
    'contacts',
    'photo',
  ]);
  assert.deepEqual(knownBlockers(info({})), []);
  for (const b of Object.values(BLOCKERS)) assert.ok(b.step >= 2 && b.step <= 6);
});
