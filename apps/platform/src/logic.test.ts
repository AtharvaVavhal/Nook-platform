import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError } from './api';
import {
  actionLabel,
  firstOpenStep,
  needsSignIn,
  propertyInput,
  setupFromHash,
  accessNote,
  count,
  hostelFromHash,
  navGroups,
  plural,
  organizationFromHash,
  sectionFromHash,
  withStepUp,
} from './logic';

const refused = (status: number, code: string) => new ApiError(status, code, code);

const labels = (management: boolean) =>
  navGroups(management).map(([group, items]) => [group, items.map(([, label]) => label)]);

test('only built sections are offered, in groups; nothing is a placeholder', () => {
  assert.deepEqual(labels(false), [
    ['PLATFORM', ['Overview', 'Organizations', 'Properties']],
    ['OPERATIONS', ['System health', 'Backups', 'Audit logs']],
    ['ACCOUNT', ['Settings']],
  ]);
  // Customer management appears only while the API has it switched on.
  assert.deepEqual(labels(true), [
    ['PLATFORM', ['Overview', 'Organizations', 'Properties']],
    ['MANAGEMENT', ['Hostels', 'Accounts']],
    ['CONTROLS', ['Module access', 'Feature flags', 'Capacity limits']],
    ['OPERATIONS', ['System health', 'Backups', 'Audit logs']],
    ['ACCOUNT', ['Settings']],
  ]);
  const everything = JSON.stringify([labels(false), labels(true)]);
  for (const unbuilt of ['Subscriptions', 'Billing', 'Revenue']) {
    assert.ok(!everything.includes(unbuilt), unbuilt);
  }
});

test('routing: anything unknown is the Overview; management pages need management', () => {
  assert.equal(sectionFromHash('#/audit'), 'audit');
  assert.equal(sectionFromHash('#/health'), 'health');
  assert.equal(sectionFromHash('#/properties'), 'properties');
  for (const hash of ['', '#/', '#/nope', '#audit', '#/audit/extra', '#/subscriptions']) {
    assert.equal(sectionFromHash(hash), 'overview', hash);
  }
  const id = '0f3c9a52-1b7e-4f2a-9c11-5d6e7f8a9b0c';
  assert.equal(sectionFromHash(`#/organizations/${id}`), 'organizations');
  assert.equal(organizationFromHash(`#/organizations/${id}`), id);
  assert.equal(organizationFromHash('#/organizations/not-an-id'), null);
  assert.equal(sectionFromHash('#/hostels'), 'overview');
  assert.equal(sectionFromHash('#/accounts'), 'overview');
  assert.equal(sectionFromHash(`#/hostels/${id}`), 'overview');
  assert.equal(sectionFromHash('#/backups'), 'backups', 'backups are read-only and always offered');
  for (const hash of ['#/modules', '#/features', '#/limits']) {
    assert.equal(sectionFromHash(hash), 'overview', `${hash} needs management`);
  }
  assert.deepEqual(
    ['#/modules', '#/features', '#/limits'].map((h) => sectionFromHash(h, true)),
    ['modules', 'features', 'limits'],
  );
  assert.equal(sectionFromHash('#/hostels', true), 'hostels');
  assert.equal(sectionFromHash('#/accounts', true), 'accounts');
  assert.equal(sectionFromHash(`#/hostels/${id}`, true), 'hostels');
});

test('numbers use Indian digit grouping', () => {
  assert.equal(count(0), '0');
  assert.equal(count(1234567), '12,34,567');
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

test('hostel links resolve and an account shows its most restrictive state first', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  assert.equal(sectionFromHash(`#/hostels/${id}`, true), 'hostels');
  assert.equal(hostelFromHash(`#/hostels/${id}`), id);
  assert.equal(hostelFromHash('#/hostels/../accounts'), null);
  const base = {
    status: 'ACTIVE',
    access: 'ACTIVE',
    passwordChangeRequired: false,
    temporaryPasswordExpired: false,
    activeSessions: 0,
  };
  assert.equal(accessNote(base), 'Active');
  assert.equal(accessNote({ ...base, status: 'DISABLED', activeSessions: 2 }), 'Disabled');
  assert.equal(
    accessNote({ ...base, passwordChangeRequired: true, temporaryPasswordExpired: true }),
    'Temporary password used or expired',
  );
});

test('the wizard has its own addresses, closed while management is off, and resumes where it stopped', () => {
  const id = '0f3c9a52-1b7e-4f2a-9c11-5d6e7f8a9b0c';
  assert.equal(setupFromHash('#/hostels/new'), 'new');
  assert.equal(setupFromHash(`#/hostels/${id}/setup`), id);
  for (const hash of [
    '#/hostels',
    `#/hostels/${id}`,
    '#/hostels/x/setup',
    `#/hostels/${id}/setup/x`,
  ]) {
    assert.equal(setupFromHash(hash), null, hash);
  }
  assert.equal(sectionFromHash('#/hostels/new'), 'overview');
  assert.equal(sectionFromHash(`#/hostels/${id}/setup`), 'overview');
  assert.equal(sectionFromHash('#/hostels/new', true), 'hostels');
  assert.equal(sectionFromHash(`#/hostels/${id}/setup`, true), 'hostels');
  // The first unfinished step: people, then property, then review.
  assert.equal(firstOpenStep({ ownerAssigned: false, propertyAdded: false }), 2);
  assert.equal(firstOpenStep({ ownerAssigned: true, propertyAdded: false }), 3);
  assert.equal(firstOpenStep({ ownerAssigned: true, propertyAdded: true }), 4);
  assert.deepEqual(propertyInput({ code: 'A1', propertyName: 'Main' }), {
    code: 'A1',
    name: 'Main',
  });
});

test('history actions read as plain words, and an unknown one is still readable', () => {
  assert.equal(actionLabel('platform.hostel.suspended'), 'Suspended');
  assert.equal(actionLabel('platform.property.created'), 'Property added');
  assert.equal(actionLabel('platform.something.new'), 'something new');
});

test('counts read as plain words: one is singular, the rest plural, with Indian digit grouping', () => {
  assert.equal(plural(0, 'property', 'properties'), '0 properties');
  assert.equal(plural(1, 'property', 'properties'), '1 property');
  assert.equal(plural(131, 'bed', 'beds'), '131 beds');
  assert.equal(plural(123456, 'bed', 'beds'), '1,23,456 beds');
});
