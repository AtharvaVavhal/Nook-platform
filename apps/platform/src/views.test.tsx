import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormError, RecoveryCodes, SignIn } from './auth';
import { readFileSync, readdirSync } from 'node:fs';
import { MANAGER_SCOPE, OWNER_SCOPE, PanelForm, TemporaryPassword } from './manage';
import { OccupancyBar, OverviewView, PropertyTable, type Overview } from './insights';
import {
  BackupHealthPanel,
  BackupsView,
  HealthView,
  backupsPath,
  bytes,
  duration,
  whenIst,
  type Backups,
  type BackupJob,
  type Health,
  type Run,
} from './operations';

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
const run = (over: Partial<Run> = {}): Run => ({
  runId: 'run-aaaaaaaa',
  type: 'DATABASE',
  status: 'SUCCESS',
  trigger: 'SCHEDULED',
  startedAt: '2026-12-12T20:30:00.000Z',
  completedAt: '2026-12-12T20:30:04.000Z',
  durationMs: 4000,
  sizeBytes: 445281,
  objectCount: null,
  artifactReference: 'nook-20261212T203000Z-abc',
  artifactSha256: 'a'.repeat(64),
  integrity: 'VERIFIED',
  encryption: 'ENCRYPTED',
  failureCategory: null,
  reportedAt: '2026-12-12T20:30:05.000Z',
  ageHours: 3,
  ...over,
});
const job = (over: Partial<BackupJob>): BackupJob => ({
  key: 'database',
  type: 'DATABASE',
  name: 'Database backup',
  covers: 'Every table.',
  schedule: {
    utc: '20:30 UTC',
    ist: '02:00 IST',
    source: 'Railway cron setting, read on 2026-12-12',
  },
  nextRunAt: '2026-12-13T20:30:00.000Z',
  graceMinutes: 60,
  freshness: 'CURRENT',
  freshnessLabel: 'Successful and current',
  latest: run(),
  lastSuccess: run(),
  coverage: { runsLast30Days: 5, firstReportedAt: '2026-12-12T20:30:05.000Z' },
  retention: 'Keeps 14 daily.',
  integrity: 'Checked by the job.',
  ...over,
});
const failedRun = run({
  runId: 'run-failed-1',
  status: 'FAILED',
  failureCategory: 'GUARD_REFUSED',
  sizeBytes: null,
  durationMs: 2000,
  integrity: 'NOT_CHECKED',
  encryption: 'NOT_CHECKED',
  artifactReference: null,
  artifactSha256: null,
  ageHours: null,
  startedAt: '2026-12-13T20:30:00.000Z',
  completedAt: '2026-12-13T20:30:02.000Z',
});
const backups: Backups = {
  asOf: '2026-12-13T22:00:00.000Z',
  reporting: {
    status: 'ACTIVE',
    note: 'Results below are what the backup jobs reported about their own runs.',
  },
  jobs: [
    job({ freshness: 'FAILED', freshnessLabel: 'Latest backup failed', latest: failedRun }),
    job({
      key: 'photos',
      type: 'OBJECT_STORAGE',
      name: 'Photos and agreements',
      schedule: {
        utc: '21:00 UTC',
        ist: '02:30 IST',
        source: 'Railway cron setting, read on 2026-12-12',
      },
      latest: run({
        type: 'OBJECT_STORAGE',
        objectCount: 0,
        sizeBytes: 216,
        trigger: 'MANUAL',
        integrity: 'NOT_CHECKED',
        durationMs: null,
      }),
      lastSuccess: run({
        type: 'OBJECT_STORAGE',
        objectCount: 0,
        sizeBytes: 216,
        trigger: 'MANUAL',
        integrity: 'NOT_CHECKED',
        durationMs: null,
      }),
      freshness: 'OVERDUE',
      freshnessLabel: 'Backup overdue',
    }),
  ],
  history: {
    items: [
      failedRun,
      run(),
      run({
        type: 'OBJECT_STORAGE',
        runId: 'run-photos-1',
        trigger: null,
        sizeBytes: null,
        durationMs: null,
      }),
    ],
    page: 1,
    pageSize: 10,
    total: 23,
  },
  restoration: [
    {
      key: 'database',
      type: 'DATABASE',
      lastDrill: {
        on: '2026-12-12',
        subject: 'nook-20261209T162825Z-78a3',
        scope: 'Restored locally.',
        result: 'Passed.',
        recordedBy: 'Written by hand from the release runbook',
      },
      testedLatestBackup: false,
    },
    { key: 'photos', type: 'OBJECT_STORAGE', lastDrill: null, testedLatestBackup: null },
  ],
  restoreDrills: [
    {
      type: 'DATABASE',
      on: '2026-12-12',
      subject: 'nook-20261209T162825Z-78a3',
      scope: 'Restored locally.',
      result: 'Passed.',
    },
  ],
  warnings: [
    'Database backup: the latest run failed (guard refused). The last successful backup is older.',
  ],
};
const noFilters = { type: '', outcome: '', from: '', to: '', page: 1 };
const view = (b: Backups = backups) =>
  renderToStaticMarkup(
    <BackupsView b={b} filters={noFilters} onFilters={() => {}} onRefresh={() => {}} />,
  );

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

test('the backups page shows the latest attempt and the last success apart, and never calls a failed latest run healthy', () => {
  const words = text(view());
  assert.match(words, /Database backup Latest backup failed/);
  assert.match(words, /Latest execution Failed, .*IST/);
  assert.match(words, /Failure guard refused/);
  assert.match(words, /Last successful backup .*13 Dec 2026|Last successful backup .*12 Dec 2026/);
  assert.match(words, /Photos and agreements Backup overdue/);
  assert.match(words, /Encrypted size 216 bytes/);
  assert.match(words, /Objects 0/, 'a zero-object snapshot says 0');
  assert.match(words, /Duration Not reported/, 'a missing duration is not invented');
  assert.match(words, /Integrity Integrity not checked by the job/);
  assert.match(words, /Encryption Encrypted/);
  assert.match(words, /Next scheduled .*\(02:00 IST\)/);
  assert.match(
    words,
    /Database backup: the latest run failed \(guard refused\)\. The last successful backup is older\./,
  );
});

test('the summary cards cover both backups, restoration readiness and reporting coverage', () => {
  const words = text(view());
  assert.match(
    words,
    /Restoration readiness Drills recorded Database: 2026-12-12, an older backup · Photos and agreements: none/,
  );
  assert.match(
    words,
    /Reporting coverage Reports received Runs in 30 days: Database 5 · Photos and agreements 5/,
  );
  assert.match(
    text(
      view({
        ...backups,
        reporting: { status: 'NOT_REPORTED', note: 'No backup job has reported a result yet.' },
        jobs: backups.jobs.map((j) => ({
          ...j,
          freshness: 'NEVER_REPORTED',
          freshnessLabel: 'Not reported',
          latest: null,
          lastSuccess: null,
          coverage: { runsLast30Days: 0, firstReportedAt: null },
        })),
        history: { items: [], page: 1, pageSize: 10, total: 0 },
        warnings: [],
      }),
    ),
    /No reports yet.*Nothing has been reported yet\..*No executions match\./,
  );
});

test('the history shows date, backup, outcome, duration, size, integrity and whether it was scheduled or manual, with filters and paging', () => {
  const html = view();
  const words = text(html);
  assert.match(words, /Execution history/);
  for (const heading of [
    'Date and time',
    'Backup',
    'Outcome',
    'Duration',
    'Size',
    'Integrity',
    'Run',
  ])
    assert.ok(words.includes(heading), heading);
  assert.match(
    words,
    /Failed guard refused 2 s Not reported Integrity not checked by the job Scheduled/,
  );
  assert.match(words, /Successful 4 s 434\.8 KB Integrity verified Scheduled/);
  assert.match(words, /Unknown/, 'a run whose trigger was not reported says Unknown');
  assert.match(words, /Manual|Scheduled/);
  assert.match(words, /23 executions · page 1 of 3/);
  assert.match(html, /<option value="FAILED">Failed<\/option>/);
  assert.match(html, /<option value="OBJECT_STORAGE">Photos and agreements<\/option>/);
  assert.match(html, /type="date"/);
  assert.match(words, /Refresh/);
});

test('restore drills are labelled as manually recorded and name the backup that was restored', () => {
  const words = text(view());
  assert.match(words, /Restore drills Manually recorded from the release runbook/);
  assert.match(words, /2026-12-12 Database nook-20261209T162825Z-78a3 Restored locally\. Passed\./);
});

test('the backups page is read-only: no restore, download, delete or key action, and no inline style', () => {
  const html = view();
  assert.doesNotMatch(text(html), /Restore now|Delete|Download|Decrypt|Key/);
  const buttons = [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) =>
    m[1]!.replace(/<[^>]+>/g, '').trim(),
  );
  assert.deepEqual(buttons.sort(), ['Next', 'Previous', 'Refresh']);
  assert.doesNotMatch(html, /\sstyle=/);
});

test('times are shown in India whatever the browser zone, and sizes and durations are plain', () => {
  assert.equal(whenIst('2026-12-12T20:30:00.000Z'), '13 Dec 2026, 2:00 am IST');
  assert.equal(duration(null), 'Not reported');
  assert.equal(duration(800), '800 ms');
  assert.equal(duration(4000), '4 s');
  assert.equal(duration(185000), '3 min 5 s');
  assert.equal(bytes(null), 'Not reported');
  assert.equal(bytes(216), '216 bytes');
  assert.equal(bytes(445281), '434.8 KB');
  assert.equal(bytes(5 * 1048576), '5.0 MB');
  assert.equal(
    backupsPath({ ...noFilters, type: 'DATABASE', from: '2026-12-01', page: 2 }),
    '/backups?pageSize=10&page=2&type=DATABASE&from=2026-12-01',
  );
});

test('the overview shows both backups compactly with their state, last success, warnings and a link', () => {
  const html = renderToStaticMarkup(<BackupHealthPanel b={backups} />);
  const words = text(html);
  assert.match(words, /Backups All backups/);
  assert.match(words, /Database backup Latest backup failed Last success .*IST/);
  assert.match(words, /Photos and agreements Backup overdue Last success/);
  assert.match(words, /1 warning: open Backups for details\./);
  assert.match(html, /href="#\/backups"/);
  assert.doesNotMatch(words, /\d+%|uptime/i);
  const none = renderToStaticMarkup(
    <BackupHealthPanel
      b={{
        ...backups,
        warnings: [],
        jobs: backups.jobs.map((j) => ({ ...j, freshness: 'NEVER_REPORTED', lastSuccess: null })),
      }}
    />,
  );
  assert.match(text(none), /No success reported/);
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

test('restoration readiness does not claim a drill was "older" when no backup has been reported to compare with', () => {
  const none = {
    ...backups,
    restoration: backups.restoration.map((r) => ({ ...r, testedLatestBackup: null })),
  };
  assert.match(text(view(none)), /Database: 2026-12-12, no backup reported to compare/);
  assert.doesNotMatch(text(view(none)), /an older backup/);
});
