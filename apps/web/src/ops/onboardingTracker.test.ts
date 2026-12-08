import assert from 'node:assert/strict';
import test from 'node:test';
import { onboardingLabel, percentText, stepText } from './onboardingTracker';

test('labels the four onboarding statuses', () => {
  assert.equal(onboardingLabel('NOT_STARTED'), 'Not started');
  assert.equal(onboardingLabel('IN_PROGRESS'), 'In progress');
  assert.equal(onboardingLabel('COMPLETED'), 'Completed');
  assert.equal(onboardingLabel('NOT_APPLICABLE'), 'Not applicable');
  assert.equal(onboardingLabel(undefined), '—');
});

test('names the current step the way the resident app does', () => {
  assert.equal(stepText(3), 'Your contacts · 4 of 8');
  assert.equal(stepText(6), 'Rules & privacy · 7 of 8');
  assert.equal(stepText(null), '—');
  assert.equal(stepText(99), '—');
});

test('shows the completion percentage to one decimal', () => {
  assert.equal(percentText(17.8), '17.8%');
  assert.equal(percentText(0), '0%');
  assert.equal(percentText(100), '100%');
});
