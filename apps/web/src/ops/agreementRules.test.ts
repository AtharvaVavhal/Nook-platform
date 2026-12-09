import assert from 'node:assert/strict';
import test from 'node:test';
import { clausesFromText, retentionFromText, validateWording } from './agreementRules';

test('clauses are one per non-empty line', () => {
  assert.deepEqual(clausesFromText('  One \n\n Two\n   \nThree'), ['One', 'Two', 'Three']);
});

test('wording validation mirrors the server limits', () => {
  const ok = {
    title: 'Hostel stay agreement',
    clausesText: 'Be kind.\nPay on time.',
    retention: '',
  };
  assert.equal(validateWording(ok).ok, true);
  assert.equal(validateWording({ ...ok, title: 'ab' }).errors.title !== undefined, true);
  assert.equal(
    validateWording({ ...ok, clausesText: ' \n ' }).errors.clausesText !== undefined,
    true,
  );
  assert.equal(
    validateWording({ ...ok, clausesText: Array.from({ length: 41 }, () => 'x').join('\n') }).ok,
    false,
  );
  assert.equal(validateWording({ ...ok, clausesText: 'x'.repeat(1501) }).ok, false);
  for (const bad of ['0', '1201', '1.5', 'abc', '-3'])
    assert.equal(validateWording({ ...ok, retention: bad }).ok, false, bad);
  assert.equal(validateWording({ ...ok, retention: '36' }).ok, true);
});

test('blank retention means none approved, never zero', () => {
  assert.equal(retentionFromText(''), null);
  assert.equal(retentionFromText('  '), null);
  assert.equal(retentionFromText('60'), 60);
});
