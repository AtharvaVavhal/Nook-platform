import { formatMoney, monthLabel } from '../finance/financeFormat';
import { financeLinks } from '../finance/financeRoute';
import { CoverageNote, MoneyBadges, NothingBilled } from '../finance/MoneyStates';
import { moneyState, setupCoverageFor } from '../finance/moneyState';
import { Stat } from '../finance/shared';
import type { Dashboard, Finance } from './dashboardApi';
import { plural } from './dashboardRules';
import { NoAccess, Panel } from './Panel';

/**
 * Invoiced and collected are for the chosen month; outstanding, overdue and pending cover all months. They are kept
 * apart and labelled so an invoice is never read as a payment and the two "outstanding" figures are never mixed up.
 */
export function FinancePanel({
  finance,
  month,
  property,
  setupCoverage,
  owner,
}: {
  finance: Finance | null;
  month: string;
  property: Dashboard['property'];
  setupCoverage: Dashboard['setupCoverage'] | undefined;
  owner: boolean;
}) {
  if (!finance) {
    return (
      <Panel id="dash-finance" title="Finance">
        <NoAccess />
      </Panel>
    );
  }
  const label = monthLabel(month);
  const { coverage, unknown } = setupCoverageFor(owner, setupCoverage);
  const state = moneyState({
    invoiceCount: finance.invoiceCount,
    outstanding: finance.outstanding,
    overdue: finance.overdue?.amount,
    coverage,
  });
  if (state === 'unavailable') {
    return (
      <Panel id="dash-finance" title="Finance">
        <p className="fin-state fin-state-error" role="alert">
          Finance figures are unavailable. Refresh to try again.
        </p>
      </Panel>
    );
  }
  const unattributed = finance.unattributed ? (
    <div className="fin-note dash-unattributed" role="note">
      <strong>Not included above.</strong> Your organization also has{' '}
      {plural(finance.unattributed.count, 'open invoice')} that belong to no booking, so they cannot
      be assigned to a property: invoiced {formatMoney(finance.unattributed.invoiced)} and collected{' '}
      {formatMoney(finance.unattributed.collected)} in {label}; outstanding{' '}
      {formatMoney(finance.unattributed.outstanding)}, of which overdue{' '}
      {formatMoney(finance.unattributed.overdue)}.
    </div>
  ) : null;
  if (state === 'setup-pending' || state === 'no-invoices') {
    return (
      <Panel id="dash-finance" title="Finance" note={`${property.name} only.`}>
        {state === 'no-invoices' ? (
          <CoverageNote coverage={coverage} unknown={unknown} propertyId={property.id} />
        ) : null}
        <NothingBilled state={state} coverage={coverage} propertyId={property.id} />
        {unattributed}
      </Panel>
    );
  }
  return (
    <Panel
      id="dash-finance"
      title="Finance"
      note={`${property.name} only. Invoiced, Collected and Month unpaid are for ${label}. Outstanding, Overdue and Not yet due cover all months. Collected counts payments received in ${label}, including for earlier invoices.`}
    >
      <CoverageNote coverage={coverage} unknown={unknown} propertyId={property.id} />
      <MoneyBadges state={state} partial={Boolean(coverage?.pending)} />
      <div className="fin-stats">
        <Stat label={`Invoiced (${label})`} value={formatMoney(finance.invoiced)} />
        <Stat
          label={`Collected (${label})`}
          value={formatMoney(finance.collected)}
          tone="success"
        />
        <Stat label={`Month unpaid (${label})`} value={formatMoney(finance.monthUnpaid)} />
        <Stat label="Outstanding (all months)" value={formatMoney(finance.outstanding)} />
        <Stat
          label={`Overdue (all months) · ${plural(finance.overdue.count, 'invoice')}`}
          value={formatMoney(finance.overdue.amount)}
          tone={state === 'overdue' ? 'danger' : undefined}
        />
        <Stat
          label={`Not yet due (all months) · ${plural(finance.pendingPayments.count, 'invoice')}`}
          value={formatMoney(finance.pendingPayments.amount)}
        />
      </div>
      {state === 'paid' ? null : (
        <p>
          <a
            className="outline-button money-link"
            href={financeLinks.propertyOutstanding(property.id)}
          >
            View outstanding invoices for {property.name}
          </a>
        </p>
      )}
      {unattributed}
      <details className="dash-defs">
        <summary>How these are counted</summary>
        <dl>
          <dt>Invoiced</dt>
          <dd>Invoices for the month.</dd>
          <dt>Collected</dt>
          <dd>
            Payments received in the month, excluding reversed payments, whichever invoice they pay.
          </dd>
          <dt>Month unpaid</dt>
          <dd>Balance still unpaid on that month’s invoices.</dd>
          <dt>Outstanding</dt>
          <dd>Balance on every issued, unpaid invoice, all months.</dd>
          <dt>Overdue</dt>
          <dd>The part of Outstanding whose due date has passed.</dd>
          <dt>Not yet due</dt>
          <dd>Unpaid invoices whose due date has not passed.</dd>
        </dl>
      </details>
    </Panel>
  );
}
