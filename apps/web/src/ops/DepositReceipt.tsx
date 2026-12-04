import '../finance/finance.css';
import './deposit.css';
import { formatDate, formatDateTime, formatMoney } from '../finance/financeFormat';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { depositApi } from './depositApi';
import { depositMethodLabels, receiptKind, receiptNumber } from './depositView';
import { opsLinks } from './opsRoute';

export function DepositReceipt({
  bookingId,
  transactionId,
}: {
  bookingId: string;
  transactionId: string;
}) {
  const { data, loading, error, reload } = useAsync(() => depositApi.read(bookingId), [bookingId]);
  if (loading && !data) return <LoadingState label="Loading receipt…" />;
  if (error) return <ErrorState message={error} onRetry={reload} />;
  const t = data?.deposit?.transactions.find((entry) => entry.id === transactionId);
  const back = <a href={opsLinks.booking(bookingId)}>← Back to booking</a>;
  const kind = t ? receiptKind(t) : null;
  if (!data || !t || !kind)
    return (
      <section>
        <p>{back}</p>
        <p className="fin-lede">There is no receipt for this entry.</p>
      </section>
    );
  const reversed = t.reversedByTransactionId !== null;
  const refund = kind === 'acknowledgement';
  const title = refund ? 'Security deposit refund acknowledgement' : 'Security deposit receipt';
  return (
    <section aria-label={title}>
      <div className="fin-noprint fin-card-head">
        {back}
        {reversed ? null : (
          <button type="button" className="primary-button" onClick={() => window.print()}>
            Print
          </button>
        )}
      </div>
      <article className="fin-receipt">
        <header>
          <div>
            <p className="fin-receipt-org">{data.hostelName}</p>
            <p className="fin-receipt-kicker">{title}</p>
          </div>
          <div className="fin-receipt-number">
            <small>Reference</small>
            <code>{receiptNumber(t.id)}</code>
          </div>
        </header>
        {reversed ? (
          <p className="fin-receipt-reversed" role="status">
            REVERSED — this entry was recorded by mistake. This document is not valid.
          </p>
        ) : null}
        <dl>
          <div>
            <dt>{refund ? 'Refunded to' : 'Received from'}</dt>
            <dd>{data.residentName}</dd>
          </div>
          <div>
            <dt>Date</dt>
            <dd>{formatDate(t.transactionDate)}</dd>
          </div>
          <div>
            <dt>Method</dt>
            <dd>
              {t.method ? depositMethodLabels[t.method] : 'Not recorded'}
              {t.reference ? <small> · Ref {t.reference}</small> : null}
            </dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{reversed ? 'Reversed' : 'Recorded'}</dd>
          </div>
          {refund && t.reason ? (
            <div>
              <dt>Reason</dt>
              <dd>{t.reason}</dd>
            </div>
          ) : null}
        </dl>
        <p className="fin-receipt-amount">
          <small>{refund ? 'Amount refunded' : 'Deposit received'}</small>
          <strong>{formatMoney(t.amount)}</strong>
        </p>
        {refund && !reversed ? (
          <div className="dep-sign">
            <span>Resident signature: ______________</span>
            <span>Hostel signature: ______________</span>
          </div>
        ) : null}
        <footer>
          Refundable security deposit. This is not a rent receipt. Recorded by {t.performerName} on{' '}
          {formatDateTime(t.createdAt)}. Transaction {t.id}.
        </footer>
      </article>
    </section>
  );
}
