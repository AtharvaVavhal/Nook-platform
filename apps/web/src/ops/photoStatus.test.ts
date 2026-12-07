import assert from 'node:assert/strict';
import test from 'node:test';
import { photoExplanation, photoTag } from './photoStatus';

test('owner portal: only a missing or consent-blocked photograph gets a tag', () => {
  assert.equal(photoTag('MISSING'), 'Photo missing');
  assert.equal(photoTag('AWAITING_GUARDIAN_CONSENT'), 'Photo awaiting guardian consent');
  assert.equal(photoTag('PROVIDED'), null);
  assert.equal(photoTag('NOT_REQUIRED'), null);
  assert.equal(
    photoTag(undefined),
    null,
    'an older API response shows nothing rather than a false alarm',
  );
});

test('owner portal: the profile says what the hostel should do', () => {
  assert.match(photoExplanation('MISSING'), /requires a photograph/);
  assert.match(photoExplanation('MISSING'), /add it from Profile/);
  assert.match(
    photoExplanation('AWAITING_GUARDIAN_CONSENT'),
    /record the guardian’s consent first/,
  );
  assert.match(photoExplanation('NOT_REQUIRED'), /not required/);
  assert.match(photoExplanation(undefined), /not required/);
});
