import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from './api';
import { needsSignIn, sectionFromHash, SECTIONS, withStepUp } from './logic';

const refused = (status: number, code: string) => new ApiError(status, code, code);

test('the six sections, in order; anything else is the Overview', () => {
  assert.deepEqual(
    SECTIONS.map(([, label]) => label),
    ['Overview', 'Hostels', 'Accounts', 'Subscriptions', 'Audit Logs', 'Settings'],
  );
  assert.equal(sectionFromHash('#/audit'), 'audit');
  for (const hash of ['', '#/', '#/nope', '#audit', '#/audit/extra']) {
    assert.equal(sectionFromHash(hash), 'overview', hash);
  }
});

test('only a refused session shows the sign-in screen', () => {
  assert.equal(needsSignIn(refused(401, 'UNAUTHENTICATED')), true);
  assert.equal(needsSignIn(refused(403, 'MFA_REQUIRED')), true);
  for (const error of [refused(500, 'UNKNOWN'), refused(0, 'NETWORK'), new Error('x')]) {
    assert.equal(needsSignIn(error), false);
  }
});

test('step-up: confirms and retries once, only when the API asks, only with a code', async () => {
  const log: string[] = [];
  let asks = true;
  const action = async () => {
    log.push('action');
    if (asks) {
      asks = false;
      throw refused(403, 'STEP_UP_REQUIRED');
    }
  };
  await withStepUp(action, async (code) => log.push(`confirm ${code}`), '123456');
  assert.deepEqual(log, ['action', 'confirm 123456', 'action']);

  asks = true;
  await assert.rejects(
    withStepUp(action, async () => assert.fail('must not confirm'), ''),
    /authenticator code/,
  );
  await assert.rejects(
    withStepUp(
      async () => {
        throw refused(400, 'CURRENT_PASSWORD_INVALID');
      },
      async () => assert.fail('must not confirm'),
      '123456',
    ),
    { code: 'CURRENT_PASSWORD_INVALID' },
  );
});
