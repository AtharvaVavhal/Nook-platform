import assert from 'node:assert/strict';
import test from 'node:test';
import { guardianSectionOpen, SAVE_LABEL, welcomeTitle } from './onboardingFlow.js';

const base = {
  minor: false,
  locked: false,
  hasSaved: false,
  hasTyped: false,
  hasIssue: false,
  userOpened: false,
};

test('welcomeTitle personalises with the first name and falls back to plain "Welcome home."', () => {
  assert.equal(welcomeTitle('Asha'), 'Welcome home, Asha.');
  assert.equal(welcomeTitle('  Asha  '), 'Welcome home, Asha.');
  for (const none of ['', '   ', null, undefined])
    assert.equal(welcomeTitle(none), 'Welcome home.');
});

test('guardian block: a resident under 18 can never have it folded away', () => {
  for (const userOpened of [false, true])
    assert.equal(guardianSectionOpen({ ...base, minor: true, userOpened }), true);
});

test('guardian block: anything saved, typed, flagged or verified keeps it open for an adult', () => {
  for (const key of ['locked', 'hasSaved', 'hasTyped', 'hasIssue'] as const)
    assert.equal(guardianSectionOpen({ ...base, [key]: true }), true, key);
});

test('guardian block: an adult with nothing in it sees it folded until they ask for it', () => {
  assert.equal(guardianSectionOpen(base), false);
  assert.equal(guardianSectionOpen({ ...base, userOpened: true }), true);
});

test('save chip wording covers every confirmed state and nothing else', () => {
  assert.deepEqual(Object.keys(SAVE_LABEL).sort(), ['failed', 'review', 'saved', 'saving']);
  assert.equal(SAVE_LABEL.saved, 'Saved');
  assert.equal(SAVE_LABEL.review, 'Review required', 'validation problems are not a failed save');
  assert.equal(SAVE_LABEL.failed, 'Couldn’t save');
  assert.equal(JSON.stringify(SAVE_LABEL).includes('Not saved'), false);
});
