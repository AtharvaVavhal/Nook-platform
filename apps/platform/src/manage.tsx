// Hostels and Accounts. Hostel records, staff accounts and counts only: the API sends no resident details.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, post } from './api';
import { accessNote, ownerInput, profileInput, STATE_LABELS, type HostelState } from './logic';
import { Heading } from './pages';
import { Loaded, useLoad, useSensitive, when } from './shared';

interface HostelRow {
  id: string;
  name: string;
  city: string | null;
  state: HostelState;
  bedCapacity: number | null;
  rooms: number;
  beds: number;
  activeResidents: number;
}

export interface Account {
  userId: string;
  name: string;
  email: string;
  role: string;
  access: string;
  status: string;
  lastLoginAt: string | null;
  passwordChangeRequired: boolean;
  temporaryPasswordExpired: boolean;
  activeSessions: number;
  hostel: { id: string; name: string; state: HostelState };
}

interface Hostel extends HostelRow {
  publicId: string;
  suspension: { at: string; kind: string; reason: string } | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  createdAt: string;
  accounts: Account[];
  onboarding: Record<string, boolean>;
}

interface Issued {
  temporaryPassword: string | null;
  expiresAt: string | null;
}

export function StatePill({ state }: { state: HostelState }) {
  return <span className={`admin-state admin-state-${state}`}>{STATE_LABELS[state]}</span>;
}

type Values = Record<string, string>;
interface FieldSpec {
  name: string;
  label: string;
  type?: string;
  required?: boolean;
  options?: [string, string][];
}

/** A form in a panel. Destructive actions use it as their confirmation step. */
export function PanelForm({
  title,
  text,
  fields,
  initial = {},
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  title: string;
  text?: string;
  fields: FieldSpec[];
  initial?: Values;
  submitLabel: string;
  busy: boolean;
  onSubmit: (values: Values) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Values>(initial);
  const ref = useRef<HTMLFormElement>(null);
  // A block body: newer browsers return a promise from scrollIntoView, which React would treat as a clean-up.
  useEffect(() => {
    void ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  return (
    <form
      ref={ref}
      className="admin-panel"
      aria-label={title}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        onSubmit(values);
      }}
    >
      <h2>{title}</h2>
      {text ? <p className="page-description">{text}</p> : null}
      {fields.map((field) => {
        const shared = {
          required: field.required ?? false,
          value: values[field.name] ?? '',
          onChange: (event: { target: { value: string } }) =>
            setValues((all) => ({ ...all, [field.name]: event.target.value })),
        };
        return (
          <div className="auth-field" key={field.name}>
            <label>
              {field.label}
              {field.options ? (
                <select {...shared}>
                  <option value="">Choose…</option>
                  {field.options.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              ) : (
                <input type={field.type ?? 'text'} autoComplete="off" {...shared} />
              )}
            </label>
          </div>
        );
      })}
      <div className="auth-actions">
        <button type="button" className="outline-button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="primary-button" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

export function TemporaryPassword({ issued, onDone }: { issued: Issued; onDone: () => void }) {
  return (
    <div className="admin-panel" role="status">
      <h2>Temporary password</h2>
      <p className="page-description">
        Shown once. Give it to the owner privately. It works for one sign-in
        {issued.expiresAt ? `, before ${when(issued.expiresAt)}` : ''}; they then choose their own.
      </p>
      <p className="admin-password">
        <code>{issued.temporaryPassword}</code>
      </p>
      <button type="button" className="primary-button" onClick={onDone}>
        I have passed it on
      </button>
    </div>
  );
}

const PROFILE_FIELDS: FieldSpec[] = [
  { name: 'name', label: 'Hostel name', required: true },
  { name: 'city', label: 'City' },
  { name: 'contactName', label: 'Contact name' },
  { name: 'contactPhone', label: 'Contact phone', type: 'tel' },
  { name: 'contactEmail', label: 'Contact e-mail', type: 'email' },
  { name: 'bedCapacity', label: 'Bed capacity', type: 'number' },
];
const OWNER_FIELDS: FieldSpec[] = [
  { name: 'ownerName', label: 'Owner name', required: true },
  { name: 'ownerEmail', label: 'Owner e-mail', type: 'email', required: true },
];

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="inventory-table-wrap" tabIndex={0}>
      <table className="inventory-table">
        <thead>
          <tr>
            {head.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Search box state that only reloads when submitted. */
export function SearchBar({
  label,
  onSearch,
  children,
}: {
  label: string;
  onSearch: (query: string) => void;
  children?: ReactNode;
}) {
  const [text, setText] = useState('');
  return (
    <form
      className="admin-toolbar"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        onSearch(text.trim());
      }}
    >
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="outline-button">
        Search
      </button>
      {children}
    </form>
  );
}

export function HostelsPage() {
  const [query, setQuery] = useState('');
  const [state, setState] = useState('');
  const list = useLoad<HostelRow[]>(`/hostels?${new URLSearchParams({ query, state })}`);
  const action = useSensitive();
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<(Issued & { id: string }) | null>(null);
  const open = (id: string) => (window.location.hash = `#/hostels/${id}`);

  return (
    <>
      <Heading title="Hostels" text="Every hostel on Nook. Counts only, no resident details." />
      {action.panels}
      {issued ? <TemporaryPassword issued={issued} onDone={() => open(issued.id)} /> : null}
      {creating ? (
        <PanelForm
          title="New hostel"
          text="The hostel starts in onboarding. Registration and automatic rent invoices begin when you activate it."
          fields={[...PROFILE_FIELDS, ...OWNER_FIELDS]}
          submitLabel="Create hostel"
          busy={action.busy}
          onCancel={() => setCreating(false)}
          onSubmit={(values) =>
            void action.run(async () => {
              const created = await post<Issued & { id: string }>('/hostels', {
                ...profileInput(values),
                owner: ownerInput(values),
              });
              setCreating(false);
              setIssued(created);
              list.load();
            })
          }
        />
      ) : null}
      <SearchBar label="Search by name or city" onSearch={setQuery}>
        <select
          aria-label="Status"
          value={state}
          onChange={(event) => setState(event.target.value)}
        >
          <option value="">All statuses</option>
          {Object.entries(STATE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <button type="button" className="primary-button" onClick={() => setCreating(true)}>
          New hostel
        </button>
      </SearchBar>
      <Loaded state={list}>
        {(rows) =>
          rows.length === 0 ? (
            <p>No hostels match.</p>
          ) : (
            <Table head={['Hostel', 'Status', 'City', 'Rooms', 'Beds', 'Capacity', 'Residents']}>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <a href={`#/hostels/${row.id}`}>{row.name}</a>
                  </td>
                  <td>
                    <StatePill state={row.state} />
                  </td>
                  <td>{row.city ?? '—'}</td>
                  <td>{row.rooms}</td>
                  <td>{row.beds}</td>
                  <td>{row.bedCapacity ?? '—'}</td>
                  <td>{row.activeResidents}</td>
                </tr>
              ))}
            </Table>
          )
        }
      </Loaded>
    </>
  );
}

const STEPS: [string, string][] = [
  ['ownerAssigned', 'Owner assigned'],
  ['ownerSignedIn', 'Owner signed in and chose a password'],
  ['roomsAdded', 'Rooms added'],
  ['bedsAdded', 'Beds added'],
  ['activated', 'Activated'],
];

export function HostelPage({ id }: { id: string }) {
  const hostel = useLoad<Hostel>(`/hostels/${encodeURIComponent(id)}`);
  const action = useSensitive();
  const [panel, setPanel] = useState<'edit' | 'owner' | 'suspend' | 'reactivate' | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const send = (path: string, body: unknown, done: string) =>
    void action.run(async () => {
      await post(`/hostels/${encodeURIComponent(id)}/${path}`, body);
      setPanel(null);
      action.setNotice(done);
      hostel.load();
    });

  return (
    <Loaded state={hostel}>
      {(data) => (
        <>
          <p>
            <a className="auth-link" href="#/hostels">
              All hostels
            </a>
          </p>
          <Heading title={data.name} text={data.city ?? 'No city recorded.'} />
          {action.panels}
          {issued ? <TemporaryPassword issued={issued} onDone={() => setIssued(null)} /> : null}
          <div className="admin-toolbar">
            <StatePill state={data.state} />
            <button type="button" className="outline-button" onClick={() => setPanel('edit')}>
              Edit details
            </button>
            <button type="button" className="outline-button" onClick={() => setPanel('owner')}>
              Add owner
            </button>
            {data.state === 'ONBOARDING' ? (
              <button
                type="button"
                className="primary-button"
                disabled={action.busy}
                onClick={() => send('activate', {}, 'Hostel activated.')}
              >
                Activate
              </button>
            ) : null}
            {data.state === 'SUSPENDED' ? (
              <button
                type="button"
                className="primary-button"
                onClick={() => setPanel('reactivate')}
              >
                Reactivate
              </button>
            ) : data.state !== 'DISABLED' ? (
              <button type="button" className="outline-button" onClick={() => setPanel('suspend')}>
                Suspend
              </button>
            ) : null}
          </div>
          {data.suspension ? (
            <p className="auth-form-error">
              {data.suspension.kind === 'SECURITY' ? 'Security' : 'Commercial'} suspension since{' '}
              {when(data.suspension.at)}: {data.suspension.reason}
            </p>
          ) : null}
          {panel === 'edit' ? (
            <PanelForm
              title="Edit details"
              fields={PROFILE_FIELDS}
              initial={Object.fromEntries(
                PROFILE_FIELDS.map((f) => [f.name, String(data[f.name as keyof Hostel] ?? '')]),
              )}
              submitLabel="Save"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) => send('profile', profileInput(values), 'Details saved.')}
            />
          ) : null}
          {panel === 'owner' ? (
            <PanelForm
              title="Add owner"
              text="Creates a new owner account for this hostel. An owner has full control of it."
              fields={OWNER_FIELDS}
              submitLabel="Create account"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) =>
                void action.run(async () => {
                  const created = await post<Issued>(
                    `/hostels/${encodeURIComponent(id)}/owners`,
                    ownerInput(values),
                  );
                  setPanel(null);
                  setIssued(created);
                  hostel.load();
                })
              }
            />
          ) : null}
          {panel === 'suspend' ? (
            <PanelForm
              title={`Suspend ${data.name}`}
              text="Owners and managers are signed out and cannot sign in. Residents can still read their records. Registration and automatic rent invoices stop. Nothing is deleted."
              fields={[
                {
                  name: 'kind',
                  label: 'Kind',
                  required: true,
                  options: [
                    ['COMMERCIAL', 'Commercial (subscription)'],
                    ['SECURITY', 'Emergency security'],
                  ],
                },
                { name: 'reason', label: 'Reason (recorded)', required: true },
                { name: 'confirmName', label: `Type "${data.name}" to confirm`, required: true },
              ]}
              submitLabel="Suspend hostel"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) => send('suspend', values, 'Hostel suspended.')}
            />
          ) : null}
          {panel === 'reactivate' ? (
            <PanelForm
              title={`Reactivate ${data.name}`}
              text="Sign-in works again. Automatic rent invoices restart from the current month; months missed while suspended are not billed automatically."
              fields={[{ name: 'reason', label: 'Reason (recorded)', required: true }]}
              submitLabel="Reactivate hostel"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) => send('reactivate', values, 'Hostel reactivated.')}
            />
          ) : null}
          <section className="admin-panel">
            <h2>Details</h2>
            <dl className="admin-facts">
              <dt>Contact</dt>
              <dd>
                {[data.contactName, data.contactPhone, data.contactEmail]
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </dd>
              <dt>Rooms / beds / capacity</dt>
              <dd>
                {data.rooms} / {data.beds} / {data.bedCapacity ?? '—'}
              </dd>
              <dt>Active residents</dt>
              <dd>{data.activeResidents}</dd>
              <dt>Created</dt>
              <dd>{when(data.createdAt)}</dd>
            </dl>
          </section>
          <section className="admin-panel">
            <h2>Onboarding</h2>
            <ul className="admin-sessions">
              {STEPS.map(([key, label]) => (
                <li key={key}>
                  <span>{label}</span>
                  <strong>{data.onboarding[key] ? 'Done' : 'To do'}</strong>
                </li>
              ))}
            </ul>
          </section>
          <h2>Accounts</h2>
          <AccountTable accounts={data.accounts} reload={hostel.load} />
        </>
      )}
    </Loaded>
  );
}

const CONFIRM = {
  'reset-access': {
    label: 'Reset access',
    text: 'Issues a new temporary password and signs the person out everywhere.',
  },
  disable: { label: 'Disable', text: 'The person is signed out and cannot sign in.' },
  enable: { label: 'Reactivate', text: 'The person can sign in again.' },
  'revoke-sessions': { label: 'End sessions', text: 'Signs the person out on every device.' },
} as const;
type Operation = keyof typeof CONFIRM;

export function AccountTable({ accounts, reload }: { accounts: Account[]; reload: () => void }) {
  const action = useSensitive();
  const [chosen, setChosen] = useState<{ account: Account; operation: Operation } | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);

  return (
    <>
      {action.panels}
      {issued ? <TemporaryPassword issued={issued} onDone={() => setIssued(null)} /> : null}
      {chosen ? (
        <PanelForm
          key={chosen.account.userId + chosen.operation}
          title={`${CONFIRM[chosen.operation].label}: ${chosen.account.email}`}
          text={CONFIRM[chosen.operation].text}
          fields={[]}
          submitLabel={CONFIRM[chosen.operation].label}
          busy={action.busy}
          onCancel={() => setChosen(null)}
          onSubmit={() =>
            void action.run(async () => {
              const { account, operation } = chosen;
              const result = await api<Issued | undefined>(
                `/accounts/${encodeURIComponent(account.userId)}/${operation}`,
                undefined,
                'POST',
              );
              setChosen(null);
              if (result?.temporaryPassword) setIssued(result);
              else action.setNotice('Done.');
              reload();
            })
          }
        />
      ) : null}
      {accounts.length === 0 ? (
        <p>No accounts match.</p>
      ) : (
        <Table head={['Person', 'Hostel', 'Role', 'Status', 'Last sign-in', 'Actions']}>
          {accounts.map((account) => (
            <tr key={`${account.userId}-${account.hostel.id}`}>
              <td>
                <strong>{account.name}</strong>
                <br />
                <small>{account.email}</small>
              </td>
              <td>
                <a href={`#/hostels/${account.hostel.id}`}>{account.hostel.name}</a>
              </td>
              <td>{account.role === 'OWNER' ? 'Owner' : 'Property manager'}</td>
              <td>{accessNote(account)}</td>
              <td>{account.lastLoginAt ? when(account.lastLoginAt) : 'Never'}</td>
              <td>
                <div className="admin-row-actions">
                  {(Object.keys(CONFIRM) as Operation[])
                    .filter((operation) =>
                      account.status === 'ACTIVE'
                        ? operation !== 'enable'
                        : operation !== 'disable',
                    )
                    .map((operation) => (
                      <button
                        type="button"
                        className="auth-link"
                        key={operation}
                        onClick={() => setChosen({ account, operation })}
                      >
                        {CONFIRM[operation].label}
                      </button>
                    ))}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

export function AccountsPage() {
  const [query, setQuery] = useState('');
  const list = useLoad<Account[]>(`/accounts?${new URLSearchParams({ query })}`);
  return (
    <>
      <Heading
        title="Accounts"
        text="Owner and staff accounts. To add an owner, open the hostel."
      />
      <SearchBar label="Search by name, e-mail or hostel" onSearch={setQuery} />
      <Loaded state={list}>
        {(accounts) => <AccountTable accounts={accounts} reload={list.load} />}
      </Loaded>
    </>
  );
}
