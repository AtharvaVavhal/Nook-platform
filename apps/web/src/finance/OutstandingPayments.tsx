import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { dashboardApi } from '../dashboard/dashboardApi';
import { financeApi } from './financeApi';
import { formatDate, formatMoney } from './financeFormat';
import { financeLinks } from './financeRoute';
import { CoverageNote, MoneyBadges, NothingBilled } from './MoneyStates';
import { moneyState, setupCoverageFor } from './moneyState';
import { reminderLink } from './reminder';
import { EmptyState, ErrorState, LoadingState, Pager, StatusBadge, Stat, useAsync } from './shared';

/** Invoice count and setup coverage for the list's scope, to tell "nothing billed" from "all paid". */
async function loadScope(propertyId: string | undefined, owner: boolean) {
  if (propertyId) {
    const [data, setupCoverage] = await Promise.all([
      dashboardApi.get(propertyId),
      owner ? financeApi.setupCoverageOf(propertyId).catch(() => null) : null,
    ]);
    return {
      name: data.property.name,
      invoiceCount: data.finance?.invoiceCount,
      setupCoverage,
    };
  }
  const report = await financeApi.report({ months: 1 });
  return {
    name: null,
    invoiceCount: report.issuedInvoiceCount,
    setupCoverage: report.setupCoverage,
  };
}

export function OutstandingPayments({ propertyId }: { propertyId?: string | undefined }) {
  const [page, setPage] = useState(1);
  const [overdueOnly, setOverdueOnly] = useState(false);
  const { state } = useAuth();
  const hostel = state.status === 'authenticated' ? state.user.organization.name : '';
  const owner = state.status === 'authenticated' && state.user.role === 'OWNER';
  const { data, loading, error, reload } = useAsync(
    () => financeApi.outstanding({ page, limit: 20, overdueOnly, propertyId }),
    [page, overdueOnly, propertyId],
  );
  const scope = useAsync(() => loadScope(propertyId, owner), [propertyId, owner]);
  const { coverage, unknown } = setupCoverageFor(owner, scope.data?.setupCoverage);
  const money = data
    ? moneyState({
        invoiceCount: scope.data?.invoiceCount,
        outstanding: data.totals?.outstandingAmount,
        overdue: data.totals?.overdueAmount,
        coverage,
      })
    : null;
  // Open invoices are shown whatever the scope request says. A zero is shown only once it is known to mean "paid".
  const open = data ? data.totals.outstandingCount > 0 : false;
  const nothingBilled = !open && (money === 'setup-pending' || money === 'no-invoices');
  const unconfirmed = !open && money === 'unavailable' && !scope.loading;

  return (
    <section aria-labelledby="fin-outstanding-title">
      <div className="fin-card-head">
        <h2 id="fin-outstanding-title">Outstanding payments</h2>
        <label className="fin-check">
          <input
            type="checkbox"
            checked={overdueOnly}
            onChange={(e) => {
              setPage(1);
              setOverdueOnly(e.target.checked);
            }}
          />
          Overdue only
        </label>
      </div>
      <p className="money-scope">
        {propertyId ? (
          <>
            {scope.data?.name ? `${scope.data.name} only` : 'One property only'} ·{' '}
            <a href={financeLinks.outstanding}>Show all properties</a>
          </>
        ) : (
          'All properties'
        )}
      </p>
      <p className="fin-note">
        Overdue accounts are for owner review. Nothing is cancelled or restricted automatically.
      </p>

      {(loading && !data) || (data && !open && scope.loading) ? (
        <LoadingState label="Loading outstanding balances…" />
      ) : null}
      {error ? (
        <ErrorState message={`Outstanding balances are unavailable. ${error}`} onRetry={reload} />
      ) : null}
      {unconfirmed ? (
        <ErrorState message="Outstanding balances could not be confirmed." onRetry={scope.reload} />
      ) : null}
      {data && nothingBilled ? (
        <>
          {money === 'no-invoices' ? (
            <CoverageNote propertyId={propertyId} coverage={coverage} unknown={unknown} />
          ) : null}
          <NothingBilled
            state={money as 'setup-pending' | 'no-invoices'}
            coverage={coverage}
            propertyId={propertyId}
          />
        </>
      ) : null}
      {data && (open || money === 'paid') ? (
        <>
          {scope.error && (propertyId || owner) ? (
            <div className="money-cover" role="note">
              <span>
                {propertyId
                  ? 'This property’s name could not be loaded.'
                  : 'Setup coverage could not be checked.'}
                {owner ? ' These figures may be partial.' : null}
              </span>
              <button type="button" className="outline-button" onClick={scope.reload}>
                Try again
              </button>
            </div>
          ) : (
            <CoverageNote
              propertyId={propertyId}
              coverage={coverage}
              unknown={!scope.loading && unknown}
            />
          )}
          {money ? <MoneyBadges state={money} partial={Boolean(coverage?.pending)} /> : null}
          <div className="fin-stats">
            <Stat
              label="Outstanding (all months)"
              value={formatMoney(data.totals.outstandingAmount)}
            />
            <Stat label="Open invoices" value={String(data.totals.outstandingCount)} />
            <Stat
              label="Overdue (all months)"
              value={formatMoney(data.totals.overdueAmount)}
              tone={Number(data.totals.overdueAmount) > 0 ? 'danger' : undefined}
            />
            <Stat label="Overdue invoices" value={String(data.totals.overdueCount)} />
          </div>
          {data.items.length === 0 ? (
            <EmptyState
              title={overdueOnly ? 'Nothing is overdue' : 'No outstanding balances'}
              hint={
                overdueOnly && open
                  ? 'No open invoice is past its due date.'
                  : money === 'paid'
                    ? 'All issued invoices paid.'
                    : 'There are no invoices to show here.'
              }
            />
          ) : (
            <div className="fin-table-wrap" aria-busy={loading}>
              <table className="fin-table">
                <thead>
                  <tr>
                    <th>Resident</th>
                    <th>Invoice</th>
                    <th>Due</th>
                    <th className="num">Balance</th>
                    <th>Status</th>
                    <th>Reminder</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((invoice) => (
                    <tr key={invoice.id}>
                      <td>{invoice.residentName}</td>
                      <td>
                        <a href={financeLinks.invoice(invoice.id)}>{invoice.number}</a>
                      </td>
                      <td>
                        {formatDate(invoice.dueDate)}
                        {invoice.isOverdue ? (
                          <small className="fin-overdue-days">
                            {' '}
                            · {invoice.daysOverdue} days late
                          </small>
                        ) : null}
                      </td>
                      <td className="num">{formatMoney(invoice.balance)}</td>
                      <td>
                        <StatusBadge status={invoice.status} />
                      </td>
                      <td>
                        {reminderLink(invoice, hostel) ? (
                          <a
                            href={reminderLink(invoice, hostel)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open WhatsApp reminder for ${invoice.residentName}, ${invoice.number}`}
                          >
                            WhatsApp
                          </a>
                        ) : invoice.isOverdue ? (
                          <small>No valid number</small>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={data.page} totalPages={data.totalPages} onPage={setPage} />
        </>
      ) : null}
    </section>
  );
}
