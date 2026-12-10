// V2.5a: read-only organization, property and platform figures. Counts and business names only; the API sends nothing else.
import { useState, type ReactNode } from 'react';
import { count } from './logic';
import { StatePill, SearchBar } from './manage';
import { Heading } from './pages';
import { Loaded, useLoad, when } from './shared';
import type { HostelState } from './logic';

interface Inventory {
  rooms: number;
  bedCapacity: number;
  occupiedBeds: number;
  vacantBeds: number;
  outOfServiceBeds: number;
  occupancyPercent: number;
}
interface PropertyRow extends Inventory {
  id: string;
  name: string;
  code: string;
  createdAt: string;
}
interface OrganizationRow extends Inventory {
  id: string;
  name: string;
  state: HostelState;
  createdAt: string;
  propertyCount: number;
  activeResidents: number;
}
interface Paged<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
export interface Overview extends Inventory {
  asOf: string;
  organizations: {
    total: number;
    active: number;
    onboarding: number;
    suspended: number;
    disabled: number;
  };
  properties: number;
  activeResidents: number;
  recentOrganizations: {
    id: string;
    name: string;
    state: HostelState;
    createdAt: string;
    propertyCount: number;
  }[];
  revenue: { status: 'NOT_CONFIGURED' };
  subscriptions: { status: 'NOT_CONFIGURED' };
}
export interface Health {
  checkedAt: string;
  api: { status: string; environment: string; version: string | null; uptimeSeconds: number };
  database: { status: 'ok' | 'unavailable'; latencyMs: number };
  platform: { management: boolean };
  backups: { status: 'NOT_MONITORED' };
}

const percent = (n: number) => `${n}%`;
const openOrganization = (id: string) => `#/organizations/${id}`;

function Tile({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="summary-card">
      <div>
        <span className="card-label">{label}</span>
        <strong>{value}</strong>
        {note ? <p>{note}</p> : null}
      </div>
    </div>
  );
}

function Pager({
  data,
  noun,
  onPage,
}: {
  data: Paged<unknown>;
  noun: readonly [string, string];
  onPage: (page: number) => void;
}) {
  const last = Math.max(1, Math.ceil(data.total / data.pageSize));
  return (
    <nav className="admin-pager" aria-label="Pages">
      <span role="status">
        {count(data.total)} {data.total === 1 ? noun[0] : noun[1]} · page {data.page} of {last}
      </span>
      <button
        type="button"
        className="outline-button"
        disabled={data.page <= 1}
        onClick={() => onPage(data.page - 1)}
      >
        Previous
      </button>
      <button
        type="button"
        className="outline-button"
        disabled={data.page >= last}
        onClick={() => onPage(data.page + 1)}
      >
        Next
      </button>
    </nav>
  );
}

export function OverviewPage() {
  const state = useLoad<Overview>('/overview');
  return (
    <>
      <Heading
        title="Overview"
        text="Live totals across every organization that is not disabled. Counts only; no resident details."
      />
      <Loaded state={state}>{(o) => <OverviewView o={o} />}</Loaded>
    </>
  );
}

export function OverviewView({ o }: { o: Overview }) {
  return (
    <>
      <>
        <div className="summary-grid">
          <Tile
            label="Organizations"
            value={count(o.organizations.total)}
            note={`${count(o.organizations.active)} active · ${count(o.organizations.onboarding)} onboarding · ${count(o.organizations.suspended)} suspended · ${count(o.organizations.disabled)} disabled`}
          />
          <Tile label="Properties" value={count(o.properties)} />
          <Tile label="Rooms" value={count(o.rooms)} />
          <Tile
            label="Bed capacity"
            value={count(o.bedCapacity)}
            note="Every bed that is not archived"
          />
          <Tile label="Occupied beds" value={count(o.occupiedBeds)} />
          <Tile
            label="Vacant beds"
            value={count(o.vacantBeds)}
            note={`${count(o.outOfServiceBeds)} more out of service`}
          />
          <Tile
            label="Occupancy rate"
            value={percent(o.occupancyPercent)}
            note="Occupied of all beds"
          />
          <Tile label="Active residents" value={count(o.activeResidents)} />
          <Tile
            label="Revenue and subscriptions"
            value="Not configured"
            note="Subscription billing is not set up. No figure is estimated."
          />
        </div>
        <section className="admin-section" aria-labelledby="recent">
          <h2 id="recent">Recent organizations</h2>
          {o.recentOrganizations.length === 0 ? (
            <p>No organizations yet.</p>
          ) : (
            <div className="inventory-table-wrap" tabIndex={0}>
              <table className="inventory-table">
                <thead>
                  <tr>
                    <th scope="col">Organization</th>
                    <th scope="col">Status</th>
                    <th scope="col">Properties</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {o.recentOrganizations.map((row) => (
                    <tr key={row.id}>
                      <td>
                        <a href={openOrganization(row.id)}>{row.name}</a>
                      </td>
                      <td>
                        <StatePill state={row.state} />
                      </td>
                      <td>{count(row.propertyCount)}</td>
                      <td>{when(row.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="admin-note">Figures as of {when(o.asOf)}.</p>
        </section>
      </>
    </>
  );
}

export function OrganizationsPage() {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const list = useLoad<Paged<OrganizationRow>>(
    `/organizations?${new URLSearchParams({ query, status, page: String(page) })}`,
  );
  return (
    <>
      <Heading
        title="Organizations"
        text="Every organization on Nook. Read-only: names, status and counts."
      />
      <SearchBar
        label="Search by organization name"
        onSearch={(text) => {
          setQuery(text);
          setPage(1);
        }}
      >
        <select
          aria-label="Status"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
        >
          <option value="">Any status</option>
          <option value="ACTIVE">Active</option>
          <option value="ONBOARDING">Onboarding</option>
          <option value="SUSPENDED">Suspended</option>
          <option value="DISABLED">Disabled</option>
        </select>
      </SearchBar>
      <Loaded state={list}>
        {(data) =>
          data.items.length === 0 ? (
            <p>No organizations match.</p>
          ) : (
            <>
              <div className="inventory-table-wrap" tabIndex={0}>
                <table className="inventory-table">
                  <thead>
                    <tr>
                      <th scope="col">Organization</th>
                      <th scope="col">Status</th>
                      <th scope="col">Properties</th>
                      <th scope="col">Bed capacity</th>
                      <th scope="col">Active residents</th>
                      <th scope="col">Created</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.items.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <a href={openOrganization(row.id)}>{row.name}</a>
                        </td>
                        <td>
                          <StatePill state={row.state} />
                        </td>
                        <td>{count(row.propertyCount)}</td>
                        <td>{count(row.bedCapacity)}</td>
                        <td>{count(row.activeResidents)}</td>
                        <td>{when(row.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pager data={data} noun={['organization', 'organizations']} onPage={setPage} />
            </>
          )
        }
      </Loaded>
    </>
  );
}

export function OrganizationPage({ id }: { id: string }) {
  const state = useLoad<OrganizationRow & { properties: PropertyRow[] }>(`/organizations/${id}`);
  return (
    <Loaded state={state}>
      {(o) => (
        <>
          <Heading title={o.name} text="Read-only summary. Counts only; no resident details." />
          <p>
            <a className="admin-back" href="#/organizations">
              ← All organizations
            </a>
          </p>
          <section className="admin-panel">
            <h2>Summary</h2>
            <dl className="admin-facts">
              <dt>Status</dt>
              <dd>
                <StatePill state={o.state} />
              </dd>
              <dt>Created</dt>
              <dd>{when(o.createdAt)}</dd>
              <dt>Properties</dt>
              <dd>{count(o.propertyCount)}</dd>
              <dt>Rooms</dt>
              <dd>{count(o.rooms)}</dd>
              <dt>Bed capacity</dt>
              <dd>{count(o.bedCapacity)}</dd>
              <dt>Occupied / vacant</dt>
              <dd>
                {count(o.occupiedBeds)} / {count(o.vacantBeds)}
                {o.outOfServiceBeds ? ` (${count(o.outOfServiceBeds)} out of service)` : ''}
              </dd>
              <dt>Occupancy rate</dt>
              <dd>{percent(o.occupancyPercent)}</dd>
              <dt>Active residents</dt>
              <dd>{count(o.activeResidents)}</dd>
            </dl>
          </section>
          <section className="admin-section" aria-labelledby="properties">
            <h2 id="properties">Properties</h2>
            {o.properties.length === 0 ? (
              <p>No properties yet.</p>
            ) : (
              <PropertyTable rows={o.properties} />
            )}
          </section>
        </>
      )}
    </Loaded>
  );
}

export function PropertyTable({
  rows,
}: {
  rows: (PropertyRow & { organization?: { id: string; name: string } })[];
}) {
  return (
    <div className="inventory-table-wrap" tabIndex={0}>
      <table className="inventory-table">
        <thead>
          <tr>
            <th scope="col">Property</th>
            {rows[0]?.organization ? <th scope="col">Organization</th> : null}
            <th scope="col">Rooms</th>
            <th scope="col">Beds</th>
            <th scope="col">Occupied</th>
            <th scope="col">Vacant</th>
            <th scope="col">Out of service</th>
            <th scope="col">Occupancy</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <td>
                {row.name} <small>{row.code}</small>
              </td>
              {row.organization ? (
                <td>
                  <a href={openOrganization(row.organization.id)}>{row.organization.name}</a>
                </td>
              ) : null}
              <td>{count(row.rooms)}</td>
              <td>{count(row.bedCapacity)}</td>
              <td>{count(row.occupiedBeds)}</td>
              <td>{count(row.vacantBeds)}</td>
              <td>{count(row.outOfServiceBeds)}</td>
              <td>{percent(row.occupancyPercent)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PropertiesPage() {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const list = useLoad<Paged<PropertyRow & { organization: { id: string; name: string } }>>(
    `/properties?${new URLSearchParams({ query, page: String(page) })}`,
  );
  return (
    <>
      <Heading
        title="Properties"
        text="Every property across all organizations. Read-only counts."
      />
      <SearchBar
        label="Search by property or organization"
        onSearch={(text) => {
          setQuery(text);
          setPage(1);
        }}
      />
      <Loaded state={list}>
        {(data) =>
          data.items.length === 0 ? (
            <p>No properties match.</p>
          ) : (
            <>
              <PropertyTable rows={data.items} />
              <Pager data={data} noun={['property', 'properties']} onPage={setPage} />
            </>
          )
        }
      </Loaded>
    </>
  );
}

const uptime = (seconds: number) =>
  seconds < 3600
    ? `${Math.floor(seconds / 60)} min`
    : `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;

export function HealthPage() {
  const state = useLoad<Health>('/health');
  return (
    <>
      <Heading title="System health" text="What the API can see about itself right now." />
      <Loaded state={state}>{(h) => <HealthView h={h} onRefresh={state.load} />}</Loaded>
    </>
  );
}

export function HealthView({ h, onRefresh }: { h: Health; onRefresh: () => void }) {
  return (
    <>
      <>
        <div className="summary-grid">
          <Tile
            label="API"
            value={h.api.status === 'ok' ? 'Running' : h.api.status}
            note={`${h.api.environment} · version ${h.api.version ?? 'unknown'} · up ${uptime(h.api.uptimeSeconds)}`}
          />
          <Tile
            label="Database"
            value={h.database.status === 'ok' ? 'Reachable' : 'Unavailable'}
            note={`Answered in ${h.database.latencyMs} ms`}
          />
          <Tile
            label="Customer management"
            value={h.platform.management ? 'On' : 'Off'}
            note="Creating or changing organizations and accounts"
          />
          <Tile
            label="Backups"
            value="Not monitored here"
            note="The API cannot see the backup jobs. Check them in Railway."
          />
        </div>
        <p className="admin-note">Checked {when(h.checkedAt)}.</p>
        <button type="button" className="outline-button" onClick={onRefresh}>
          Check again
        </button>
      </>
    </>
  );
}
