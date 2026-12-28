import { useAuth } from '../auth/AuthContext';
import { financeApi } from './financeApi';
import { OverstayBanner } from './OverstayBanner';
import { currentMonth, formatMoney, monthLabel } from './financeFormat';
import { financeLinks } from './financeRoute';
import { CoverageNote, MoneyBadges, NothingBilled } from './MoneyStates';
import { moneyState, setupCoverageFor } from './moneyState';
import { ErrorState, LoadingState, Stat, useAsync } from './shared';

export function FinanceDashboard() {
  return (
    <>
      <OverstayBanner />
      <FinanceOverview />
    </>
  );
}

function FinanceOverview() {
  const month = currentMonth();
  const { state: auth } = useAuth();
  const owner = auth.status === 'authenticated' && auth.user.role === 'OWNER';
  // Month figures come from the report; Outstanding and Overdue (all months) from the outstanding list. Both or neither.
  const { data, loading, error, reload } = useAsync(
    () =>
      Promise.all([financeApi.report({ month, months: 6 }), financeApi.outstanding({ limit: 1 })]),
    [month],
  );

  if (loading && !data) return <LoadingState label="Loading finance overview…" />;
  if (error || !data)
    return (
      <ErrorState
        message={`Finance figures are unavailable. ${error ?? ''}`.trim()}
        onRetry={reload}
      />
    );

  const [report, all] = data;
  const current = report.months?.[report.months.length - 1];
  const { coverage, unknown } = setupCoverageFor(owner, report.setupCoverage);
  const state = moneyState({
    invoiceCount: report.issuedInvoiceCount,
    outstanding: all.totals?.outstandingAmount,
    overdue: all.totals?.overdueAmount,
    coverage,
  });
  if (state === 'unavailable' || !current)
    return <ErrorState message="Finance figures are unavailable." onRetry={reload} />;

  const scope = <p className="money-scope">All properties</p>;
  if (state === 'setup-pending' || state === 'no-invoices')
    return (
      <>
        {scope}
        {state === 'no-invoices' ? <CoverageNote coverage={coverage} unknown={unknown} /> : null}
        <NothingBilled state={state} coverage={coverage} />
      </>
    );

  // Chart scale only: relative bar heights, not accounting arithmetic.
  const scale = Math.max(
    1,
    ...report.months.map((m) => Math.max(Number(m.invoiced), Number(m.collected))),
  );
  const label = monthLabel(current.month);

  return (
    <>
      {scope}
      <CoverageNote coverage={coverage} unknown={unknown} />
      <MoneyBadges state={state} partial={Boolean(coverage?.pending)} />
      <div className="fin-stats" aria-label={`Finance summary for ${label}`}>
        <Stat label={`Invoiced (${label})`} value={formatMoney(current.invoiced)} />
        <Stat
          label={`Collected (${label})`}
          value={formatMoney(current.collected)}
          tone="success"
        />
        <Stat label={`Month unpaid (${label})`} value={formatMoney(current.outstanding)} />
        <Stat label="Outstanding (all months)" value={formatMoney(all.totals.outstandingAmount)} />
        <Stat
          label="Overdue (all months)"
          value={formatMoney(all.totals.overdueAmount)}
          tone={state === 'overdue' ? 'danger' : undefined}
        />
      </div>
      <p className="fin-note">
        {current.invoiceCount === 0 ? `No invoices have been issued for ${label}. ` : null}
        Invoiced and Month unpaid are for invoices of {label}. Collected counts payments received in{' '}
        {label}, including for earlier invoices. Outstanding and Overdue cover every month.
      </p>

      <section className="fin-card" aria-labelledby="fin-overview-title">
        <div className="fin-card-head">
          <h2 id="fin-overview-title">Monthly collection overview</h2>
          <a className="outline-button" href={financeLinks.reports}>
            Full report
          </a>
        </div>
        <ul className="fin-bars" aria-label="Invoiced versus collected, last six months">
          {report.months.map((m) => (
            <li key={m.month}>
              <div
                className="fin-bar-pair"
                role="img"
                aria-label={`${monthLabel(m.month)}: invoiced ${formatMoney(m.invoiced)}, collected ${formatMoney(m.collected)}`}
              >
                <span
                  className="fin-bar fin-bar-invoiced"
                  style={{ height: `${(Number(m.invoiced) / scale) * 100}%` }}
                />
                <span
                  className="fin-bar fin-bar-collected"
                  style={{ height: `${(Number(m.collected) / scale) * 100}%` }}
                />
              </div>
              <small>{monthLabel(m.month).slice(0, 3)}</small>
            </li>
          ))}
        </ul>
        <p className="fin-legend">
          <i className="fin-dot fin-bar-invoiced" /> Invoiced{' '}
          <i className="fin-dot fin-bar-collected" /> Collected
        </p>
      </section>
    </>
  );
}
