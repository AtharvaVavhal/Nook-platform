import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OpsApiError } from './opsApi';
import {
  PORTAL_ACCESS_MESSAGES,
  canManagePortalAccess,
  lastRevokedAccount,
  normalizeIndianMobile,
  openAccount,
  phoneProblem,
  planPortalAccess,
  portalAccessApi,
  portalAccessMessage,
  type PortalAccount,
} from './portalAccessRules';
import { PortalAccessView } from './PortalAccessView';

const account = (over: Partial<PortalAccount> = {}): PortalAccount => ({
  id: '11111111-1111-4111-8111-111111111111',
  residentId: '22222222-2222-4222-8222-222222222222',
  phone: '+91******4321',
  status: 'ACTIVE',
  createdAt: '2026-11-20T08:00:00.000Z',
  suspendedAt: null,
  revokedAt: null,
  lastLoginAt: null,
  ...over,
});

test('the number rule matches the API rule (resident-auth/phone.ts)', () => {
  for (const [input, expected] of [
    ['9876543210', '9876543210'],
    ['98765 43210', '9876543210'],
    ['+91 98765-43210', '9876543210'],
    ['0091 9876543210', '9876543210'],
    ['919876543210', '9876543210'],
    ['09876543210', '9876543210'],
    ['(98765) 43210', '9876543210'],
    ['5876543210', null],
    ['987654321', null],
    ['98765432101', null],
    ['+1 9876543210', null],
    ['abcdefghij', null],
    ['', null],
    ['9'.repeat(30), null],
  ] as const)
    assert.equal(normalizeIndianMobile(input), expected, JSON.stringify(input));
});

test('phoneProblem: blank is fine only where the resident’s own number is used', () => {
  assert.equal(phoneProblem('', { required: false }), null);
  assert.equal(phoneProblem('   ', { required: false }), null);
  assert.match(phoneProblem('', { required: true }) ?? '', /10-digit mobile number/);
  assert.equal(phoneProblem('98765 43210', { required: true }), null);
  assert.match(phoneProblem('12345', { required: false }) ?? '', /valid 10-digit Indian mobile/);
});

test('only the owner may change portal access; a manager can read it', () => {
  assert.equal(canManagePortalAccess('OWNER'), true);
  for (const role of ['PROPERTY_MANAGER', 'STAFF', 'RESIDENT', '', null, undefined])
    assert.equal(canManagePortalAccess(role), false, String(role));
});

test('the open account is the one that is not revoked; a revoked one is only history', () => {
  const revoked = account({ id: 'r', status: 'REVOKED', revokedAt: '2026-11-01T00:00:00.000Z' });
  const active = account({ id: 'a' });
  assert.equal(openAccount([active, revoked])?.id, 'a');
  assert.equal(openAccount([revoked]), null);
  assert.equal(openAccount([]), null);
  assert.equal(lastRevokedAccount([revoked])?.id, 'r');
  assert.equal(lastRevokedAccount([active]), null);
});

test('planPortalAccess: what each role may do in each state', () => {
  const plan = (a: PortalAccount | null, residentStatus: string, role: string | null) =>
    planPortalAccess({ account: a, residentStatus, role });

  // no account
  assert.deepEqual(plan(null, 'ACTIVE', 'OWNER').actions, ['provision']);
  assert.deepEqual(plan(null, 'ACTIVE', 'PROPERTY_MANAGER').actions, []);
  assert.match(plan(null, 'ACTIVE', 'PROPERTY_MANAGER').blockedReason ?? '', /Only the owner/);
  assert.deepEqual(plan(null, 'INACTIVE', 'OWNER').actions, []);
  assert.match(plan(null, 'ARCHIVED', 'OWNER').blockedReason ?? '', /active resident/);

  // active account
  assert.deepEqual(plan(account(), 'ACTIVE', 'OWNER').actions, ['suspend', 'phone', 'revoke']);
  assert.deepEqual(plan(account(), 'ACTIVE', 'PROPERTY_MANAGER').actions, []);
  assert.equal(plan(account(), 'ACTIVE', 'OWNER').blockedReason, null);

  // suspended account: reactivation needs an active resident (the API refuses otherwise)
  const suspended = account({ status: 'SUSPENDED', suspendedAt: '2026-11-25T00:00:00.000Z' });
  assert.deepEqual(plan(suspended, 'ACTIVE', 'OWNER').actions, ['reactivate', 'phone', 'revoke']);
  assert.deepEqual(plan(suspended, 'INACTIVE', 'OWNER').actions, ['phone', 'revoke']);
  assert.match(plan(suspended, 'INACTIVE', 'OWNER').blockedReason ?? '', /not active/);
  assert.deepEqual(plan(suspended, 'ACTIVE', 'PROPERTY_MANAGER').actions, []);
});

test('every business code the account API can return has a plain-language message', () => {
  const source = readFileSync(
    new URL('../../../api/src/resident-account/resident-account.service.ts', import.meta.url),
    'utf8',
  );
  const codes = [...new Set([...source.matchAll(/code:\s*'([A-Z_]+)'/g)].map((m) => m[1]!))];
  assert.ok(codes.length >= 6, `expected the service's codes, found ${codes.join(', ')}`);
  for (const code of codes)
    assert.ok(PORTAL_ACCESS_MESSAGES[code], `no message for API code ${code}`);
});

test('portalAccessMessage: a known code wins over the bare HTTP text; other errors keep their text', () => {
  assert.match(
    portalAccessMessage(
      new OpsApiError('Request failed (409)', 409, 'RESIDENT_ALREADY_HAS_ACCESS'),
    ),
    /already has portal access/,
  );
  assert.match(
    portalAccessMessage(new OpsApiError('Request failed (403)', 403, 'INSUFFICIENT_ROLE')),
    /Only the owner/,
  );
  assert.equal(
    portalAccessMessage(new OpsApiError('Could not reach the server.', 0)),
    'Could not reach the server.',
  );
  assert.equal(portalAccessMessage(new OpsApiError('Odd', 409, 'SOMETHING_NEW')), 'Odd');
  assert.equal(portalAccessMessage(new Error('boom')), 'boom');
  assert.match(portalAccessMessage('weird'), /Something went wrong/);
  // The number message never says whether the number belongs to someone else.
  assert.doesNotMatch(
    PORTAL_ACCESS_MESSAGES.PHONE_NOT_AVAILABLE!,
    /another|someone|already used|taken/i,
  );
});

// ------------------------------------------------------------------------------ the calls the screen makes
interface Call {
  url: string;
  method: string;
  body: unknown;
  csrf: string | null;
}
function stubNetwork(respond: (call: Call) => unknown) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    if (url.endsWith('/auth/csrf'))
      return new Response(JSON.stringify({ data: { csrfToken: 'csrf-test' } }), { status: 200 });
    const headers = new Headers(init.headers);
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      csrf: headers.get('X-CSRF-Token'),
    };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)), { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

test('the screen reads and changes access through the existing resident-accounts endpoints only', async () => {
  const net = stubNetwork(() => ({ data: { items: [account()] } }));
  try {
    const items = await portalAccessApi.forResident('22222222-2222-4222-8222-222222222222');
    assert.equal(items.length, 1);
    assert.match(
      net.calls[0]!.url,
      /\/resident-accounts\?residentId=22222222-2222-4222-8222-222222222222$/,
    );
    assert.equal(net.calls[0]!.method, 'GET');

    net.calls.length = 0;
    await portalAccessApi.provision('22222222-2222-4222-8222-222222222222');
    await portalAccessApi.provision('22222222-2222-4222-8222-222222222222', '9876543210');
    await portalAccessApi.changeStatus('abc', 'suspend', 'Unpaid rent');
    await portalAccessApi.changeStatus('abc', 'reactivate');
    await portalAccessApi.changeStatus('abc', 'revoke', 'Left the hostel');
    await portalAccessApi.changePhone('abc', '9876501234');
    assert.deepEqual(
      net.calls.map((c) => `${c.method} ${c.url.replace(/^.*\/api\/v1/, '')}`),
      [
        'POST /resident-accounts',
        'POST /resident-accounts',
        'POST /resident-accounts/abc/suspend',
        'POST /resident-accounts/abc/reactivate',
        'POST /resident-accounts/abc/revoke',
        'POST /resident-accounts/abc/phone',
      ],
    );
    assert.deepEqual(net.calls[0]!.body, { residentId: '22222222-2222-4222-8222-222222222222' });
    assert.deepEqual(net.calls[1]!.body, {
      residentId: '22222222-2222-4222-8222-222222222222',
      phone: '9876543210',
    });
    assert.deepEqual(net.calls[2]!.body, { reason: 'Unpaid rent' });
    assert.deepEqual(net.calls[3]!.body, {});
    assert.deepEqual(net.calls[5]!.body, { phone: '9876501234' });
    // every change carries the CSRF token
    for (const call of net.calls) assert.equal(call.csrf, 'csrf-test', call.url);
  } finally {
    net.restore();
  }
});

// ------------------------------------------------------------------------------ what each role sees
const render = (props: Partial<Parameters<typeof PortalAccessView>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(PortalAccessView, {
      accounts: [],
      residentStatus: 'ACTIVE',
      role: 'OWNER',
      onAction: () => undefined,
      ...props,
    }),
  );

test('owner, resident with no access: says so and offers to give access', () => {
  const html = render();
  assert.match(html, /No portal access/);
  assert.match(html, /Give portal access/);
  assert.doesNotMatch(html, /Suspend access|Revoke access/);
});

test('manager sees the state but no buttons, and is told why', () => {
  const html = render({
    role: 'PROPERTY_MANAGER',
    accounts: [account({ lastLoginAt: '2026-11-28T10:00:00.000Z' })],
  });
  assert.match(html, /\+91\*{6}4321/);
  assert.match(html, /Active/);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Only the owner can change portal access/);
});

test('owner, active access: shows the masked number and the three actions, never a full number', () => {
  const html = render({ accounts: [account()] });
  assert.match(html, /Suspend access/);
  assert.match(html, /Change number/);
  assert.match(html, /Revoke access/);
  assert.doesNotMatch(html, /Give portal access|Reactivate access/);
  assert.match(html, /Not yet/);
  assert.doesNotMatch(html, /\+919|9876543210/);
});

test('suspended access: reactivate only while the resident is active', () => {
  const suspended = account({ status: 'SUSPENDED', suspendedAt: '2026-11-25T08:00:00.000Z' });
  assert.match(render({ accounts: [suspended] }), /Reactivate access/);
  const inactive = render({ accounts: [suspended], residentStatus: 'INACTIVE' });
  assert.doesNotMatch(inactive, /Reactivate access/);
  assert.match(inactive, /cannot be reactivated while the resident is not active/);
});

test('revoked access is history: it can be granted again, and the earlier revocation is shown', () => {
  const html = render({
    accounts: [account({ status: 'REVOKED', revokedAt: '2026-11-02T08:00:00.000Z' })],
  });
  assert.match(html, /No portal access/);
  assert.match(html, /Earlier access was revoked on/);
  assert.match(html, /Give portal access/);
});

test('an inactive resident cannot be given access', () => {
  const html = render({ residentStatus: 'ARCHIVED' });
  assert.doesNotMatch(html, /Give portal access/);
  assert.match(html, /Only an active resident can be given portal access/);
});

test('a status notice is announced politely', () => {
  assert.match(
    render({ notice: 'Portal access given.' }),
    /role="status"[^>]*>Portal access given\./,
  );
});
