import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { financeApi } from './financeApi';
import { CoverageNote } from './MoneyStates';
import { setupCoverageFor } from './moneyState';
import { Field, Tag } from '../ops/ui';
import { opsLinks } from '../ops/opsRoute';
import { depositApi, depositStatusLabels } from './depositApi';
import { formatMoney } from './financeFormat';
import { SecurityDeposit } from './SecurityDeposit';
import { EmptyState, ErrorState, LoadingState, Pager, Stat, useAsync } from './shared';
import './deposit.css';

export function DepositDashboard() {
  const [input, setInput] = useState(''),
    [search, setSearch] = useState(''),
    [status, setStatus] = useState(''),
    [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const { state: auth } = useAuth();
  const owner = auth.status === 'authenticated' && auth.user.role === 'OWNER';
  // Residents still waiting for setup have no deposit account yet, so the totals leave them out.
  const setup = useAsync(
    async () => (owner ? (await financeApi.report({ months: 1 })).setupCoverage : null),
    [owner],
  );
  const { coverage, unknown } = setupCoverageFor(owner, setup.data);
  const q = useAsync(
    () => depositApi.report({ search, status, page, limit: 20 }),
    [search, status, page],
  );
  // With no deposit account at all, a row of ₹0 totals would read as money checked and found to be nothing.
  const none = Boolean(
    q.data &&
      q.data.total === 0 &&
      Object.values(q.data.totals).every((value) => /^0+(\.0+)?$/.test(String(value))),
  );
  const totals = none ? undefined : q.data?.totals,
    movements = none ? undefined : q.data?.movements;
  return (
    <section aria-label="Security deposit dashboard">
      <h2>Security deposits</h2>
      <p className="fin-lede">
        Collections, money held for residents and refunds awaiting settlement.
      </p>
      <p className="fin-note">
        Summary totals cover all configured deposit accounts in your organization. Filters apply to
        resident records below. Deposits are separate from rent revenue.
      </p>
      <CoverageNote coverage={coverage} unknown={!setup.loading && unknown} />
      {q.loading && <LoadingState label="Loading deposit report…" />}
      {q.error && <ErrorState message={q.error} onRetry={q.reload} />}
      {none && !search && !status ? (
        <p className="money-empty" role="status">
          No deposits are recorded yet, so no totals are shown.
        </p>
      ) : null}
      {totals && (
        <div className="deposit-stats">
          {(
            [
              ['requiredAmount', 'Total required'],
              ['collectedAmount', 'Total collected'],
              ['outstandingCollection', 'Outstanding collections'],
              ['heldBalance', 'Held deposit liability'],
              ['deductedAmount', 'Total deductions'],
              ['refundedAmount', 'Total refunds'],
              ['pendingRefunds', 'Pending refunds'],
            ] as const
          ).map(([key, title]) => (
            <Stat key={key} label={title} value={formatMoney(totals[key])} />
          ))}
        </div>
      )}
      {movements && (
        <div className="deposit-panel">
          <h3>Opening balances and recorded cash movements</h3>
          <div className="deposit-stats">
            <Stat
              label="Historical opening balances (net)"
              value={formatMoney(String(movements.openingBalances))}
            />
            <Stat
              label="New collections (net)"
              value={formatMoney(String(movements.newCollections))}
            />
            <Stat
              label="Refunds recorded as paid (net)"
              value={formatMoney(totals?.refundedAmount)}
            />
            <Stat label="Bookkeeping reversals" value={String(movements.reversalCount)} />
          </div>
          <p className="fin-note">
            Opening balances are historical money already held. Deductions reduce the deposit
            liability; they are not new cash receipts. Reversals correct records and move no money.
            Refunds are recorded after payment outside Nook.
          </p>
          <details>
            <summary>Original entries and corrections</summary>
            <dl className="ops-kv">
              <dt>Original new collection entries</dt>
              <dd>{formatMoney(String(movements.grossNewCollections))}</dd>
              <dt>Original refund entries</dt>
              <dd>{formatMoney(String(movements.grossRefunds))}</dd>
              <dt>Reversed collection entries (including historical)</dt>
              <dd>{formatMoney(String(movements.reversedCollections))}</dd>
              <dt>Reversed refund entries</dt>
              <dd>{formatMoney(String(movements.reversedRefunds))}</dd>
            </dl>
          </details>
        </div>
      )}
      <form
        className="fin-toolbar"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(input.trim());
          setPage(1);
          setSelected(null);
        }}
      >
        <Field label="Search deposits">
          <input
            maxLength={100}
            placeholder="Resident, hostel, bed or booking reference"
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
        </Field>
        <button className="outline-button">Search</button>
        <Field label="Settlement status">
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
              setSelected(null);
            }}
          >
            <option value="">All statuses</option>
            {Object.entries(depositStatusLabels).map(([value, title]) => (
              <option key={value} value={value}>
                {title}
              </option>
            ))}
          </select>
        </Field>
      </form>
      {q.data && (
        <>
          {none ? null : (
            <p className="fin-note">
              {q.data.total} matching deposit account{q.data.total === 1 ? '' : 's'} ·{' '}
              {totals?.pendingRefundCount} pending refunds across the organization.
            </p>
          )}
          {q.data.items.length === 0 ? (
            <EmptyState
              title="No matching deposits"
              hint="Try another search or status. Set a required deposit from a booking to create its account."
            />
          ) : (
            <div className="fin-table-wrap">
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Resident / hostel</th>
                    <th>Required</th>
                    <th>Collected</th>
                    <th>Outstanding</th>
                    <th>Held</th>
                    <th>Deductions</th>
                    <th>Refunds</th>
                    <th>Status</th>
                    <th>History / receipts</th>
                  </tr>
                </thead>
                <tbody>
                  {q.data.items.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <a href={opsLinks.residentProfile(d.residentId)}>{d.residentName}</a>
                        <small className="deposit-block">
                          {d.hostelName} · {d.bedLabel}
                        </small>
                      </td>
                      {[
                        d.requiredAmount,
                        d.collectedAmount,
                        d.outstandingCollection,
                        d.heldBalance,
                        d.deductedAmount,
                        d.refundedAmount,
                      ].map((value, i) => (
                        <td key={i}>{formatMoney(value)}</td>
                      ))}
                      <td>
                        <Tag>{depositStatusLabels[d.settlementStatus]}</Tag>
                      </td>
                      <td>
                        <button
                          className="fin-link-button"
                          onClick={() => setSelected(d.bookingId)}
                        >
                          View history and receipts
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={q.data.page} totalPages={q.data.totalPages} onPage={setPage} />
        </>
      )}
      {selected && (
        <>
          <div className="ops-actions">
            <button className="outline-button" onClick={() => setSelected(null)}>
              Close deposit details
            </button>
            <a href={opsLinks.booking(selected)}>Open booking</a>
          </div>
          <SecurityDeposit key={selected} bookingId={selected} onChanged={q.reload} />
        </>
      )}
    </section>
  );
}
