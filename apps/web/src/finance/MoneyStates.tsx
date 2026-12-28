import { financeLinks } from './financeRoute';
import type { MoneyState, SetupCoverage } from './moneyState';

const BADGES = {
  // About invoices only: it must not read as "every resident has paid" while some are not set up, and a manager is
  // never told whether any are.
  paid: ['All issued invoices paid', 'money-pill-ok'],
  outstanding: ['Outstanding', ''],
  overdue: ['Overdue', 'money-pill-bad'],
} as const;

/** The state of money that has been billed. Says nothing for the other states, which have their own notice. */
export function MoneyBadges({ state, partial }: { state: MoneyState; partial: boolean }) {
  if (state !== 'paid' && state !== 'outstanding' && state !== 'overdue') return null;
  const [label, tone] = BADGES[state];
  return (
    <p className="money-badges">
      <span className={`money-pill ${tone}`}>{label}</span>
      {partial ? <span className="money-pill">Partial coverage</span> : null}
    </p>
  );
}

/** Shown instead of amounts when nothing has been billed. */
export function NothingBilled({
  state,
  coverage,
  propertyId,
}: {
  state: 'setup-pending' | 'no-invoices';
  coverage: SetupCoverage | null;
  propertyId?: string | undefined;
}) {
  if (state === 'setup-pending' && coverage) {
    return (
      <div className="money-empty">
        <span className="money-pill">Financial setup pending</span>
        <h3>No rent has been set up yet</h3>
        <p>
          Nothing can be billed for {coverage.eligible} current residents, so no amounts are shown.
          0 of {coverage.eligible} set up.
        </p>
        <a
          className="primary-button"
          href={propertyId ? financeLinks.setupPending(propertyId) : financeLinks.setup}
        >
          Open financial setup
        </a>
      </div>
    );
  }
  return (
    <div className="money-empty">
      <span className="money-pill money-pill-plain">No invoices issued</span>
      <h3>Nothing has been billed yet</h3>
      <p>
        {coverage && coverage.eligible > 0
          ? `${coverage.completed} of ${coverage.eligible} residents are set up. `
          : null}
        Amounts appear once the first invoice is issued.
      </p>
      <a className="primary-button" href={financeLinks.invoices}>
        Open invoices
      </a>
    </div>
  );
}

/** The setup counts in words. Owner only: callers have no coverage to pass for anyone else. */
export function coverageText({ completed, eligible, pending }: SetupCoverage) {
  return {
    done: `${completed} of ${eligible} residents are set up.`,
    pending: `${pending} ${pending === 1 ? 'resident has' : 'residents have'} pending financial setup for their current stay.`,
    action: `View ${pending} ${pending === 1 ? 'resident' : 'residents'}`,
  };
}

/** Says that figures may leave out residents whose setup is not finished, and links to who they are. */
export function CoverageNote({
  coverage,
  unknown = false,
  propertyId,
}: {
  coverage: SetupCoverage | null;
  unknown?: boolean;
  propertyId?: string | undefined;
}) {
  if (unknown) {
    return (
      <div className="money-cover" role="note">
        <span>Setup coverage could not be checked, so these figures may be partial.</span>
      </div>
    );
  }
  if (!coverage || coverage.pending === 0) return null;
  const text = coverageText(coverage);
  return (
    <div className="money-cover" role="note">
      <span>
        <strong>Partial figures.</strong> {text.done} {text.pending}
      </span>
      <a href={financeLinks.setupPending(propertyId)}>{text.action} →</a>
    </div>
  );
}
