// Hostels and Accounts. Hostel records, staff accounts and counts only: the API sends no resident details.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, post } from './api';
import {
  accessNote,
  actionLabel,
  ownerInput,
  profileInput,
  propertyInput,
  ROLE_LABELS,
  STATE_LABELS,
  type HostelState,
} from './logic';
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
  invitation: 'PENDING' | 'EXPIRED' | 'ACCEPTED' | 'DISABLED';
  invitationExpiresAt: string | null;
  activeSessions: number;
  hostel: { id: string; name: string; state: HostelState };
}

export interface PropertyRow {
  id: string;
  code: string;
  name: string;
  createdAt: string;
}

export interface Hostel extends HostelRow {
  publicId: string;
  suspension: { at: string; kind: string; reason: string } | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  createdAt: string;
  accounts: Account[];
  properties: PropertyRow[];
  onboarding: {
    ownerAssigned: boolean;
    ownerSignedIn: boolean;
    propertyAdded: boolean;
    roomsAdded: boolean;
    bedsAdded: boolean;
    activated: boolean;
  };
}

export interface Issued {
  temporaryPassword: string | null;
  expiresAt: string | null;
}

export function StatePill({ state }: { state: HostelState }) {
  return <span className={`admin-state admin-state-${state}`}>{STATE_LABELS[state]}</span>;
}

type Values = Record<string, string>;
export interface FieldSpec {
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
        Shown once and never stored. Give it to the person privately. It works for one sign-in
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

export const PROFILE_FIELDS: FieldSpec[] = [
  { name: 'name', label: 'Hostel name', required: true },
  { name: 'city', label: 'City' },
  { name: 'contactName', label: 'Contact name' },
  { name: 'contactPhone', label: 'Contact phone', type: 'tel' },
  { name: 'contactEmail', label: 'Contact e-mail', type: 'email' },
  { name: 'bedCapacity', label: 'Contracted beds (empty for unlimited)', type: 'number' },
];
export const OWNER_FIELDS: FieldSpec[] = [
  { name: 'ownerName', label: 'Name', required: true },
  { name: 'ownerEmail', label: 'E-mail', type: 'email', required: true },
];
export const PROPERTY_FIELDS: FieldSpec[] = [
  { name: 'code', label: 'Property code (short, unique in this hostel)', required: true },
  { name: 'propertyName', label: 'Property name', required: true },
];
export const OWNER_SCOPE =
  'An owner has full control of this hostel: every property, resident and payment in it, including the owner-only approvals.';
export const MANAGER_SCOPE =
  'A manager works across the whole hostel and all its properties day to day, but cannot do owner-only actions: authorising billing, changing rent, approving agreement wording, managing resident portal accounts, waiving notice periods or approving financial corrections. Access to a single property is not available yet.';

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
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

  return (
    <>
      <Heading title="Hostels" text="Every hostel on Nook. Counts only, no resident details." />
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
        <a className="primary-button" href="#/hostels/new">
          New customer
        </a>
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

export const STEPS: [string, string][] = [
  ['ownerAssigned', 'Owner account created'],
  ['ownerSignedIn', 'Owner signed in and chose a password'],
  ['propertyAdded', 'Property added'],
  ['roomsAdded', 'Rooms added by the owner'],
  ['bedsAdded', 'Beds added by the owner'],
  ['activated', 'Activated'],
];

export function HostelPage({ id }: { id: string }) {
  const hostel = useLoad<Hostel>(`/hostels/${encodeURIComponent(id)}`);
  const action = useSensitive();
  const [revision, setRevision] = useState(0);
  const reload = () => {
    hostel.load();
    setRevision((n) => n + 1);
  };
  const [panel, setPanel] = useState<
    'edit' | 'owner' | 'manager' | 'property' | 'activate' | 'suspend' | 'reactivate' | null
  >(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const send = (path: string, body: unknown, done: string) =>
    void action.run(async () => {
      await post(`/hostels/${encodeURIComponent(id)}/${path}`, body);
      setPanel(null);
      action.setNotice(done);
      reload();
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
            <button type="button" className="outline-button" onClick={() => setPanel('manager')}>
              Add manager
            </button>
            <button type="button" className="outline-button" onClick={() => setPanel('property')}>
              Add property
            </button>
            {data.state === 'ONBOARDING' ? (
              <>
                <a className="outline-button" href={`#/hostels/${data.id}/setup`}>
                  Continue setup
                </a>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => setPanel('activate')}
                >
                  Activate
                </button>
              </>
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
            <div className="admin-banner-suspended" role="alert">
              <strong>Suspended.</strong> Owners and managers cannot sign in.{' '}
              {data.suspension.kind === 'SECURITY' ? 'Security' : 'Commercial'} suspension since{' '}
              {when(data.suspension.at)}: {data.suspension.reason}
            </div>
          ) : data.state === 'ONBOARDING' ? (
            <p className="admin-note">
              Onboarding: not live yet. Registration and automatic rent invoices start when you
              activate it.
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
              text={OWNER_SCOPE}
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
                  reload();
                })
              }
            />
          ) : null}
          {panel === 'manager' ? (
            <PanelForm
              title="Add manager"
              text={MANAGER_SCOPE}
              fields={OWNER_FIELDS}
              submitLabel="Create account"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) =>
                void action.run(async () => {
                  const created = await post<Issued>(
                    `/hostels/${encodeURIComponent(id)}/managers`,
                    ownerInput(values),
                  );
                  setPanel(null);
                  setIssued(created);
                  reload();
                })
              }
            />
          ) : null}
          {panel === 'property' ? (
            <PanelForm
              title="Add property"
              text="A code and a name. The owner adds floors, rooms and beds in the Nook staff app."
              fields={PROPERTY_FIELDS}
              submitLabel="Add property"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) => send('properties', propertyInput(values), 'Property added.')}
            />
          ) : null}
          {panel === 'activate' ? (
            <PanelForm
              title={`Activate ${data.name}`}
              text="The hostel goes live: registration opens and automatic rent invoices start from this month."
              fields={[
                { name: 'confirmName', label: `Type "${data.name}" to confirm`, required: true },
              ]}
              submitLabel="Activate hostel"
              busy={action.busy}
              onCancel={() => setPanel(null)}
              onSubmit={(values) => send('activate', values, 'Hostel activated.')}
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
                  <strong>
                    {data.onboarding[key as keyof Hostel['onboarding']] ? 'Done' : 'To do'}
                  </strong>
                </li>
              ))}
            </ul>
          </section>
          <section className="admin-panel">
            <h2>Properties</h2>
            {data.properties.length === 0 ? (
              <p className="page-description">No property yet.</p>
            ) : (
              <ul className="admin-sessions">
                {data.properties.map((property) => (
                  <li key={property.id}>
                    <span>{property.name}</span>
                    <strong>{property.code}</strong>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <h2>Accounts</h2>
          <AccountTable accounts={data.accounts} reload={reload} />
          <h2>History</h2>
          <HistoryTable key={revision} id={data.id} />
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
              <td>{ROLE_LABELS[account.role] ?? account.role}</td>
              <td>
                {accessNote(account)}
                {account.invitation === 'PENDING' && account.invitationExpiresAt ? (
                  <>
                    <br />
                    <small>Invitation expires {when(account.invitationExpiresAt)}</small>
                  </>
                ) : null}
              </td>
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

interface HistoryEvent {
  id: string;
  occurredAt: string;
  action: string;
  actor: string | null;
  details: { kind?: string; reason?: string; fields?: string[]; role?: string };
}

const detailText = (event: HistoryEvent) =>
  [
    event.details.role ? (ROLE_LABELS[event.details.role] ?? event.details.role) : null,
    event.details.kind ? event.details.kind.toLowerCase() : null,
    event.details.fields?.length ? `changed: ${event.details.fields.join(', ')}` : null,
    event.details.reason ?? null,
  ]
    .filter(Boolean)
    .join(' · ');

/** What happened to this one hostel. Give it a new `key` to reload it. */
export function HistoryTable({ id }: { id: string }) {
  const events = useLoad<HistoryEvent[]>(`/hostels/${encodeURIComponent(id)}/history`);
  return (
    <Loaded state={events}>
      {(rows) =>
        rows.length === 0 ? (
          <p>No history yet.</p>
        ) : (
          <Table head={['When', 'What', 'By', 'Details']}>
            {rows.map((event) => (
              <tr key={event.id}>
                <td>{when(event.occurredAt)}</td>
                <td>{actionLabel(event.action)}</td>
                <td>{event.actor ?? '—'}</td>
                <td>{detailText(event) || '—'}</td>
              </tr>
            ))}
          </Table>
        )
      }
    </Loaded>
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
