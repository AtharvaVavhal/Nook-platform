// V2.5c: live system health and the read-only Backups page. Both show only what was measured or recorded.
import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api } from './api';
import { messageOf } from './auth';
import { Heading } from './pages';
import { Loaded, useLoad, when } from './shared';

export type HealthStatus =
  | 'OPERATIONAL'
  | 'DEGRADED'
  | 'UNAVAILABLE'
  | 'UNKNOWN'
  | 'NOT_CONFIGURED';
export const STATUS_LABEL: Record<HealthStatus, string> = {
  OPERATIONAL: 'Operational',
  DEGRADED: 'Degraded',
  UNAVAILABLE: 'Unavailable',
  UNKNOWN: 'Unknown',
  NOT_CONFIGURED: 'Not configured',
};
export interface HealthComponent {
  key: string;
  name: string;
  status: HealthStatus;
  responseMs: number | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  note: string | null;
}
export interface Health {
  checkedAt: string;
  cachedForSeconds: number;
  platform: { management: boolean };
  components: HealthComponent[];
}
export function StatusPill({ status }: { status: HealthStatus }) {
  return <span className={`pc-status pc-status-${status}`}>{STATUS_LABEL[status]}</span>;
}

const ms = (value: number | null) => (value === null ? 'Not measured' : `${value} ms`);
const at = (value: string | null) => (value === null ? 'Not yet' : when(value));

export function HealthView({
  h,
  onRefresh,
  busy,
}: {
  h: Health;
  onRefresh: () => void;
  busy: boolean;
}) {
  return (
    <>
      <div className="pc-health" role="list">
        {h.components.map((c) => (
          <article key={c.key} className="pc-health-card" role="listitem">
            <header>
              <h2>{c.name}</h2>
              <StatusPill status={c.status} />
            </header>
            <dl>
              <div>
                <dt>Response time</dt>
                <dd>{ms(c.responseMs)}</dd>
              </div>
              <div>
                <dt>Last checked</dt>
                <dd>{at(c.lastCheckedAt)}</dd>
              </div>
              <div>
                <dt>Last success</dt>
                <dd>{at(c.lastSuccessAt)}</dd>
              </div>
            </dl>
            {c.note ? <p className="pc-meta">{c.note}</p> : null}
          </article>
        ))}
      </div>
      <p className="admin-note">
        Checked {when(h.checkedAt)}. Results are reused for {h.cachedForSeconds} seconds. A time
        shown for "last success" is the last time this API process saw the component answer; it
        starts again after a restart.
      </p>
      <button type="button" className="outline-button" disabled={busy} onClick={onRefresh}>
        Check again
      </button>
    </>
  );
}

export function HealthPage() {
  const state = useLoad<Health>('/health');
  const [fresh, setFresh] = useState<Health | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => {
    setBusy(true);
    setError(null);
    api<Health>('/health?refresh=1')
      .then(setFresh)
      .catch((failure: unknown) => setError(messageOf(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <>
      <Heading
        title="System health"
        text="Checked from the API, with short timeouts. Nothing here is estimated."
      />
      {error ? (
        <p className="auth-form-error" role="alert">
          {error}
        </p>
      ) : null}
      <Loaded state={state}>
        {(h) => <HealthView h={fresh ?? h} onRefresh={refresh} busy={busy} />}
      </Loaded>
    </>
  );
}

export type Freshness =
  | 'CURRENT'
  | 'TRIGGER_UNKNOWN'
  | 'RUNNING'
  | 'FAILED'
  | 'OVERDUE'
  | 'NO_COMPLETION_REPORT'
  | 'NEVER_REPORTED';
export interface Run {
  runId: string;
  type: 'DATABASE' | 'OBJECT_STORAGE';
  status: 'RUNNING' | 'SUCCESS' | 'FAILED';
  trigger: 'SCHEDULED' | 'MANUAL' | null;
  startedAt: string;
  completedAt: string | null;
  durationMs: number | null;
  sizeBytes: number | null;
  objectCount: number | null;
  artifactReference: string | null;
  artifactSha256: string | null;
  integrity: 'VERIFIED' | 'FAILED' | 'NOT_CHECKED';
  encryption: 'ENCRYPTED' | 'FAILED' | 'NOT_CHECKED';
  failureCategory: string | null;
  reportedAt: string;
  ageHours: number | null;
}
export interface BackupJob {
  key: 'database' | 'photos';
  type: Run['type'];
  name: string;
  covers: string;
  schedule: { utc: string; ist: string; source: string };
  nextRunAt: string;
  graceMinutes: number;
  freshness: Freshness;
  freshnessLabel: string;
  latest: Run | null;
  lastSuccess: Run | null;
  coverage: { runsLast30Days: number; firstReportedAt: string | null };
  retention: string;
  integrity: string;
}
export interface Backups {
  asOf: string;
  reporting: { status: 'NOT_REPORTED' | 'ACTIVE'; note: string };
  jobs: BackupJob[];
  history: { items: Run[]; page: number; pageSize: number; total: number };
  restoration: {
    key: 'database' | 'photos';
    type: Run['type'];
    lastDrill: {
      on: string;
      subject: string;
      scope: string;
      result: string;
      recordedBy: string;
    } | null;
    testedLatestBackup: boolean | null;
  }[];
  restoreDrills: {
    type: Run['type'];
    on: string;
    subject: string;
    scope: string;
    result: string;
  }[];
  warnings: string[];
}

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  CURRENT: 'Successful and current',
  TRIGGER_UNKNOWN: 'Successful, trigger unknown',
  RUNNING: 'Running',
  FAILED: 'Latest backup failed',
  OVERDUE: 'Backup overdue',
  NO_COMPLETION_REPORT: 'No completion report',
  NEVER_REPORTED: 'Not reported',
};
const TYPE_LABEL = { DATABASE: 'Database', OBJECT_STORAGE: 'Photos and agreements' } as const;
const OUTCOME_LABEL = { RUNNING: 'Running', SUCCESS: 'Successful', FAILED: 'Failed' } as const;
const TRIGGER_LABEL = { SCHEDULED: 'Scheduled', MANUAL: 'Manual' } as const;
const INTEGRITY_LABEL = {
  VERIFIED: 'Integrity verified',
  FAILED: 'Integrity check failed',
  NOT_CHECKED: 'Integrity not checked by the job',
} as const;
const ENCRYPTION_LABEL = {
  ENCRYPTED: 'Encrypted',
  FAILED: 'Encryption failed',
  NOT_CHECKED: 'Not reported',
} as const;

/** Times in India, the way the owner reads them, whatever the browser's own zone. */
export const whenIst = (iso: string) =>
  `${new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST`;
export function duration(ms: number | null) {
  if (ms === null) return 'Not reported';
  if (ms < 1000) return `${ms} ms`;
  const seconds = Math.round(ms / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
export function bytes(value: number | null) {
  if (value === null) return 'Not reported';
  if (value < 1024) return `${value} bytes`;
  return `${(value / 1024 ** (value < 1048576 ? 1 : 2)).toFixed(1)} ${value < 1048576 ? 'KB' : 'MB'}`;
}
const age = (hours: number | null) =>
  hours === null
    ? 'Not reported'
    : hours < 1
      ? 'Under an hour'
      : hours < 48
        ? `${hours} h`
        : `${Math.floor(hours / 24)} days`;
const words = (category: string) => category.toLowerCase().replaceAll('_', ' ');

export function FreshnessPill({ freshness }: { freshness: Freshness }) {
  return <span className={`pc-status pc-fresh-${freshness}`}>{FRESHNESS_LABEL[freshness]}</span>;
}

function Summary({ b }: { b: Backups }) {
  const jobCard = (job: BackupJob) => (
    <div className="pc-card" key={job.key}>
      <span>{job.name}</span>
      <FreshnessPill freshness={job.freshness} />
      <small>
        {job.lastSuccess?.completedAt
          ? `Last successful backup ${whenIst(job.lastSuccess.completedAt)}`
          : 'No successful backup reported'}
      </small>
    </div>
  );
  const covered = b.jobs
    .map((j) => `${TYPE_LABEL[j.type]} ${j.coverage.runsLast30Days}`)
    .join(' · ');
  const firstReport = b.jobs
    .map((j) => j.coverage.firstReportedAt)
    .filter((t): t is string => t !== null)
    .sort()[0];
  return (
    <div className="pc-cards" aria-label="Summary">
      {b.jobs.map(jobCard)}
      <div className="pc-card">
        <span>Restoration readiness</span>
        <strong className="pc-small">
          {b.restoration.some((r) => r.lastDrill) ? 'Drills recorded' : 'None recorded'}
        </strong>
        <small>
          {b.restoration
            .map((r) =>
              r.lastDrill
                ? `${TYPE_LABEL[r.type]}: ${r.lastDrill.on}, ${r.testedLatestBackup === null ? 'no backup reported to compare' : r.testedLatestBackup ? 'the latest backup' : 'an older backup'}`
                : `${TYPE_LABEL[r.type]}: none`,
            )
            .join(' · ')}
        </small>
      </div>
      <div className="pc-card">
        <span>Reporting coverage</span>
        <strong className="pc-small">
          {b.reporting.status === 'ACTIVE' ? 'Reports received' : 'No reports yet'}
        </strong>
        <small>
          {firstReport
            ? `Runs in 30 days: ${covered}. First report ${whenIst(firstReport)}.`
            : 'Nothing has been reported yet.'}
        </small>
      </div>
    </div>
  );
}

function JobCard({ job }: { job: BackupJob }) {
  const last = job.lastSuccess;
  const latest = job.latest;
  return (
    <article className="pc-health-card">
      <header>
        <h2>{job.name}</h2>
        <FreshnessPill freshness={job.freshness} />
      </header>
      <p className="pc-meta">{job.covers}</p>
      <dl>
        <div>
          <dt>Latest execution</dt>
          <dd>
            {latest
              ? `${OUTCOME_LABEL[latest.status]}, ${whenIst(latest.startedAt)}`
              : 'Not reported'}
          </dd>
        </div>
        {latest?.failureCategory ? (
          <div>
            <dt>Failure</dt>
            <dd>{words(latest.failureCategory)}</dd>
          </div>
        ) : null}
        <div>
          <dt>Last successful backup</dt>
          <dd>{last?.completedAt ? whenIst(last.completedAt) : 'Not reported'}</dd>
        </div>
        <div>
          <dt>Backup age</dt>
          <dd>{age(last?.ageHours ?? null)}</dd>
        </div>
        <div>
          <dt>Next scheduled</dt>
          <dd>
            {whenIst(job.nextRunAt)} ({job.schedule.ist})
          </dd>
        </div>
        <div>
          <dt>Duration</dt>
          <dd>{duration(last?.durationMs ?? null)}</dd>
        </div>
        <div>
          <dt>Encrypted size</dt>
          <dd>{bytes(last?.sizeBytes ?? null)}</dd>
        </div>
        {job.type === 'OBJECT_STORAGE' ? (
          <div>
            <dt>Objects</dt>
            <dd>
              {last?.objectCount === null || last === null ? 'Not reported' : last.objectCount}
            </dd>
          </div>
        ) : null}
        <div>
          <dt>Encryption</dt>
          <dd>{last ? ENCRYPTION_LABEL[last.encryption] : 'Not reported'}</dd>
        </div>
        <div>
          <dt>Integrity</dt>
          <dd>{last ? INTEGRITY_LABEL[last.integrity] : 'Not reported'}</dd>
        </div>
      </dl>
      <p className="pc-meta">
        <strong>Retention.</strong> {job.retention}
      </p>
      <p className="pc-meta">
        {job.schedule.source}. Overdue {job.graceMinutes} minutes after the scheduled time.
      </p>
    </article>
  );
}

export function HistoryTable({ rows }: { rows: Run[] }) {
  if (rows.length === 0) return <p>No executions match.</p>;
  return (
    <div className="inventory-table-wrap" tabIndex={0}>
      <table className="inventory-table pc-history">
        <thead>
          <tr>
            <th scope="col">Date and time</th>
            <th scope="col">Backup</th>
            <th scope="col">Outcome</th>
            <th scope="col">Duration</th>
            <th scope="col">Size</th>
            <th scope="col">Integrity</th>
            <th scope="col">Run</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.type}-${r.runId}`}>
              <td data-label="Date and time">{whenIst(r.startedAt)}</td>
              <td data-label="Backup">{TYPE_LABEL[r.type]}</td>
              <td data-label="Outcome">
                <span className={`pc-status pc-outcome-${r.status}`}>
                  {OUTCOME_LABEL[r.status]}
                </span>
                {r.failureCategory ? (
                  <small className="pc-meta"> {words(r.failureCategory)}</small>
                ) : null}
              </td>
              <td data-label="Duration">{duration(r.durationMs)}</td>
              <td data-label="Size">{bytes(r.sizeBytes)}</td>
              <td data-label="Integrity">{INTEGRITY_LABEL[r.integrity]}</td>
              <td data-label="Run">{r.trigger ? TRIGGER_LABEL[r.trigger] : 'Unknown'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface Filters {
  type: string;
  outcome: string;
  from: string;
  to: string;
  page: number;
}
const PAGE_SIZE = 10;
export const backupsPath = (f: Filters) => {
  const q = new URLSearchParams({ pageSize: String(PAGE_SIZE), page: String(f.page) });
  for (const key of ['type', 'outcome', 'from', 'to'] as const) if (f[key]) q.set(key, f[key]);
  return `/backups?${q.toString()}`;
};

export function BackupsView({
  b,
  filters,
  onFilters,
  onRefresh,
  busy = false,
}: {
  b: Backups;
  filters: Filters;
  onFilters: (next: Filters) => void;
  onRefresh: () => void;
  busy?: boolean;
}) {
  const last = Math.max(1, Math.ceil(b.history.total / b.history.pageSize));
  return (
    <>
      <p className="pc-banner" role="note">
        {b.reporting.note}
      </p>
      {b.warnings.length ? (
        <ul className="pc-warnings" aria-label="Warnings">
          {b.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      ) : null}
      <Summary b={b} />
      <div className="pc-health">
        {b.jobs.map((j) => (
          <JobCard key={j.key} job={j} />
        ))}
      </div>
      <section className="admin-section" aria-labelledby="history">
        <h2 id="history">Execution history</h2>
        <form className="pc-filters" onSubmit={(e) => e.preventDefault()}>
          <label>
            Backup
            <select
              value={filters.type}
              onChange={(e) => onFilters({ ...filters, type: e.target.value, page: 1 })}
            >
              <option value="">All</option>
              <option value="DATABASE">Database</option>
              <option value="OBJECT_STORAGE">Photos and agreements</option>
            </select>
          </label>
          <label>
            Outcome
            <select
              value={filters.outcome}
              onChange={(e) => onFilters({ ...filters, outcome: e.target.value, page: 1 })}
            >
              <option value="">All</option>
              <option value="SUCCESS">Successful</option>
              <option value="FAILED">Failed</option>
              <option value="RUNNING">Running</option>
            </select>
          </label>
          <label>
            From
            <input
              type="date"
              value={filters.from}
              onChange={(e) => onFilters({ ...filters, from: e.target.value, page: 1 })}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={filters.to}
              onChange={(e) => onFilters({ ...filters, to: e.target.value, page: 1 })}
            />
          </label>
          <button type="button" className="outline-button" disabled={busy} onClick={onRefresh}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </button>
        </form>
        <HistoryTable rows={b.history.items} />
        <nav className="admin-pager" aria-label="Pages">
          <span role="status">
            {b.history.total} {b.history.total === 1 ? 'execution' : 'executions'} · page{' '}
            {b.history.page} of {last}
          </span>
          <button
            type="button"
            className="outline-button"
            disabled={b.history.page <= 1}
            onClick={() => onFilters({ ...filters, page: b.history.page - 1 })}
          >
            Previous
          </button>
          <button
            type="button"
            className="outline-button"
            disabled={b.history.page >= last}
            onClick={() => onFilters({ ...filters, page: b.history.page + 1 })}
          >
            Next
          </button>
        </nav>
        <p className="admin-note">
          Dates are in UTC days; times are shown in India. Only the last 90 days appear unless a
          start date is chosen.
        </p>
      </section>
      <section className="admin-section" aria-labelledby="drills">
        <h2 id="drills">Restore drills</h2>
        <p className="admin-note">
          Manually recorded from the release runbook. Each names the backup that was actually
          restored; an older drill says nothing about a newer backup.
        </p>
        {b.restoreDrills.length === 0 ? (
          <p>No restore drill has been recorded.</p>
        ) : (
          <div className="inventory-table-wrap" tabIndex={0}>
            <table className="inventory-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Backup</th>
                  <th scope="col">Backup restored</th>
                  <th scope="col">What was done</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {b.restoreDrills.map((d) => (
                  <tr key={`${d.on}-${d.type}-${d.scope}`}>
                    <td>{d.on}</td>
                    <td>{TYPE_LABEL[d.type]}</td>
                    <td>
                      <code>{d.subject}</code>
                    </td>
                    <td>{d.scope}</td>
                    <td>{d.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

export function BackupsPage() {
  const [filters, setFilters] = useState<Filters>({
    type: '',
    outcome: '',
    from: '',
    to: '',
    page: 1,
  });
  const state = useLoad<Backups>(backupsPath(filters));
  return (
    <>
      <Heading
        title="Backups"
        text="Read-only. Restoring, downloading or deleting a backup is not possible from here."
      />
      <Loaded state={state}>
        {(b) => (
          <BackupsView b={b} filters={filters} onFilters={setFilters} onRefresh={state.load} />
        )}
      </Loaded>
    </>
  );
}

/** A compact line for the Overview: each job's state and last success, with a link to the full page. */
export function BackupHealthPanel({ b }: { b: Backups }) {
  const problem = b.warnings.length;
  return (
    <section className="pc-panel" aria-labelledby="backup-health">
      <header>
        <h2 id="backup-health">Backups</h2>
        <a href="#/backups">All backups</a>
      </header>
      <ul className="pc-breakdown pc-backup-rows">
        {b.jobs.map((j) => (
          <li key={j.key}>
            <span>{j.name}</span>
            <FreshnessPill freshness={j.freshness} />
            <span className="pc-num">
              {j.lastSuccess?.completedAt
                ? `Last success ${whenIst(j.lastSuccess.completedAt)}`
                : 'No success reported'}
            </span>
          </li>
        ))}
      </ul>
      {problem ? (
        <p className="pc-meta" role="status">
          {problem === 1 ? '1 warning' : `${problem} warnings`}: open Backups for details.
        </p>
      ) : null}
    </section>
  );
}

export function OverviewBackups() {
  const state = useLoad<Backups>('/backups?pageSize=1');
  if (state.error) return null; // the Backups page shows the error; the Overview stays compact
  if (!state.data) return null;
  return <BackupHealthPanel b={state.data} />;
}
