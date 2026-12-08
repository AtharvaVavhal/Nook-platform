import '../finance/finance.css';
import { formatDate, formatMoney, monthLabel } from '../finance/financeFormat';
import type { Booking } from './opsApi';
import { Tag } from './ui';

/** What was saved at setup, read-only. Current deposit movements are in the Security deposit section. */
export function FinancialSetupDone({ setup }: { setup: NonNullable<Booking['financialSetup']> }) {
  const dues = setup.outstandingRent && setup.outstandingRent !== '0.00';
  return (
    <section className="ops-section" aria-labelledby="financial-setup-title">
      <h3 id="financial-setup-title">
        Financial setup <Tag>Completed</Tag>
      </h3>
      <div className="fin-sections">
        <div className="fin-section">
          <h4>Rent</h4>
          <dl>
            <dt>Rent at setup</dt>
            <dd>{formatMoney(setup.monthlyRent)}</dd>
            <dt>First billing month</dt>
            <dd>{setup.billingFromMonth ? monthLabel(setup.billingFromMonth) : '—'}</dd>
            <dt>Due day</dt>
            <dd>{setup.rentDueDay ?? 5}</dd>
          </dl>
        </div>
        <div className="fin-section">
          <h4>Security deposit</h4>
          <dl>
            <dt>Required</dt>
            <dd>{formatMoney(setup.depositRequired)}</dd>
            <dt>Held at setup</dt>
            <dd>{formatMoney(setup.openingHeld)}</dd>
          </dl>
        </div>
        <div className="fin-section">
          <h4>Opening balance</h4>
          <dl>
            <dt>Unpaid rent</dt>
            <dd>{formatMoney(setup.outstandingRent)}</dd>
            <dt>As of</dt>
            <dd>{formatDate(setup.rentBalanceAsOf)}</dd>
            {dues ? (
              <>
                <dt>Recorded in</dt>
                <dd>{setup.arrearsReference}</dd>
              </>
            ) : null}
          </dl>
        </div>
      </div>
      {dues ? (
        <p className="fin-warning">
          These dues are tracked in the external ledger. Nook does not invoice or collect them.
        </p>
      ) : null}
    </section>
  );
}
