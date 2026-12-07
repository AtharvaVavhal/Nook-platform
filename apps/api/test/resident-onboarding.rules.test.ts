import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initialOnboarding,
  nextOnboarding,
  onboardingState,
  ONBOARDING_NOTICE_VERSION,
  parseOnboardingCommand,
} from '../src/resident-self/onboarding.rules.js';

const finish = (version: number) => ({
  action: 'complete' as const,
  version,
  termsVersion: ONBOARDING_NOTICE_VERSION,
  privacyVersion: ONBOARDING_NOTICE_VERSION,
});
test('first login resumes monotonically, reports instead of changing profile, and records versioned consent once', () => {
  const first = initialOnboarding();
  assert.equal(first.completedAt, null);
  assert.throws(() => nextOnboarding(first, finish(0)));
  const welcome = nextOnboarding(first, { action: 'advance', version: 0, step: 1 });
  assert.throws(() => nextOnboarding(welcome, { action: 'advance', version: 1, step: 4 }));
  const reviewed = nextOnboarding(welcome, {
    action: 'review-profile',
    version: 1,
    review: 'REPORTED',
    issue: 'Please check my email.',
  });
  assert.equal(reviewed.step, 2);
  assert.equal(reviewed.profileIssue, 'Please check my email.');
  // The information and contacts screens are reached only by saving them, never by a bare advance.
  assert.throws(() => nextOnboarding(reviewed, { action: 'advance', version: 2, step: 3 }));
  assert.throws(() => nextOnboarding(reviewed, { action: 'contacts-submitted', version: 2 }));
  const info = nextOnboarding(reviewed, { action: 'details-submitted', version: 2 });
  assert.equal(info.step, 3);
  // Saving the information again after moving on changes no progress.
  const contacts = nextOnboarding(info, { action: 'contacts-submitted', version: 3 });
  assert.equal(contacts.step, 4);
  assert.equal(nextOnboarding(contacts, { action: 'details-submitted', version: 4 }), contacts);
  const stay = nextOnboarding(contacts, { action: 'advance', version: 4, step: 5 });
  const finance = nextOnboarding(stay, { action: 'advance', version: 5, step: 6 });
  const now = new Date('2026-12-05T12:00:00Z');
  const done = nextOnboarding(finance, finish(6), now);
  assert.equal(done.step, 7);
  assert.equal(done.completedAt, now);
  assert.equal(done.acknowledgedAt, now);
  assert.equal(done.termsVersion, ONBOARDING_NOTICE_VERSION);
  assert.equal(done.privacyVersion, ONBOARDING_NOTICE_VERSION);
  const retry = nextOnboarding(done, finish(6), new Date('2026-12-06T12:00:00Z'));
  assert.equal(retry, done);
  assert.equal(onboardingState(retry).acknowledgedAt, '2026-12-05T12:00:00.000Z');
  assert.throws(() => nextOnboarding(done, { action: 'advance', version: 7, step: 1 }));
});
test('progress API rejects identity, admission, money and client timestamps, and requires the published notice version', () => {
  for (const extra of [
    'residentId',
    'organizationId',
    'monthlyRent',
    'admissionId',
    'completedAt',
    'acknowledgedAt',
  ])
    assert.throws(() =>
      parseOnboardingCommand({ action: 'advance', version: 0, step: 1, [extra]: 'spoofed' }),
    );
  for (const bad of [
    null,
    [],
    { action: 'advance', version: -1, step: 1 },
    { action: 'advance', version: 0, step: 8 },
    { action: 'advance', version: 0, step: 3 },
    { action: 'details-submitted', version: 0, extra: 1 },
    { action: 'review-profile', version: 1, review: 'REPORTED', issue: '  ' },
    { action: 'review-profile', version: 1, review: 'CONFIRMED', issue: 'hidden' },
    {
      action: 'complete',
      version: 6,
      termsVersion: 'old',
      privacyVersion: ONBOARDING_NOTICE_VERSION,
    },
  ])
    assert.throws(() => parseOnboardingCommand(bad));
  assert.deepEqual(
    parseOnboardingCommand({
      action: 'review-profile',
      version: 1,
      review: 'REPORTED',
      issue: 'My name\nneeds checking.',
    }),
    { action: 'review-profile', version: 1, review: 'REPORTED', issue: 'My name\nneeds checking.' },
  );
});

test('rows saved under the six-screen flow stay valid: step 5 (old finish) is mid-flow, completed rows are untouched', () => {
  // The migration moves completed rows to step 7 and unfinished rows to at most step 1. A completed row never moves again.
  const completed = {
    ...initialOnboarding(),
    step: 7,
    version: 5,
    completedAt: new Date(),
    acknowledgedAt: new Date(),
    termsVersion: ONBOARDING_NOTICE_VERSION,
    privacyVersion: ONBOARDING_NOTICE_VERSION,
  };
  assert.equal(nextOnboarding(completed, finish(5)), completed);
  assert.throws(() => nextOnboarding(completed, { action: 'details-submitted', version: 5 }));
});
