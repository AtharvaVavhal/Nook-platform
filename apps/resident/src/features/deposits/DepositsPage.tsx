import { api } from '../../api/index.js';
import type { ResidentDeposit } from '../../api/types.js';
import { isVerified } from '../../lib/deposit.js';
import { formatDate, formatDateTime, formatInr } from '../../lib/format.js';
import { hrefs } from '../../lib/route.js';
import { useResource } from '../../lib/useResource.js';
import { Banner, EmptyState, ErrorState, SkeletonRows } from '../../ui/Feedback.js';
import { Card, DefList, PageHeader } from '../../ui/Layout.js';
const statuses: Record<string, string> = {
  NOT_REQUIRED: 'No deposit required',
  NOT_COLLECTED: 'Not collected',
  PARTIALLY_COLLECTED: 'Partly collected',
  HELD: 'Deposit held',
  REFUND_PENDING: 'Refund pending',
  SETTLED: 'Settled',
};
export function DepositsPage() {
  const { state, reload } = useResource((s) => api.deposits(s), []);
  return (
    <div className="rp-stack rp-stack--lg">
      <PageHeader
        title="Security Deposit"
        subtitle="Your deposit balance, deductions and refunds, separate from monthly rent."
      />
      <a className="rp-link" href={hrefs.rent}>
        Back to rent and invoices
      </a>
      <Banner tone="info">
        Your hostel records money received or returned outside Nook. A refund record does not mean
        Nook electronically transferred money.
      </Banner>
      {state.status === 'loading' && (
        <Card>
          <SkeletonRows label="Loading your deposits" />
        </Card>
      )}
      {state.status === 'error' && (
        <Card>
          <ErrorState error={state.error} onRetry={reload} />
        </Card>
      )}
      {state.status === 'ready' &&
        (state.data.items.length === 0 ? (
          <Card>
            <EmptyState
              icon="card"
              title={
                state.data.financialSetupPending ? 'Financial setup pending' : 'No deposit recorded'
              }
              text="Your hostel has not configured a deposit for your bookings. Contact management if you have already paid."
            />
          </Card>
        ) : (
          state.data.items.map((d) => (
            <Card key={d.id} title={d.hostelName}>
              <p>
                {formatDate(d.startDate)} – {formatDate(d.endDate)}
              </p>
              {isVerified(d) ? <Totals deposit={d} /> : <UnderReview deposit={d} />}
              <h3>Deposit history</h3>
              <p className="rp-muted">
                {isVerified(d)
                  ? 'Reversed entries stay visible and are excluded from your balance.'
                  : 'These are the individual entries your hostel recorded, including any that were reversed. They are not a confirmed balance.'}{' '}
                Historical opening deposits are money already held before Nook.
              </p>
              {d.transactions.length === 0 ? (
                <p>No transactions recorded yet.</p>
              ) : (
                <ul className="rp-list">
                  {d.transactions.map((t) => (
                    <li key={t.id}>
                      <div className="rp-row">
                        <div className="rp-row__main">
                          <strong>
                            {t.opening
                              ? 'Historical opening deposit'
                              : t.type === 'COLLECTION'
                                ? 'Collection'
                                : t.type === 'REFUND'
                                  ? 'Refund recorded'
                                  : 'Deduction'}
                          </strong>
                          <p>
                            {t.transactionDate
                              ? formatDate(t.transactionDate)
                              : `Recorded ${formatDateTime(t.recordedAt)}`}
                          </p>
                          {t.residentReason && <p>{t.residentReason}</p>}
                          {t.reversal && (
                            <p>
                              <strong>Bookkeeping reversal</strong>
                            </p>
                          )}
                          {t.reversed && (
                            <p>
                              <strong>
                                {isVerified(d) ? 'Reversed — excluded from balance' : 'Reversed'}
                              </strong>
                            </p>
                          )}
                        </div>
                        <div className="rp-row__side">
                          <strong>{formatInr(t.amount)}</strong>
                        </div>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ))
        ))}
    </div>
  );
}

function Totals({ deposit: d }: { deposit: ResidentDeposit }) {
  return (
    <>
      <p role="status">
        <strong>{statuses[d.settlementStatus] || 'Under review'}</strong>
      </p>
      <DefList
        rows={[
          { label: 'Required deposit', value: formatInr(d.requiredAmount) },
          { label: 'Total collected', value: formatInr(d.collectedAmount) },
          { label: 'Outstanding collection', value: formatInr(d.outstandingCollection) },
          { label: 'Currently held', value: formatInr(d.heldBalance) },
          { label: 'Total deductions', value: formatInr(d.deductedAmount) },
          { label: 'Total refunds recorded', value: formatInr(d.refundedAmount) },
          ...(d.refundPayable !== null
            ? [{ label: 'Refund payable', value: formatInr(d.refundPayable) }]
            : []),
        ]}
      />
      {d.settlementStatus === 'REFUND_PENDING' && (
        <Banner tone="warning">
          Your deposit settlement is pending with the owner. Contact management for the refund date.
        </Banner>
      )}
    </>
  );
}

/** Only the configured requirement is shown: every other figure comes from the ledger that could not be confirmed. */
function UnderReview({ deposit: d }: { deposit: ResidentDeposit }) {
  return (
    <div className="rp-stack">
      <p role="status">
        <strong>Deposit under review</strong>
      </p>
      <p>
        The totals for this deposit can’t be confirmed right now, so they are not shown. Contact
        your hostel for the current figures.
      </p>
      <DefList rows={[{ label: 'Required deposit', value: formatInr(d.requiredAmount) }]} />
    </div>
  );
}
