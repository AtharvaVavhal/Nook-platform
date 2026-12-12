// V2.5c: module access, feature flags and capacity limits. Every change asks for a reason, and the API asks for a fresh second factor.
import { Lock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { post } from './api';
import { count, plural, type HostelState } from './logic';
import { StatePill } from './manage';
import { Heading } from './pages';
import { Bar, Loaded, useLoad, useSensitive } from './shared';

interface LimitValue {
  limit: number | null;
  used: number;
}
export interface LimitRow {
  id: string;
  name: string;
  state: HostelState;
  beds: LimitValue;
  properties: LimitValue;
  staff: LimitValue;
}
interface ModuleRow {
  key: string;
  name: string;
  description: string;
  kind: 'CORE' | 'OPTIONAL' | 'COMING_SOON';
  state: 'CORE' | 'ENABLED' | 'DISABLED' | 'COMING_SOON';
}
interface FeatureRow {
  key: string;
  name: string;
  description: string;
  globalState: FlagState;
  override: boolean | null;
  effective: boolean;
}
interface HostelControls {
  hostel: { id: string; name: string; state: HostelState };
  modules: ModuleRow[];
  features: FeatureRow[];
  limits: { beds: LimitValue; properties: LimitValue; staff: LimitValue };
}
type FlagState = 'OFF' | 'PILOT' | 'BETA' | 'ON';
interface Flag {
  key: string;
  name: string;
  description: string;
  defaultState: FlagState;
  state: FlagState;
  hostelsOn: number;
  hostelsOff: number;
}
const FLAG_LABEL: Record<FlagState, string> = {
  OFF: 'Off',
  PILOT: 'Pilot',
  BETA: 'Beta',
  ON: 'On',
};

function ReasonForm({
  busy,
  onSubmit,
  onCancel,
  children,
}: {
  busy: boolean;
  onSubmit: (reason: string) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const [reason, setReason] = useState('');
  return (
    <form
      className="pc-reason"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(reason.trim());
      }}
    >
      {children}
      <div className="auth-field">
        <label>
          Reason
          <input
            required
            minLength={5}
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <small>Kept in the audit log with the old and new value.</small>
      </div>
      <div className="auth-actions">
        <button type="button" className="outline-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary-button" disabled={busy}>
          Apply
        </button>
      </div>
    </form>
  );
}

/** A hostel to work on. The list is the limits table, which carries every hostel once. */
function HostelPicker({
  rows,
  value,
  onChange,
}: {
  rows: LimitRow[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <div className="auth-field pc-picker">
      <label>
        Hostel
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {rows.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function WithHostels({
  children,
}: {
  children: (rows: LimitRow[], id: string, pick: ReactNode) => ReactNode;
}) {
  const hostels = useLoad<LimitRow[]>('/controls/limits');
  const [chosen, setChosen] = useState('');
  return (
    <Loaded state={hostels}>
      {(rows) => {
        if (rows.length === 0) return <p>No hostels yet.</p>;
        const id = rows.some((r) => r.id === chosen) ? chosen : rows[0]!.id;
        return (
          <>{children(rows, id, <HostelPicker rows={rows} value={id} onChange={setChosen} />)}</>
        );
      }}
    </Loaded>
  );
}

// ------------------------------------------------------------------------------------------------ module access

const MODULE_STATE_LABEL = {
  CORE: 'Always on',
  ENABLED: 'On',
  DISABLED: 'Off',
  COMING_SOON: 'Coming soon',
} as const;

function ModuleList({ id }: { id: string }) {
  const state = useLoad<HostelControls>(`/hostels/${id}/controls`);
  const sensitive = useSensitive();
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      {sensitive.panels}
      <Loaded state={state}>
        {(c) => (
          <ul className="pc-list" aria-label="Modules">
            {c.modules.map((m) => (
              <li key={m.key} className="pc-row">
                <div className="pc-row-main">
                  <strong>{m.name}</strong>
                  <p>{m.description}</p>
                </div>
                <span className={`pc-pill pc-pill-${m.state}`}>
                  {m.state === 'CORE' ? <Lock size={12} aria-hidden="true" /> : null}
                  {MODULE_STATE_LABEL[m.state]}
                </span>
                {m.state === 'ENABLED' || m.state === 'DISABLED' ? (
                  <button
                    type="button"
                    className="outline-button"
                    onClick={() => setEditing(m.key)}
                  >
                    {m.state === 'ENABLED' ? 'Switch off' : 'Switch on'}
                  </button>
                ) : (
                  <span />
                )}
                {editing === m.key ? (
                  <ReasonForm
                    busy={sensitive.busy}
                    onCancel={() => setEditing(null)}
                    onSubmit={(reason) =>
                      void sensitive.run(async () => {
                        await post(`/hostels/${id}/modules`, {
                          module: m.key,
                          enabled: m.state === 'DISABLED',
                          reason,
                        });
                        setEditing(null);
                        sensitive.setNotice(
                          `${m.name} is now ${m.state === 'ENABLED' ? 'off' : 'on'} for ${c.hostel.name}.`,
                        );
                        state.load();
                      })
                    }
                  >
                    <p className="admin-note">
                      {m.state === 'ENABLED'
                        ? 'The hostel loses access at once. Its records are kept.'
                        : 'The hostel gets access again at once.'}
                    </p>
                  </ReasonForm>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </>
  );
}

export function ModuleAccessPage() {
  return (
    <>
      <Heading
        title="Module access"
        text="Which parts of Nook a hostel can use. Core modules are always on."
      />
      <WithHostels>
        {(_rows, id, pick) => (
          <>
            {pick}
            <ModuleList key={id} id={id} />
          </>
        )}
      </WithHostels>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ feature flags

/** Remounted by the page when a hostel override changes, so its counts stay true. */
function GlobalFlags() {
  const state = useLoad<Flag[]>('/controls/features');
  const sensitive = useSensitive();
  const [editing, setEditing] = useState<string | null>(null);
  const [next, setNext] = useState<FlagState>('OFF');
  return (
    <section className="admin-section" aria-labelledby="flags-global">
      <h2 id="flags-global">Availability</h2>
      <p className="admin-note">
        Pilot and Beta reach only the hostels that are given access below. A flag does nothing until
        the feature it names uses it, and it never replaces a permission or a check.
      </p>
      {sensitive.panels}
      <Loaded state={state}>
        {(flags) => (
          <ul className="pc-list">
            {flags.map((f) => (
              <li key={f.key} className="pc-row">
                <div className="pc-row-main">
                  <strong>{f.name}</strong> <code>{f.key}</code>
                  <p>{f.description}</p>
                  <p className="pc-meta">
                    {count(f.hostelsOn)} hostels given access · {count(f.hostelsOff)} held back
                  </p>
                </div>
                <span className={`pc-pill pc-flag-${f.state}`}>{FLAG_LABEL[f.state]}</span>
                <button
                  type="button"
                  className="outline-button"
                  onClick={() => {
                    setEditing(f.key);
                    setNext(f.state);
                  }}
                >
                  Change
                </button>
                {editing === f.key ? (
                  <ReasonForm
                    busy={sensitive.busy}
                    onCancel={() => setEditing(null)}
                    onSubmit={(reason) =>
                      void sensitive.run(async () => {
                        await post(`/controls/features/${f.key}`, { state: next, reason });
                        setEditing(null);
                        sensitive.setNotice(`${f.name} is now ${FLAG_LABEL[next]}.`);
                        state.load();
                      })
                    }
                  >
                    <div className="auth-field">
                      <label>
                        State
                        <select value={next} onChange={(e) => setNext(e.target.value as FlagState)}>
                          {(Object.keys(FLAG_LABEL) as FlagState[]).map((s) => (
                            <option key={s} value={s}>
                              {FLAG_LABEL[s]}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                  </ReasonForm>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </section>
  );
}

function HostelFeatures({ id, onChanged }: { id: string; onChanged: () => void }) {
  const state = useLoad<HostelControls>(`/hostels/${id}/controls`);
  const sensitive = useSensitive();
  const [editing, setEditing] = useState<string | null>(null);
  const [choice, setChoice] = useState('follow');
  return (
    <>
      {sensitive.panels}
      <Loaded state={state}>
        {(c) => (
          <ul className="pc-list">
            {c.features.map((f) => (
              <li key={f.key} className="pc-row">
                <div className="pc-row-main">
                  <strong>{f.name}</strong>
                  <p className="pc-meta">
                    Global: {FLAG_LABEL[f.globalState]} · this hostel:{' '}
                    {f.override === null
                      ? 'follows global'
                      : f.override
                        ? 'given access'
                        : 'held back'}
                  </p>
                </div>
                <span className={`pc-pill ${f.effective ? 'pc-pill-ENABLED' : 'pc-pill-DISABLED'}`}>
                  {f.effective ? 'Has it' : 'Does not have it'}
                </span>
                <button
                  type="button"
                  className="outline-button"
                  onClick={() => {
                    setEditing(f.key);
                    setChoice(f.override === null ? 'follow' : f.override ? 'on' : 'off');
                  }}
                >
                  Change
                </button>
                {editing === f.key ? (
                  <ReasonForm
                    busy={sensitive.busy}
                    onCancel={() => setEditing(null)}
                    onSubmit={(reason) =>
                      void sensitive.run(async () => {
                        await post(`/hostels/${id}/features/${f.key}`, {
                          enabled: choice === 'follow' ? null : choice === 'on',
                          reason,
                        });
                        setEditing(null);
                        sensitive.setNotice(`Saved for ${c.hostel.name}.`);
                        state.load();
                        onChanged();
                      })
                    }
                  >
                    <div className="auth-field">
                      <label>
                        For this hostel
                        <select value={choice} onChange={(e) => setChoice(e.target.value)}>
                          <option value="follow">Follow the global setting</option>
                          <option value="on">Give access</option>
                          <option value="off">Hold back</option>
                        </select>
                      </label>
                    </div>
                  </ReasonForm>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Loaded>
    </>
  );
}

export function FeatureFlagsPage() {
  const [version, setVersion] = useState(0);
  return (
    <>
      <Heading
        title="Feature flags"
        text="Switch features on for everyone, or for chosen hostels first."
      />
      <GlobalFlags key={version} />
      <section className="admin-section" aria-labelledby="flags-hostel">
        <h2 id="flags-hostel">Per hostel</h2>
        <p className="admin-note">The hostel's own setting wins over the global state.</p>
        <WithHostels>
          {(_rows, id, pick) => (
            <>
              {pick}
              <HostelFeatures key={id} id={id} onChanged={() => setVersion((v) => v + 1)} />
            </>
          )}
        </WithHostels>
      </section>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ capacity limits

function Usage({ value, one, many }: { value: LimitValue; one: string; many: string }) {
  const over = value.limit !== null && value.used > value.limit;
  const share = value.limit ? Math.min(100, Math.round((value.used / value.limit) * 100)) : 0;
  return (
    <div className="pc-usage">
      <span>
        {value.limit === null
          ? `${plural(value.used, one, many)} · unlimited`
          : `${count(value.used)} of ${count(value.limit)}`}
      </span>
      {value.limit !== null ? (
        <Bar
          className={`pc-meter${over ? ' pc-meter-over' : ''}`}
          parts={[{ value: value.used, tone: over ? 'over' : 'used' }]}
          total={value.limit}
          label={`${share}% of the limit used`}
        />
      ) : null}
      {over ? (
        <small>Over the limit. Existing records are kept; nothing new can be added.</small>
      ) : null}
    </div>
  );
}

function LimitsForm({ row, onDone }: { row: LimitRow; onDone: () => void }) {
  const sensitive = useSensitive();
  const [values, setValues] = useState({
    beds: row.beds.limit === null ? '' : String(row.beds.limit),
    properties: row.properties.limit === null ? '' : String(row.properties.limit),
    staff: row.staff.limit === null ? '' : String(row.staff.limit),
  });
  const field = (name: keyof typeof values, label: string) => (
    <div className="auth-field">
      <label>
        {label}
        <input
          inputMode="numeric"
          placeholder="Unlimited"
          value={values[name]}
          onChange={(e) => setValues({ ...values, [name]: e.target.value })}
        />
      </label>
    </div>
  );
  return (
    <div className="pc-edit">
      {sensitive.panels}
      <ReasonForm
        busy={sensitive.busy}
        onCancel={onDone}
        onSubmit={(reason) =>
          void sensitive.run(async () => {
            const num = (text: string) => (text.trim() === '' ? null : Number(text));
            await post(`/hostels/${row.id}/limits`, {
              beds: num(values.beds),
              properties: num(values.properties),
              staff: num(values.staff),
              reason,
            });
            onDone();
          })
        }
      >
        <p className="admin-note">
          Leave a box empty for unlimited. Lowering a limit never removes anything: it only stops
          new beds, properties and accounts.
        </p>
        <div className="pc-fields">
          {field('beds', 'Contracted beds')}
          {field('properties', 'Properties')}
          {field('staff', 'Staff accounts')}
        </div>
      </ReasonForm>
    </div>
  );
}

export function CapacityLimitsPage() {
  const state = useLoad<LimitRow[]>('/controls/limits');
  const [editing, setEditing] = useState<string | null>(null);
  return (
    <>
      <Heading
        title="Capacity limits"
        text="What each hostel is contracted for, against what it uses today."
      />
      <Loaded state={state}>
        {(rows) =>
          rows.length === 0 ? (
            <p>No hostels yet.</p>
          ) : (
            <div className="inventory-table-wrap" tabIndex={0}>
              <table className="inventory-table pc-limits">
                <thead>
                  <tr>
                    <th scope="col">Hostel</th>
                    <th scope="col">Beds</th>
                    <th scope="col">Properties</th>
                    <th scope="col">Staff accounts</th>
                    <th scope="col">
                      <span className="visually-hidden">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.flatMap((r) => [
                    <tr key={r.id}>
                      <td>
                        {r.name} <StatePill state={r.state} />
                      </td>
                      <td data-label="Beds">
                        <Usage value={r.beds} one="bed" many="beds" />
                      </td>
                      <td data-label="Properties">
                        <Usage value={r.properties} one="property" many="properties" />
                      </td>
                      <td data-label="Staff accounts">
                        <Usage value={r.staff} one="account" many="accounts" />
                      </td>
                      <td>
                        <button
                          type="button"
                          className="outline-button"
                          onClick={() => setEditing(r.id)}
                        >
                          Edit
                        </button>
                      </td>
                    </tr>,
                    editing === r.id ? (
                      <tr key={`${r.id}-edit`}>
                        <td colSpan={5}>
                          <LimitsForm
                            row={r}
                            onDone={() => {
                              setEditing(null);
                              state.load();
                            }}
                          />
                        </td>
                      </tr>
                    ) : null,
                  ])}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </>
  );
}
