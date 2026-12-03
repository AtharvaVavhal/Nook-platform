import { useState, type FormEvent } from 'react';
import { opsApi, request, qs, unwrap, type ApiResponse } from '../ops/opsApi';
import { Field, useGuardedAction } from '../ops/ui';
import { EmptyState, ErrorState, LoadingState, useAsync } from '../finance/shared';
import { REASONS, STATUS_LABELS, freeBeds, type BedRow } from './registrationRules';

interface Summary {
  id: string;
  phone: string;
  name: string;
  status: string;
  inRecords: boolean;
  submittedAt: string | null;
}
interface Detail extends Summary {
  details: Record<string, string>;
  note: string | null;
  version: number;
  residentId: string | null;
}
interface Listing {
  items: Summary[];
  total: number;
  counts: Record<string, number>;
}
interface Settings {
  enabled: boolean;
  dailyCodeLimit: number;
}

const get = <T,>(path: string) => request<ApiResponse<T>>('GET', path).then(unwrap);
const send = <T,>(method: 'POST' | 'PUT', path: string, body: unknown) =>
  request<ApiResponse<T>>(method, path, body)
    .then(unwrap)
    .catch((error: { code?: string }) => {
      const reason = error.code ? REASONS[error.code] : undefined;
      throw reason ? new Error(reason) : error;
    });

export function RegistrationsPage() {
  const [status, setStatus] = useState('SUBMITTED');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const listing = useAsync(
    () => get<Listing>(`/registrations${qs({ status, search, limit: 100 })}`),
    [status, search, revision],
  );
  const changed = () => setRevision((n) => n + 1);

  return (
    <>
      <SettingsCard />
      <section className="fin-card" aria-labelledby="reg-list">
        <h2 id="reg-list">Applications</h2>
        <div className="fin-actions">
          <Field label="Status">
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              {Object.entries(STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label} ({listing.data?.counts[value] ?? 0})
                </option>
              ))}
            </select>
          </Field>
          <Field label="Search name or phone">
            <input value={search} onChange={(e) => setSearch(e.target.value)} />
          </Field>
        </div>
        {listing.loading ? <LoadingState label="Loading applications…" /> : null}
        {listing.error ? <ErrorState message={listing.error} onRetry={listing.reload} /> : null}
        {listing.data?.items.length === 0 ? (
          <EmptyState title="No applications here" hint="Change the status filter to see others." />
        ) : null}
        <ul>
          {listing.data?.items.map((a) => (
            <li key={a.id}>
              <button type="button" className="outline-button" onClick={() => setSelected(a.id)}>
                {a.name || a.phone}
              </button>{' '}
              {a.phone} · {STATUS_LABELS[a.status]}
              {a.inRecords ? ' · already in your records' : ''}
            </li>
          ))}
        </ul>
      </section>
      {selected ? (
        <DetailCard key={`${selected}-${revision}`} id={selected} onChanged={changed} />
      ) : null}
    </>
  );
}

function SettingsCard() {
  const settings = useAsync(() => get<Settings>('/registrations/settings'), []);
  const action = useGuardedAction();
  const [limit, setLimit] = useState<string | null>(null);
  const save = (body: Partial<Settings>) =>
    void action.run(async () => {
      await send('PUT', '/registrations/settings', body);
      settings.reload();
    });
  const data = settings.data;
  if (!data)
    return settings.error ? (
      <ErrorState message={settings.error} onRetry={settings.reload} />
    ) : (
      <LoadingState label="Loading…" />
    );
  return (
    <section className="fin-card" aria-labelledby="reg-settings">
      <h2 id="reg-settings">New registrations are {data.enabled ? 'on' : 'off'}</h2>
      <p>Switching this off never affects existing residents or applications already sent.</p>
      <div className="fin-actions">
        <button
          type="button"
          className={data.enabled ? 'outline-button' : 'primary-button'}
          disabled={action.busy}
          onClick={() => save({ enabled: !data.enabled })}
        >
          {data.enabled ? 'Turn off' : 'Turn on'}
        </button>
        <Field label="Codes to new numbers per day">
          <input
            type="number"
            min={1}
            max={500}
            value={limit ?? String(data.dailyCodeLimit)}
            onChange={(e) => setLimit(e.target.value)}
          />
        </Field>
        <button
          type="button"
          className="outline-button"
          disabled={action.busy || limit === null}
          onClick={() => save({ dailyCodeLimit: Number(limit) })}
        >
          Save limit
        </button>
      </div>
      {action.error ? <p role="alert">{action.error}</p> : null}
    </section>
  );
}

const LABELS: Record<string, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  dateOfBirth: 'Date of birth',
  guardianName: 'Guardian',
  guardianRelation: 'Relation',
  guardianPhone: 'Guardian mobile',
  emergencyPhone: 'Emergency mobile',
  address: 'Permanent address',
  occupation: 'Occupation',
  institution: 'College or company',
  course: 'Course',
  year: 'Year',
  existingRoom: 'Room they say they live in',
  joiningDate: 'Joining date',
};

function DetailCard({ id, onChanged }: { id: string; onChanged: () => void }) {
  const detail = useAsync(() => get<Detail>(`/registrations/${id}`), [id]);
  const action = useGuardedAction();
  const [note, setNote] = useState('');
  const data = detail.data;
  if (!data)
    return detail.error ? (
      <ErrorState message={detail.error} onRetry={detail.reload} />
    ) : (
      <LoadingState label="Loading application…" />
    );
  const open = data.status === 'SUBMITTED' || data.status === 'UNDER_REVIEW';
  const post = (path: string, body: object) =>
    void action.run(async () => {
      await send('POST', `/registrations/${id}/${path}`, { version: data.version, ...body });
      onChanged();
    });

  return (
    <section className="fin-card" aria-labelledby="reg-detail">
      <h2 id="reg-detail">{data.name || data.phone}</h2>
      <dl className="ops-kv">
        <dt>Mobile (verified)</dt>
        <dd>{data.phone}</dd>
        <dt>Status</dt>
        <dd>{STATUS_LABELS[data.status]}</dd>
        {Object.entries(LABELS)
          .filter(([key]) => data.details[key])
          .map(([key, label]) => (
            <div key={key} style={{ display: 'contents' }}>
              <dt>{label}</dt>
              <dd>{data.details[key]}</dd>
            </div>
          ))}
        {data.note ? (
          <>
            <dt>Note sent</dt>
            <dd>{data.note}</dd>
          </>
        ) : null}
      </dl>
      {open && data.inRecords ? (
        <>
          <p>This person is already in your records. Approving only gives them portal access.</p>
          <button
            type="button"
            className="primary-button"
            disabled={action.busy}
            onClick={() => post('approve', {})}
          >
            Give portal access
          </button>
        </>
      ) : null}
      {open && !data.inRecords ? (
        <ApproveForm
          joiningDate={data.details.joiningDate ?? ''}
          busy={action.busy}
          onApprove={(plan) => post('approve', plan)}
        />
      ) : null}
      {open && !data.residentId ? (
        <>
          <Field label="Note to the applicant">
            <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <div className="fin-actions">
            {data.inRecords ? null : (
              <button
                type="button"
                className="outline-button"
                disabled={action.busy || !note.trim()}
                onClick={() => post('request-correction', { note })}
              >
                Ask for correction
              </button>
            )}
            <button
              type="button"
              className="outline-button"
              disabled={action.busy || !note.trim()}
              onClick={() => post('reject', { note })}
            >
              Reject
            </button>
          </div>
        </>
      ) : null}
      {action.error ? <p role="alert">{action.error}</p> : null}
    </section>
  );
}

function ApproveForm({
  joiningDate,
  busy,
  onApprove,
}: {
  joiningDate: string;
  busy: boolean;
  onApprove: (plan: Record<string, string>) => void;
}) {
  const beds = useAsync<BedRow[]>(() => freeBeds(opsApi.inventory), []);
  const [plan, setPlan] = useState({
    bedId: '',
    monthlyRent: '',
    depositRequired: '',
    openingBalance: '',
    joiningDate,
    stayEndDate: '',
  });
  const set = (key: keyof typeof plan, value: string) => setPlan((p) => ({ ...p, [key]: value }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onApprove(plan);
  };
  return (
    <form onSubmit={submit}>
      <h3>Approve and create the stay</h3>
      {beds.error ? <ErrorState message={beds.error} onRetry={beds.reload} /> : null}
      <Field label="Floor, room and bed">
        <select required value={plan.bedId} onChange={(e) => set('bedId', e.target.value)}>
          <option value="">{beds.loading ? 'Loading beds…' : 'Choose a bed'}</option>
          {beds.data?.map((b) => (
            <option key={b.id} value={b.id}>
              {b.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Monthly rent (₹)">
        <input
          required
          inputMode="decimal"
          value={plan.monthlyRent}
          onChange={(e) => set('monthlyRent', e.target.value)}
        />
      </Field>
      <Field label="Deposit required (₹, optional)">
        <input
          inputMode="decimal"
          value={plan.depositRequired}
          onChange={(e) => set('depositRequired', e.target.value)}
        />
      </Field>
      <Field label="Joining date">
        <input
          required
          type="date"
          value={plan.joiningDate}
          onChange={(e) => set('joiningDate', e.target.value)}
        />
      </Field>
      <Field label="Stay end date">
        <input
          required
          type="date"
          value={plan.stayEndDate}
          onChange={(e) => set('stayEndDate', e.target.value)}
        />
      </Field>
      <Field label="Opening balance owed (₹, optional)">
        <input
          inputMode="decimal"
          value={plan.openingBalance}
          onChange={(e) => set('openingBalance', e.target.value)}
        />
      </Field>
      <p className="fin-note">
        Opening balance means dues from before the joining month only. It is recorded as one unpaid
        invoice. Do not include rent for the joining month or later: that is billed as usual.
      </p>
      <button type="submit" className="primary-button" disabled={busy}>
        {busy ? 'Approving…' : 'Approve'}
      </button>
    </form>
  );
}
