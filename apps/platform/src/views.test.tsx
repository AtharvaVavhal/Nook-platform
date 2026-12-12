import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormError, RecoveryCodes, SignIn } from './auth';
import { readFileSync, readdirSync } from 'node:fs';
import { MANAGER_SCOPE, OWNER_SCOPE, PanelForm, TemporaryPassword } from './manage';
import { OccupancyBar, OverviewView, PropertyTable, type Overview } from './insights';
import { BackupsView, HealthView, type Backups, type Health } from './operations';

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

const health: Health = {
  checkedAt: '2026-12-12T10:00:00.000Z',
  cachedForSeconds: 30,
  platform: { management: true },
  components: [
    {
      key: 'api',
      name: 'Nook API',
      status: 'OPERATIONAL',
      responseMs: null,
      lastCheckedAt: '2026-12-12T10:00:00.000Z',
      lastSuccessAt: '2026-12-12T10:00:00.000Z',
      note: 'production · version 6a1fe7b · up 80 s',
    },
    {
      key: 'database',
      name: 'PostgreSQL',
      status: 'DEGRADED',
      responseMs: 612,
      lastCheckedAt: '2026-12-12T10:00:00.000Z',
      lastSuccessAt: '2026-12-12T10:00:00.000Z',
      note: null,
    },
    {
      key: 'staff',
      name: 'Staff portal',
      status: 'UNAVAILABLE',
      responseMs: 3000,
      lastCheckedAt: '2026-12-12T10:00:00.000Z',
      lastSuccessAt: null,
      note: null,
    },
    {
      key: 'backups',
      name: 'Backup services',
      status: 'UNKNOWN',
      responseMs: null,
      lastCheckedAt: '2026-12-12T10:00:00.000Z',
      lastSuccessAt: null,
      note: 'The backup jobs do not report to the console yet.',
    },
    {
      key: 'storage',
      name: 'Object storage',
      status: 'NOT_CONFIGURED',
      responseMs: null,
      lastCheckedAt: '2026-12-12T10:00:00.000Z',
      lastSuccessAt: null,
      note: null,
    },
  ],
};
const backups: Backups = {
  asOf: '2026-12-12T10:00:00.000Z',
  reporting: {
    status: 'NOT_REPORTED',
    note: 'The backup jobs do not report their results to the console yet.',
  },
  jobs: [
    {
      key: 'database',
      name: 'Database backup',
      covers: 'Every table.',
      schedule: {
        utc: '20:30 UTC',
        ist: '02:00 IST',
        source: 'Railway cron setting, read on 2026-12-12',
      },
      nextRunAt: '2026-12-12T20:30:00.000Z',
      lastSuccessfulAt: null,
      ageHours: null,
      sizeBytes: null,
      retention: 'Keeps 14 daily.',
      integrity: 'Checked by the job.',
    },
  ],
  restoreDrills: [
    { on: '2026-12-09', scope: 'Database backup, restored locally.', result: 'Passed.' },
  ],
  warnings: ['Backup freshness cannot be checked from the console.'],
};

test('the overview shows real counts, and revenue as not configured — never a number or currency', () => {
  const html = renderToStaticMarkup(<OverviewView o={overview} />);
  const words = text(html);
  assert.match(words, /Organizations 3/);
  assert.match(words, /131 in total/);
  assert.match(words, /Occupancy 37\.4%/);
  assert.match(words, /Active residents 49/);
  assert.match(words, /Occupied 49/);
  assert.match(words, /Vacant 80/);
  assert.match(words, /Out of service 2/);
  assert.match(words, /Revenue and subscriptions: not configured/);
  assert.doesNotMatch(words, /₹|Rs\.?|INR|\$/);
  assert.doesNotMatch(words, /RESTRICTED/);
});

test('the occupancy bar says what it shows, and its parts never overflow the track', () => {
  const html = renderToStaticMarkup(<OccupancyBar i={overview} />);
  assert.match(html, /aria-label="49 occupied, 80 vacant, 2 out of service"/);
  const widths = [...html.matchAll(/class="pc-bar-(?:used|out)"[^>]*width="([\d.]+)"/g)].map((m) =>
    Number(m[1]),
  );
  assert.equal(widths.length, 2);
  assert.ok(widths.reduce((a, b) => a + b, 0) <= 100);
  assert.doesNotMatch(
    renderToStaticMarkup(
      <OccupancyBar
        i={{ ...overview, bedCapacity: 0, occupiedBeds: 0, vacantBeds: 0, outOfServiceBeds: 0 }}
      />,
    ),
    /pc-bar-used/,
  );
});

test('system health shows each status by its own word, a measured time or "Not measured", and never a percentage', () => {
  const html = renderToStaticMarkup(<HealthView h={health} onRefresh={() => {}} busy={false} />);
  const words = text(html);
  for (const status of ['Operational', 'Degraded', 'Unavailable', 'Unknown', 'Not configured'])
    assert.match(words, new RegExp(status));
  assert.match(words, /PostgreSQL Degraded Response time 612 ms/);
  assert.match(
    words,
    /Staff portal Unavailable Response time 3000 ms Last checked .* Last success Not yet/,
  );
  assert.match(words, /Nook API Operational Response time Not measured/);
  assert.match(words, /The backup jobs do not report to the console yet\./);
  assert.doesNotMatch(words, /uptime|\d%|99\./i);
  assert.doesNotMatch(html, /\sstyle=/);
});

test('the backups page says what is not reported, and shows schedules, retention and recorded drills', () => {
  const html = renderToStaticMarkup(<BackupsView b={backups} />);
  const words = text(html);
  assert.match(words, /do not report their results/);
  assert.match(words, /Schedule 02:00 IST \(20:30 UTC\)/);
  assert.match(words, /Last successful backup Not reported Age Not reported Size Not reported/);
  assert.match(words, /Retention\. Keeps 14 daily\./);
  assert.match(words, /Restore drills.*2026-12-09 Database backup, restored locally\. Passed\./);
  assert.match(words, /Backup freshness cannot be checked from the console\./);
  assert.doesNotMatch(words, /Restore now|Delete backup|Download/i);
  assert.doesNotMatch(html, /<button|<form/, 'read-only: no action on this page');
  assert.doesNotMatch(html, /\sstyle=/);
});

test('the pages never use inline styles, which the admin Content-Security-Policy refuses', () => {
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
    renderToStaticMarkup(<PropertyTable rows={rows} />),
  ]) {
    assert.doesNotMatch(html, /\sstyle=/);
  }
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
