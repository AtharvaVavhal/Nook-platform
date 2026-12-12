// V2.5c: live system health and the read-only Backups page. Both show only what was measured or recorded.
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
export interface BackupJob {
  key: string;
  name: string;
  covers: string;
  schedule: { utc: string; ist: string; source: string };
  nextRunAt: string;
  lastSuccessfulAt: string | null;
  ageHours: number | null;
  sizeBytes: number | null;
  retention: string;
  integrity: string;
}
export interface Backups {
  asOf: string;
  reporting: { status: 'NOT_REPORTED'; note: string };
  jobs: BackupJob[];
  restoreDrills: { on: string; scope: string; result: string }[];
  warnings: string[];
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

const size = (bytes: number | null) =>
  bytes === null ? 'Not reported' : `${(bytes / 1048576).toFixed(1)} MB`;

export function BackupsView({ b }: { b: Backups }) {
  return (
    <>
      <p className="pc-banner" role="note">
        {b.reporting.note}
      </p>
      <div className="pc-health">
        {b.jobs.map((j) => (
          <article key={j.key} className="pc-health-card">
            <header>
              <h2>{j.name}</h2>
              <span className="pc-status pc-status-UNKNOWN">Result not reported</span>
            </header>
            <p className="pc-meta">{j.covers}</p>
            <dl>
              <div>
                <dt>Schedule</dt>
                <dd>
                  {j.schedule.ist} ({j.schedule.utc})
                </dd>
              </div>
              <div>
                <dt>Next run</dt>
                <dd>{when(j.nextRunAt)}</dd>
              </div>
              <div>
                <dt>Last successful backup</dt>
                <dd>{j.lastSuccessfulAt ? when(j.lastSuccessfulAt) : 'Not reported'}</dd>
              </div>
              <div>
                <dt>Age</dt>
                <dd>{j.ageHours === null ? 'Not reported' : `${j.ageHours} h`}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd>{size(j.sizeBytes)}</dd>
              </div>
            </dl>
            <p className="pc-meta">
              <strong>Retention.</strong> {j.retention}
            </p>
            <p className="pc-meta">
              <strong>Integrity.</strong> {j.integrity}
            </p>
            <p className="pc-meta">{j.schedule.source}.</p>
          </article>
        ))}
      </div>
      <section className="admin-section" aria-labelledby="drills">
        <h2 id="drills">Restore drills</h2>
        {b.restoreDrills.length === 0 ? (
          <p>No restore drill has been recorded.</p>
        ) : (
          <div className="inventory-table-wrap" tabIndex={0}>
            <table className="inventory-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">What was restored</th>
                  <th scope="col">Result</th>
                </tr>
              </thead>
              <tbody>
                {b.restoreDrills.map((d) => (
                  <tr key={`${d.on}-${d.scope}`}>
                    <td>{d.on}</td>
                    <td>{d.scope}</td>
                    <td>{d.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="admin-note">
          Written down by hand after each drill. A drill that is not listed has not been recorded.
        </p>
      </section>
      {b.warnings.length ? (
        <section className="admin-section" aria-labelledby="warnings">
          <h2 id="warnings">Warnings</h2>
          <ul>
            {b.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

export function BackupsPage() {
  const state = useLoad<Backups>('/backups');
  return (
    <>
      <Heading
        title="Backups"
        text="Read-only. Restoring or deleting a backup is not possible from here."
      />
      <Loaded state={state}>{(b) => <BackupsView b={b} />}</Loaded>
    </>
  );
}
