import assert from 'node:assert/strict';
import test from 'node:test';
import { completionPercent, onboardingStatus } from '../src/resident/onboarding-tracker.rules.js';

test('onboarding status: not applicable, not started, in progress, completed', () => {
  assert.equal(onboardingStatus(false, null), 'NOT_APPLICABLE');
  // Ineligible stays not applicable even if an onboarding row exists.
  assert.equal(onboardingStatus(false, { completedAt: new Date() }), 'NOT_APPLICABLE');
  assert.equal(onboardingStatus(true, null), 'NOT_STARTED');
  assert.equal(onboardingStatus(true, { completedAt: null }), 'IN_PROGRESS');
  assert.equal(
    onboardingStatus(true, { completedAt: new Date('2026-12-20T10:00:00Z') }),
    'COMPLETED',
  );
});

test('completion percentage: one decimal, never NaN', () => {
  assert.equal(completionPercent(8, 45), 17.8);
  assert.equal(completionPercent(45, 45), 100);
  assert.equal(completionPercent(0, 45), 0);
  assert.equal(completionPercent(0, 0), 0);
});
