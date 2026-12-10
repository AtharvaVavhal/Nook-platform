import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormError, RecoveryCodes, SignIn } from './auth';
import { readFileSync, readdirSync } from 'node:fs';
import { MANAGER_SCOPE, OWNER_SCOPE, PanelForm, TemporaryPassword } from './manage';
import { HealthView, OverviewView, PropertyTable, type Health, type Overview } from './insights';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const overview: Overview = {
  asOf: '2026-12-10T10:00:00.000Z',
  organizations: { total: 3, active: 2, onboarding: 1, suspended: 0, disabled: 0 },
  properties: 5,
  rooms: 41,
  bedCapacity: 131,
  occupiedBeds: 49,
  vacantBeds: 80,
  outOfServiceBeds: 2,
  occupancyPercent: 37.4,
  activeResidents: 49,
  recentOrganizations: [
    {
      id: 'a',
      name: 'Sample Hostel',
      state: 'ACTIVE',
      createdAt: '2026-12-01T00:00:00Z',
      propertyCount: 2,
    },
  ],
  revenue: { status: 'NOT_CONFIGURED' },
  subscriptions: { status: 'NOT_CONFIGURED' },
};

test('the overview shows real counts, and revenue as not configured — never a number or currency', () => {
  const html = renderToStaticMarkup(<OverviewView o={overview} />);
  const words = text(html);
  assert.match(words, /Organizations 3/);
  assert.match(words, /Bed capacity 131/);
  assert.match(words, /Occupancy rate 37\.4%/);
  assert.match(words, /Active residents 49/);
  assert.match(words, /Revenue and subscriptions Not configured/);
  assert.doesNotMatch(words, /₹|Rs\.?|INR|\$/);
  assert.match(html, /href="#\/organizations\/a"/);
});

test('the pages never use inline styles, which the admin Content-Security-Policy refuses', () => {
  const health: Health = {
    checkedAt: '2026-12-10T10:00:00.000Z',
    api: { status: 'ok', environment: 'production', version: 'ae3048c', uptimeSeconds: 7300 },
    database: { status: 'ok', latencyMs: 4 },
    platform: { management: false },
    backups: { status: 'NOT_MONITORED' },
  };
  const rows = [
    {
      id: 'p',
      name: 'Main',
      code: 'M1',
      createdAt: '2026-12-01T00:00:00Z',
      rooms: 2,
      bedCapacity: 8,
      occupiedBeds: 4,
      vacantBeds: 4,
      outOfServiceBeds: 0,
      occupancyPercent: 50,
      organization: { id: 'o', name: 'Org' },
    },
  ];
  for (const html of [
    renderToStaticMarkup(<OverviewView o={overview} />),
    renderToStaticMarkup(<HealthView h={health} onRefresh={() => {}} />),
    renderToStaticMarkup(<PropertyTable rows={rows} />),
  ]) {
    assert.doesNotMatch(html, /\sstyle=/);
  }
  const words = text(renderToStaticMarkup(<HealthView h={health} onRefresh={() => {}} />));
  assert.match(words, /Customer management Off/);
  assert.match(words, /Backups Not monitored here/);
  assert.match(words, /version ae3048c/);
});

test('sign-in asks password managers for the right things and masks the password', () => {
  const html = renderToStaticMarkup(<SignIn onPassword={() => {}} />);
  assert.match(html, /type="email"[^>]*autoComplete="username"/i);
  assert.match(html, /type="password"[^>]*autoComplete="current-password"/i);
  assert.match(html, /<button type="button"[^>]*aria-label="Show password"/);
  assert.match(text(html), /Sign in For Nook administrators only\./);
  assert.match(html, />Continue<\/button>/);
  assert.match(text(html), /A product of/);
  assert.match(html, /forge-logo-white\.svg" alt="FORGE"/);
  assert.doesNotMatch(html, /remember/i);
  assert.doesNotMatch(text(html), /session ended/);
});

test('an expired session says so on the sign-in screen', () => {
  const html = renderToStaticMarkup(<SignIn expired onPassword={() => {}} />);
  assert.match(html, /role="status"[^>]*>Your session ended\. Sign in again\./);
});

test('a rate limit is announced as a pause, other failures as errors', () => {
  const limited = renderToStaticMarkup(<FormError error="Too many attempts." limited />);
  assert.match(text(limited), /Sign-in paused Too many attempts\./);
  assert.match(limited, /role="alert"/);
  assert.doesNotMatch(renderToStaticMarkup(<FormError error="Wrong." />), /paused/);
});

test('recovery codes cannot be dismissed before the administrator says they are saved', () => {
  const html = renderToStaticMarkup(
    <RecoveryCodes codes={['aaaa-bbbb-cccc-dddd']} onDone={() => {}} />,
  );
  assert.match(html, /aaaa-bbbb-cccc-dddd/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Continue/);
});

test('a temporary password is shown with how long it lasts', () => {
  const html = renderToStaticMarkup(
    <TemporaryPassword
      issued={{ temporaryPassword: 'Synthetic-Pass-123', expiresAt: '2027-01-01T00:00:00Z' }}
      onDone={() => {}}
    />,
  );
  assert.match(html, /Synthetic-Pass-123/);
  assert.match(html, /Shown once/);
  assert.match(html, /one sign-in, before/);
});

test('a confirmation requires its fields and always offers a way out', () => {
  const html = renderToStaticMarkup(
    <PanelForm
      title="Suspend"
      fields={[{ name: 'reason', label: 'Reason', required: true }]}
      submitLabel="Suspend hostel"
      busy={false}
      onSubmit={() => {}}
      onCancel={() => {}}
    />,
  );
  assert.match(html, /<input[^>]*required=""/);
  assert.match(html, />Cancel</);
});

test('the access a manager gets is stated plainly, and is not described as per-property', () => {
  assert.match(MANAGER_SCOPE, /whole hostel and all its properties/);
  assert.match(MANAGER_SCOPE, /single property is not available yet/);
  assert.match(OWNER_SCOPE, /full control/);
  assert.match(MANAGER_SCOPE, /cannot do owner-only actions/);
  assert.doesNotMatch(MANAGER_SCOPE, /same access as an owner/);
  const html = renderToStaticMarkup(
    <PanelForm
      title="Add manager"
      text={MANAGER_SCOPE}
      fields={[]}
      submitLabel="Create account"
      busy={false}
      onSubmit={() => {}}
      onCancel={() => {}}
    />,
  );
  assert.match(text(html), /whole hostel/);
});

test('the admin app never keeps anything in browser storage, and sets no inline style', () => {
  const sources = readdirSync(new URL('.', import.meta.url)).filter(
    (name) => /\.tsx?$/.test(name) && !/\.test\./.test(name),
  );
  assert.ok(sources.includes('setup.tsx') && sources.includes('manage.tsx'));
  for (const name of sources) {
    const code = readFileSync(new URL(name, import.meta.url), 'utf8');
    assert.doesNotMatch(code, /localStorage|sessionStorage|indexedDB|document\.cookie/, name);
    assert.doesNotMatch(code, /\sstyle=\{/, name);
  }
});
