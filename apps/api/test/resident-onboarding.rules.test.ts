import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initialOnboarding,
  nextOnboarding,
  onboardingState,
  ONBOARDING_NOTICE_VERSION,
  parseOnboardingCommand,
} from '../src/resident-self/onboarding.rules.js';
import { RULES_VERSION } from '../src/registration/registration.rules.js';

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
  assert.throws(() => nextOnboarding(welcome, { action: 'advance', version: 1, step: 3 }));
  const reviewed = nextOnboarding(welcome, {
    action: 'review-profile',
    version: 1,
    review: 'REPORTED',
    issue: 'Please check my email.',
  });
  assert.equal(reviewed.step, 2);
  assert.equal(reviewed.profileIssue, 'Please check my email.');
  assert.throws(() => nextOnboarding(reviewed, { action: 'advance', version: 1, step: 3 }));
  const stay = nextOnboarding(reviewed, { action: 'advance', version: 2, step: 3 });
  const finance = nextOnboarding(stay, { action: 'advance', version: 3, step: 4 });
  const now = new Date('2026-12-05T12:00:00Z');
  const done = nextOnboarding(finance, finish(4), now);
  assert.equal(done.completedAt, now);
  assert.equal(done.acknowledgedAt, now);
  assert.equal(done.termsVersion, RULES_VERSION);
  assert.equal(done.privacyVersion, RULES_VERSION);
  const retry = nextOnboarding(done, finish(4), new Date('2026-12-06T12:00:00Z'));
  assert.equal(retry, done);
  assert.equal(onboardingState(retry).acknowledgedAt, '2026-12-05T12:00:00.000Z');
  assert.throws(() => nextOnboarding(done, { action: 'advance', version: 5, step: 1 }));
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
    { action: 'advance', version: 0, step: 5 },
    { action: 'review-profile', version: 1, review: 'REPORTED', issue: '  ' },
    { action: 'review-profile', version: 1, review: 'CONFIRMED', issue: 'hidden' },
    { action: 'complete', version: 4, termsVersion: 'old', privacyVersion: RULES_VERSION },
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
