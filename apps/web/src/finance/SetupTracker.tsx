import { useState, type FormEvent } from 'react';
import '../ops/ops.css';
import { useAuth } from '../auth/AuthContext';
import { percentText } from '../ops/onboardingTracker';
import { opsApi } from '../ops/opsApi';
import { opsLinks } from '../ops/opsRoute';
import { Field, Tag, useGuardedAction } from '../ops/ui';
import { financeApi } from './financeApi';
import { formatMoney, monthLabel } from './financeFormat';
import { coverageText } from './MoneyStates';
import { EmptyState, ErrorState, LoadingState, Pager, Stat, useAsync } from './shared';

interface TrackerProps {
  /** Opened from a "View N residents" link: only pending residents, of this property if one is named. */
  pendingOnly?: boolean | undefined;
  propertyId?: string | undefined;
}

export function SetupTracker(props: TrackerProps) {
  const { state } = useAuth();
  if (state.status !== 'authenticated') return null;
  if (state.user.role !== 'OWNER')
    return <p className="fin-note">Only the owner can view and manage financial setup.</p>;
  return <Tracker {...props} />;
}

function Tracker({ pendingOnly, propertyId: initialProperty }: TrackerProps) {
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState('');
  const [setupStatus, setSetupStatus] = useState(pendingOnly ? 'PENDING' : '');
  const [propertyId, setPropertyId] = useState(initialProperty ?? '');
  const [floorId, setFloorId] = useState('');
  const { data, loading, error, reload } = useAsync(
    () =>
      financeApi.setupTracker({
        page,
        limit: 20,
        search: applied,
        setupStatus,
        propertyId,
        floorId,
      }),
    [page, applied, setupStatus, propertyId, floorId],
  );
  const properties = useAsync(() => opsApi.inventory.properties.list(), []);
  const floors = useAsync(
    () => (propertyId ? opsApi.inventory.floors.list(propertyId) : Promise.resolve([])),
    [propertyId],
  );
  const download = useGuardedAction();
  const change = (apply: () => void) => {
    setPage(1);
    apply();
  };

  async function downloadSheet() {
    await download.run(async () => {
      const sheet = await financeApi.setupSheet();
      // The byte-order mark makes Excel read Indian-language names correctly.
      const url = URL.createObjectURL(
        new Blob(['﻿', sheet.content], { type: 'text/csv;charset=utf-8' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = sheet.filename;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }

  return (
    <section aria-labelledby="fin-setup-title">
      <div className="fin-card-head">
        <h2 id="fin-setup-title">Financial setup</h2>
        <button
          type="button"
          className="outline-button"
          disabled={download.busy || data?.summary.pending === 0}
          onClick={() => void downloadSheet()}
        >
          {download.busy ? 'Preparing…' : 'Download setup sheet'}
        </button>
      </div>
      <p className="fin-note">
        Counts everyone with a current stay, with or without portal access. The sheet lists pending
        residents with every amount blank. It contains names: share it only with management.
      </p>
      {download.error ? <ErrorState message={download.error} /> : null}
      {data && data.summary.pending > 0 && setupStatus === 'PENDING' ? (
        <p className="res-pending-lede">
          {coverageText(data.summary).done} {coverageText(data.summary).pending}
        </p>
      ) : null}
      {data ? (
        <>
          <div className="fin-stats res-stats" aria-label="Financial setup summary">
            <Stat label="Eligible residents" value={String(data.summary.eligible)} />
            <Stat label="Setup pending" value={String(data.summary.pending)} />
            <Stat label="Setup completed" value={String(data.summary.completed)} tone="success" />
            <Stat label="Billing readiness" value={percentText(data.summary.readinessPercent)} />
          </div>
          <p className="res-progress">
            <span>
              Ready for billing: <strong>{percentText(data.summary.readinessPercent)}</strong>
            </span>
            <progress max={100} value={data.summary.readinessPercent} aria-hidden="true" />
          </p>
        </>
      ) : null}
      <form
        className="fin-toolbar"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          change(() => setApplied(search.trim()));
        }}
      >
        <Field label="Search">
          <input
            value={search}
            placeholder="Name or phone"
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        <Field label="Property">
          <select
            value={propertyId}
            onChange={(e) =>
              change(() => {
                setPropertyId(e.target.value);
                setFloorId('');
              })
            }
          >
            <option value="">All properties</option>
            {(properties.data ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Floor">
          <select
            value={floorId}
            disabled={!propertyId}
            onChange={(e) => change(() => setFloorId(e.target.value))}
          >
            <option value="">{propertyId ? 'All floors' : 'Choose a property'}</option>
            {(floors.data ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {f.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Setup status">
          <select
            value={setupStatus}
            onChange={(e) => change(() => setSetupStatus(e.target.value))}
          >
            <option value="">All</option>
            <option value="PENDING">Pending</option>
            <option value="COMPLETED">Completed</option>
          </select>
        </Field>
        <button type="submit" className="outline-button">
          Search
        </button>
      </form>
      {loading && !data ? <LoadingState label="Loading financial setup…" /> : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {data && data.items.length === 0 ? (
        <EmptyState
          title="No residents found"
          hint={
            applied || setupStatus || propertyId
              ? 'Try a different search or filter.'
              : 'Residents appear here once they are checked in.'
          }
        />
      ) : null}
      {data && data.items.length > 0 ? (
        <div className="fin-table-wrap" aria-busy={loading}>
          <table className="fin-table res-setup">
            <thead>
              <tr>
                <th>Resident</th>
                <th>Property</th>
                <th>Room</th>
                <th>Bed</th>
                <th>Setup</th>
                {setupStatus === 'PENDING' ? null : (
                  <>
                    <th className="num res-col-contact">Monthly rent</th>
                    <th className="res-col-contact">Billing from</th>
                  </>
                )}
                <th>
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const pending = item.setupStatus === 'PENDING';
                return (
                  <tr key={item.bookingId}>
                    <td data-label="Resident">{item.residentName}</td>
                    <td data-label="Property">{item.propertyName ?? '—'}</td>
                    <td data-label="Room">
                      <span>
                        {item.roomLabel ?? '—'}
                        {item.floorLabel ? <small> · {item.floorLabel}</small> : null}
                      </span>
                    </td>
                    <td data-label="Bed">{item.bedLabel ?? '—'}</td>
                    <td data-label="Setup">
                      <Tag>{pending ? 'Pending' : 'Completed'}</Tag>
                    </td>
                    {setupStatus === 'PENDING' ? null : (
                      <>
                        <td className="num res-col-contact" data-label="Monthly rent">
                          {formatMoney(item.monthlyRent)}
                        </td>
                        <td className="res-col-contact" data-label="Billing from">
                          {item.billingFromMonth ? monthLabel(item.billingFromMonth) : '—'}
                        </td>
                      </>
                    )}
                    <td className="res-action">
                      <a
                        className={pending ? 'outline-button' : 'fin-link-button'}
                        href={opsLinks.booking(item.bookingId)}
                      >
                        {pending ? 'Complete setup' : 'View'}
                        <span className="sr-only"> for {item.residentName}</span>
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {data ? <Pager page={data.page} totalPages={data.totalPages} onPage={setPage} /> : null}
    </section>
  );
}
