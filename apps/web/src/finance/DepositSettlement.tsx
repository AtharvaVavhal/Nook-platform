import { Field } from '../ops/ui';
import { noticePeriodApi, formatDateOnly } from './noticePeriodApi';
import { useAsync } from './shared';

/** Server rechecks the current balance under the lifecycle lock before accepting checkout/cancellation. */
export function DepositSettlement({
  reason,
  onReason,
  bookingId,
}: {
  reason: string;
  onReason: (value: string) => void;
  bookingId: string;
}) {
  const settlement = useAsync(() => noticePeriodApi.checkoutSettlement(bookingId), [bookingId]);

  if (settlement.loading) return <p className="fin-note">Loading settlement details…</p>;
  if (settlement.error)
    return <p className="fin-warning">Could not load settlement details: {settlement.error}</p>;

  const s = settlement.data;
  const notice = s?.notice;
  const deposit = s?.deposit;

  const hasInsufficientNotice = notice && notice.status === 'INSUFFICIENT_NOTICE';
  const hasWaiver = notice && notice.status === 'WAIVED';

  return (
    <fieldset className="ops-section deposit-settlement">
      <legend>Checkout settlement</legend>

      {notice && (
        <div className="notice-period-summary">
          <h4>Notice period</h4>
          <dl className="ops-kv">
            <dt>Required notice</dt>
            <dd>{s?.requiredNoticeDays ?? 30} days</dd>
            <dt>Notice submitted</dt>
            <dd>{notice.submittedAt ? formatDateOnly(notice.submittedAt) : '—'}</dd>
            <dt>Intended departure</dt>
            <dd>
              {notice.intendedDepartureDate ? formatDateOnly(notice.intendedDepartureDate) : '—'}
            </dd>
            <dt>Notice completes</dt>
            <dd>
              {notice.noticeCompletionDate ? formatDateOnly(notice.noticeCompletionDate) : '—'}
            </dd>
            <dt>Actual notice served</dt>
            <dd>
              {notice.remainingDays >= 0
                ? `${Math.max(0, (s?.requiredNoticeDays ?? 30) - notice.remainingDays)} days`
                : 'Notice period elapsed'}
            </dd>
            <dt>Notice shortfall</dt>
            <dd>
              {hasInsufficientNotice ? (
                <span className="fin-warning">{Math.abs(notice.remainingDays)} days short</span>
              ) : (
                'None'
              )}
            </dd>
            <dt>Waiver status</dt>
            <dd>
              {hasWaiver ? (
                <span className="fin-success">Waived by owner — {notice.waiverReason}</span>
              ) : hasInsufficientNotice ? (
                <span className="fin-warning">
                  Not waived — owner approval required for any deduction
                </span>
              ) : (
                'Not applicable'
              )}
            </dd>
          </dl>
        </div>
      )}

      {!notice && (
        <p className="fin-warning">
          No vacating notice has been submitted for this booking. The resident may depart without
          notice, but any deposit deduction for insufficient notice requires explicit owner
          authorization.
        </p>
      )}

      {deposit && (
        <div className="deposit-summary">
          <h4>Security deposit</h4>
          <dl className="ops-kv">
            <dt>Required deposit</dt>
            <dd>{deposit.requiredAmount}</dd>
            <dt>Total collected</dt>
            <dd>{deposit.collectedAmount}</dd>
            <dt>Total deductions</dt>
            <dd>{deposit.deductedAmount}</dd>
            <dt>Total refunds</dt>
            <dd>{deposit.refundedAmount}</dd>
            <dt>Currently held</dt>
            <dd>
              <strong>{deposit.heldBalance}</strong>
            </dd>
            <dt>Refund payable</dt>
            <dd>{deposit.refundPayable}</dd>
          </dl>
        </div>
      )}

      {s?.financialSetupPending ? (
        <p className="fin-warning">
          Financial setup pending. Historical arrears remain unresolved.
        </p>
      ) : null}
      {s && s.outstandingRent !== null && s.outstandingRent !== '0.00' && (
        <p className="fin-warning">Outstanding rent: {s.outstandingRent}</p>
      )}

      <Field label="Settlement option">
        <select
          value={reason === '' ? 'settle' : 'pending'}
          onChange={(e) => onReason(e.target.value === 'pending' ? ' ' : '')}
        >
          <option value="settle">Complete only when no deposit is held</option>
          <option value="pending">Leave refund pending for owner settlement</option>
        </select>
      </Field>
      {reason !== '' && (
        <Field label="Why is the refund pending? (required)">
          <textarea
            required
            minLength={3}
            maxLength={500}
            value={reason.trimStart()}
            onChange={(e) => onReason(e.target.value || ' ')}
          />
        </Field>
      )}
      <p className="fin-note">
        A held balance requires a pending-refund reason. The balance and your reason are saved in
        the audit history. The deposit remains available from this booking after checkout or
        cancellation.
      </p>
      {hasInsufficientNotice && !hasWaiver && (
        <p className="fin-warning">
          <strong>Insufficient notice:</strong> The resident gave less than{' '}
          {s?.requiredNoticeDays ?? 30} days' notice. Any deduction for insufficient notice requires
          explicit owner authorization and must follow the resident's agreed terms. No automatic
          deduction will be made.
        </p>
      )}
    </fieldset>
  );
}
