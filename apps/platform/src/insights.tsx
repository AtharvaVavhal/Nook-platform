// V2.5a: read-only organization, property and platform figures. Counts and business names only; the API sends nothing else.
import { useState, type ReactNode } from 'react';
import { count, plural } from './logic';
import { StatePill, SearchBar } from './manage';
import { OverviewBackups } from './operations';
import { Heading } from './pages';
import { Bar, Loaded, useLoad, when } from './shared';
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

const percent = (n: number) => `${n}%`;
const openOrganization = (id: string) => `#/organizations/${id}`;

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
        text="Live totals across every hostel that is not disabled. Counts only; no resident details."
      />
      <Loaded state={state}>{(o) => <OverviewView o={o} />}</Loaded>
    </>
  );
}

function Card({ label, value, note }: { label: string; value: ReactNode; note?: string }) {
  return (
    <div className="pc-card">
      <span>{label}</span>
      <strong>{value}</strong>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

/** Occupied and out-of-service beds as one bar. Vacant is the part of the track that is left. */
export function OccupancyBar({ i, className }: { i: Inventory; className?: string }) {
  return (
    <Bar
      className={className ?? 'pc-bar'}
      total={i.bedCapacity}
      parts={[
        { value: i.occupiedBeds, tone: 'used' },
        { value: i.outOfServiceBeds, tone: 'out' },
      ]}
      label={`${count(i.occupiedBeds)} occupied, ${count(i.vacantBeds)} vacant, ${count(i.outOfServiceBeds)} out of service`}
    />
  );
}

function OrganizationBreakdown() {
  const state = useLoad<Paged<OrganizationRow>>('/organizations?pageSize=100');
  return (
    <section className="pc-panel" aria-labelledby="by-org">
      <header>
        <h2 id="by-org">Organizations</h2>
        <a href="#/organizations">All organizations</a>
      </header>
      <Loaded state={state}>
        {(data) => {
          const rows = [...data.items].sort((a, b) => b.bedCapacity - a.bedCapacity).slice(0, 8);
          return rows.length === 0 ? (
            <p>No organizations yet.</p>
          ) : (
            <ul className="pc-breakdown">
              {rows.map((r) => (
                <li key={r.id}>
                  <a href={openOrganization(r.id)}>{r.name}</a>
                  <StatePill state={r.state} />
                  <span className="pc-num">
                    {plural(r.propertyCount, 'property', 'properties')}
                  </span>
                  <span className="pc-num">{plural(r.bedCapacity, 'bed', 'beds')}</span>
                  <OccupancyBar i={r} className="pc-bar pc-bar-small" />
                  <span className="pc-num">{percent(r.occupancyPercent)}</span>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </section>
  );
}

function PropertyBreakdown() {
  const state = useLoad<Paged<PropertyRow & { organization: { id: string; name: string } }>>(
    '/properties?pageSize=100',
  );
  return (
    <section className="pc-panel" aria-labelledby="by-prop">
      <header>
        <h2 id="by-prop">Properties</h2>
        <a href="#/properties">All properties</a>
      </header>
      <Loaded state={state}>
        {(data) => {
          const rows = [...data.items].sort((a, b) => b.bedCapacity - a.bedCapacity).slice(0, 8);
          return rows.length === 0 ? (
            <p>No properties yet.</p>
          ) : (
            <ul className="pc-breakdown">
              {rows.map((r) => (
                <li key={r.id}>
                  <span>
                    {r.name} <small>{r.organization.name}</small>
                  </span>
                  <span className="pc-num">{plural(r.rooms, 'room', 'rooms')}</span>
                  <span className="pc-num">{plural(r.bedCapacity, 'bed', 'beds')}</span>
                  <OccupancyBar i={r} className="pc-bar pc-bar-small" />
                  <span className="pc-num">{percent(r.occupancyPercent)}</span>
                </li>
              ))}
            </ul>
          );
        }}
      </Loaded>
    </section>
  );
}

export function OverviewView({ o }: { o: Overview }) {
  return (
    <>
      <div className="pc-cards">
        <Card
          label="Organizations"
          value={count(o.organizations.total)}
          note={`${count(o.organizations.active)} active · ${count(o.organizations.onboarding)} onboarding · ${count(o.organizations.suspended)} suspended`}
        />
        <Card label="Properties" value={count(o.properties)} note={`${count(o.rooms)} rooms`} />
        <Card label="Active residents" value={count(o.activeResidents)} />
        <Card label="Occupancy" value={percent(o.occupancyPercent)} note="Occupied of all beds" />
      </div>
      <section className="pc-panel" aria-labelledby="beds">
        <header>
          <h2 id="beds">Beds</h2>
          <span className="pc-num">{count(o.bedCapacity)} in total</span>
        </header>
        <OccupancyBar i={o} className="pc-bar pc-bar-large" />
        <ul className="pc-legend">
          <li>
            <span className="pc-dot pc-dot-used" aria-hidden="true" />
            Occupied <strong>{count(o.occupiedBeds)}</strong>
          </li>
          <li>
            <span className="pc-dot pc-dot-vacant" aria-hidden="true" />
            Vacant <strong>{count(o.vacantBeds)}</strong>
          </li>
          <li>
            <span className="pc-dot pc-dot-out" aria-hidden="true" />
            Out of service <strong>{count(o.outOfServiceBeds)}</strong>
          </li>
        </ul>
      </section>
      <OverviewBackups />
      <div className="pc-two">
        <OrganizationBreakdown />
        <PropertyBreakdown />
      </div>
      <p className="admin-note">
        Revenue and subscriptions: not configured, so no figure is shown. Figures as of{' '}
        {when(o.asOf)}.
      </p>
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
