import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import '../finance/finance.css';
import './deposit.css';
import { useAuth } from '../auth/AuthContext';
import {
  formatDate,
  formatMoney,
  istDate,
  isValidAmountInput,
  toMinorUnits,
} from '../finance/financeFormat';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { useModalFocus } from '../useModalFocus';
import {
  depositApi,
  type DepositMethod,
  type DepositTransaction,
  type DepositView,
} from './depositApi';
import {
  actionsFor,
  depositMethodLabels,
  entryLabel,
  money,
  optionalAmount,
  receiptKind,
  reversalImpact,
  settlementLabels,
} from './depositView';
import { opsLinks } from './opsRoute';
import { Field, FormError, Tag, useGuardedAction } from './ui';

type Action =
  | { kind: 'configure' | 'collect' | 'deduct' | 'refund' | 'opening' }
  | { kind: 'reverse'; entry: DepositTransaction };

export function DepositSection({
  bookingId,
  onChange,
}: {
  bookingId: string;
  onChange?: (view: DepositView) => void;
}) {
  const { data, loading, error, reload } = useAsync(() => depositApi.read(bookingId), [bookingId]);
  const { state } = useAuth();
  const role = state.status === 'authenticated' ? state.user.role : '';
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (data) onChange?.(data);
  }, [data, onChange]);

  return (
    <section className="ops-section" aria-labelledby={`dep-${bookingId}`}>
      <h3 id={`dep-${bookingId}`}>
        Security deposit
        {data?.settlementStatus ? <Tag>{settlementLabels[data.settlementStatus]}</Tag> : null}
      </h3>
      {loading && !data ? <LoadingState label="Loading deposit…" /> : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {notice ? (
        <p className="fin-success" role="status">
          {notice}
        </p>
      ) : null}
      {data ? <DepositBody view={data} role={role} onAction={setAction} /> : null}
      {data && action ? (
        <DepositDialog
          view={data}
          action={action}
          onClose={() => setAction(null)}
          onDone={(message) => {
            setAction(null);
            setNotice(message);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function DepositBody({
  view,
  role,
  onAction,
}: {
  view: DepositView;
  role: string;
  onAction: (action: Action) => void;
}) {
  const can = actionsFor(view, role);
  const d = view.deposit;
  const button = (kind: Exclude<Action['kind'], 'reverse'>, text: string, primary = false) => (
    <button
      type="button"
      className={primary ? 'primary-button' : 'outline-button'}
      onClick={() => onAction({ kind })}
    >
      {text}
    </button>
  );
  if (!d)
    return (
      <>
        <p className="fin-lede">No security deposit is set up for this booking.</p>
        {can.configure ? button('configure', 'Set required amount', true) : null}
      </>
    );
  const cards: Array<[string, string, string?]> = [
    ['Required', d.requiredAmount],
    ['Collected', d.collectedAmount],
    ['Still to collect', d.outstandingCollection],
    ['Held now', d.heldBalance, 'is-held'],
    ['Deductions', d.deductedAmount],
    ['Refunded', d.refundedAmount],
  ];
  return (
    <>
      {!d.ledgerConsistent ? (
        <p className="dep-warning" role="alert">
          <strong>These totals do not match the history.</strong> No entry can be added until this
          is investigated. Nothing has been changed automatically.
        </p>
      ) : null}
      <div className="dep-cards">
        {cards.map(([name, value, extra]) => (
          <div className={`dep-card ${extra ?? ''}`} key={name}>
            <small>{name}</small>
            <strong>{formatMoney(value)}</strong>
          </div>
        ))}
      </div>
      <div className="dep-actions">
        {can.collect ? button('collect', 'Record collection', true) : null}
        {can.deduct ? button('deduct', 'Record deduction') : null}
        {can.refund ? button('refund', 'Record refund') : null}
        {can.opening ? button('opening', 'Add opening balance') : null}
        {can.configure ? button('configure', 'Change required amount') : null}
      </div>
      {can.collectionBlockedByHistory ? (
        <p className="fin-note">
          Nothing more can be collected after a deduction or refund on this booking.
        </p>
      ) : null}
      {d.transactions.length === 0 ? (
        <p className="fin-lede">No money has been recorded yet.</p>
      ) : (
        <div className="fin-table-wrap">
          <table className="fin-table">
            <caption className="sr-only">Deposit history</caption>
            <thead>
              <tr>
                <th>Date</th>
                <th>Entry</th>
                <th className="num">Amount</th>
                <th>Method and reference</th>
                <th>Reason and notes</th>
                <th>Recorded by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {d.transactions.map((t) => (
                <tr key={t.id} className={t.reversedByTransactionId ? 'fin-struck' : undefined}>
                  <td>
                    {formatDate(
                      t.transactionDate ?? t.openingEffectiveDate ?? t.createdAt.slice(0, 10),
                    )}
                  </td>
                  <td>
                    {entryLabel(t)}
                    {t.reversedByTransactionId ? <Tag>Reversed</Tag> : null}
                  </td>
                  <td className="num">{formatMoney(t.amount)}</td>
                  <td>
                    {t.method ? depositMethodLabels[t.method] : '—'}
                    {t.reference ? <small> · {t.reference}</small> : null}
                  </td>
                  <td>
                    {t.reason ?? '—'}
                    {t.notes ? <small> · {t.notes}</small> : null}
                  </td>
                  <td>{t.performerName}</td>
                  <td>
                    {receiptKind(t) && !t.reversedByTransactionId ? (
                      <a href={opsLinks.depositReceipt(view.bookingId, t.id)}>
                        {receiptKind(t) === 'receipt' ? 'Receipt' : 'Acknowledgement'}
                      </a>
                    ) : null}{' '}
                    {can.reverse && !t.reversesTransactionId && !t.reversedByTransactionId ? (
                      <button
                        type="button"
                        className="fin-link-button"
                        onClick={() => onAction({ kind: 'reverse', entry: t })}
                      >
                        Reverse
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const titles = {
  configure: 'Required security deposit',
  collect: 'Record a deposit collection',
  deduct: 'Record a deduction',
  refund: 'Record a refund',
  opening: 'Opening balance (money taken before Nook)',
  reverse: 'Reverse a mistaken entry',
} as const;

function DepositDialog({
  view,
  action,
  onClose,
  onDone,
}: {
  view: DepositView;
  action: Action;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const ref = useModalFocus<HTMLFormElement>();
  const save = useGuardedAction();
  const d = view.deposit;
  const kind = action.kind;
  const [values, setValues] = useState<Record<string, string>>({
    method: 'CASH',
    date: istDate(),
    amount: kind === 'configure' ? (d?.requiredAmount ?? '') : '',
    effectiveDate: istDate(),
  });
  const [confirmed, setConfirmed] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // An unchanged retry reuses the key, so the server records the money once.
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const value = (name: string) => (values[name] ?? '').trim();
  const set = (name: string) => (e: { target: { value: string } }) => {
    setValues((current) => ({ ...current, [name]: e.target.value }));
    setProblem(null);
  };
  const impact = action.kind === 'reverse' && d ? reversalImpact(d, action.entry) : null;
  const openingParts = ['amount', 'deducted', 'refunded'].map((n) => optionalAmount(value(n)));
  const openingHeld = openingParts.every((p) => p !== null)
    ? openingParts[0]! - openingParts[1]! - openingParts[2]!
    : null;

  function validate(): string | null {
    const reasonNeeded = kind === 'deduct' || kind === 'refund' || kind === 'reverse';
    if (kind === 'configure')
      return optionalAmount(value('amount')) === null || value('amount') === ''
        ? 'Enter the required amount.'
        : null;
    if (kind !== 'reverse' && !isValidAmountInput(value('amount')))
      return 'Enter an amount greater than zero with at most 2 decimals.';
    if (reasonNeeded && value('reason').length < 3) return 'Give a reason (at least 3 characters).';
    if (kind === 'reverse') {
      if (!impact) return 'Reverse the deductions and refunds that depend on this entry first.';
      return confirmed ? null : 'Confirm that this was a recording mistake.';
    }
    if (kind === 'opening') {
      if (openingHeld === null) return 'Check the deducted and refunded amounts.';
      const held = optionalAmount(value('held'));
      if (value('held') === '' || held === null) return 'Enter the amount you hold today.';
      if (held !== openingHeld)
        return `These figures give ₹${money(openingHeld)} held, but you entered ₹${money(held)}.`;
      if (openingParts[0]! > toMinorUnits(d!.requiredAmount))
        return 'Collected cannot exceed the required deposit.';
      if ((openingParts[1]! > 0n || openingParts[2]! > 0n) && value('reason').length < 3)
        return 'Give a reason for the earlier deduction or refund.';
      return value('effectiveDate') ? null : 'Enter the opening balance date.';
    }
    const limit = kind === 'collect' ? d!.outstandingCollection : d!.heldBalance;
    if (toMinorUnits(value('amount')) > toMinorUnits(limit))
      return `The amount cannot exceed ${formatMoney(limit)}.`;
    if (!value('date') || value('date') > istDate())
      return 'Enter a date that is not in the future.';
    return null;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = validate();
    if (found) return setProblem(found);
    if (!reviewing) return setReviewing(true);
    const optional = (name: string) => value(name) || undefined;
    await save.run(async () => {
      if (action.kind === 'configure') {
        await depositApi.configure(view.bookingId, value('amount'));
        return onDone('Required amount saved.');
      }
      const [path, body] =
        action.kind === 'reverse'
          ? ([
              'reversals',
              {
                transactionId: action.entry.id,
                reason: value('reason'),
                confirmNoMoneyMoved: true,
              },
            ] as const)
          : action.kind === 'opening'
            ? ([
                'opening-balance',
                {
                  collectedAmount: value('amount'),
                  deductedAmount: value('deducted') || '0',
                  refundedAmount: value('refunded') || '0',
                  heldBalance: value('held'),
                  effectiveDate: value('effectiveDate'),
                  collectionDate: optional('collectionDate'),
                  reference: optional('reference'),
                  reason: optional('reason'),
                  notes: optional('notes'),
                },
              ] as const)
            : ([
                action.kind === 'collect'
                  ? 'collections'
                  : action.kind === 'deduct'
                    ? 'deductions'
                    : 'refunds',
                {
                  amount: value('amount'),
                  transactionDate: value('date'),
                  reference: optional('reference'),
                  reason: optional('reason'),
                  notes: optional('notes'),
                  ...(action.kind === 'deduct' ? {} : { method: value('method') }),
                },
              ] as const);
      const fingerprint = JSON.stringify([path, body]);
      if (attempt.current?.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: crypto.randomUUID() };
      await depositApi.post(d!.id, path, body, attempt.current.key);
      onDone(action.kind === 'reverse' ? 'Entry reversed.' : 'Recorded.');
    });
  }

  const input = (label: string, name: string, props: Record<string, unknown> = {}) => (
    <Field label={label}>
      <input value={values[name] ?? ''} onChange={set(name)} {...props} />
    </Field>
  );
  const amountInput = (label: string, name: string) =>
    input(label, name, { inputMode: 'decimal', autoComplete: 'off' });

  let fields: ReactNode;
  if (action.kind === 'reverse') {
    const t = action.entry;
    fields = (
      <>
        <dl className="dep-review">
          <div>
            <dt>Original entry</dt>
            <dd>
              {entryLabel(t)} · {formatMoney(t.amount)}
            </dd>
          </div>
          {impact ? (
            <div>
              <dt>Held balance</dt>
              <dd>
                {formatMoney(impact.heldBefore)} → {formatMoney(impact.heldAfter)}
              </dd>
            </div>
          ) : null}
        </dl>
        <p className="dep-warning">
          Use this only when the entry was <strong>recorded by mistake</strong>. If money really
          changed hands, do not reverse it. Recording a returned refund is not supported yet.
        </p>
        {input('Reason for the correction', 'reason', { maxLength: 500 })}
        <label className="dep-check">
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => {
              setConfirmed(e.target.checked);
              setProblem(null);
            }}
          />
          <span>This was a recording mistake. No money moved.</span>
        </label>
      </>
    );
  } else if (kind === 'configure') {
    fields = amountInput('Required amount (₹)', 'amount');
  } else if (kind === 'opening') {
    fields = (
      <>
        <p className="fin-note">
          For money the hostel already took. It is not counted as a new collection and gets no Nook
          receipt.
        </p>
        {amountInput('Collected earlier (₹)', 'amount')}
        {amountInput('Already deducted (₹, optional)', 'deducted')}
        {amountInput('Already refunded (₹, optional)', 'refunded')}
        {amountInput('Amount you hold today (₹)', 'held')}
        <p className="fin-note" role="status">
          {openingHeld === null
            ? 'Check the amounts.'
            : `Collected − deducted − refunded = ₹${money(openingHeld)}`}
        </p>
        {input('Opening balance date', 'effectiveDate', { type: 'date', max: istDate() })}
        {input('Original collection date (if known)', 'collectionDate', {
          type: 'date',
          max: istDate(),
        })}
        {input('Supporting reference', 'reference', { maxLength: 200 })}
        {input('Reason (needed for deductions or refunds)', 'reason', { maxLength: 500 })}
        {input('Notes (optional)', 'notes', { maxLength: 500 })}
      </>
    );
  } else {
    fields = (
      <>
        <p className="fin-note">
          {kind === 'collect'
            ? `Still to collect: ${formatMoney(d!.outstandingCollection)}`
            : `Available in the deposit: ${formatMoney(d!.heldBalance)}`}
        </p>
        {kind === 'refund' ? (
          <p className="dep-warning">
            Nook does not send money. Pay the resident yourself, then record it here.
          </p>
        ) : null}
        {amountInput('Amount (₹)', 'amount')}
        {kind !== 'deduct' ? (
          <Field label="Payment method">
            <select value={values.method} onChange={set('method')}>
              {Object.entries(depositMethodLabels).map(([key, text]) => (
                <option key={key} value={key}>
                  {text}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {input('Date', 'date', { type: 'date', max: istDate() })}
        {input('Reference (optional)', 'reference', { maxLength: 200 })}
        {input(kind === 'collect' ? 'Reason (optional)' : 'Reason', 'reason', { maxLength: 500 })}
        {input('Notes (optional)', 'notes', { maxLength: 500 })}
      </>
    );
  }

  const summary: Array<[string, string]> = [
    ['Resident', view.residentName],
    ...(action.kind === 'reverse'
      ? ([
          ['Reversing', `${entryLabel(action.entry)} ${formatMoney(action.entry.amount)}`],
          ['Held after', formatMoney(impact?.heldAfter)],
        ] as Array<[string, string]>)
      : ([
          [kind === 'opening' ? 'Collected earlier' : 'Amount', formatMoney(value('amount'))],
        ] as Array<[string, string]>)),
    ...(kind === 'opening'
      ? ([['Held today', formatMoney(value('held'))]] as Array<[string, string]>)
      : []),
    ...(kind === 'collect' || kind === 'refund'
      ? ([
          ['Method', depositMethodLabels[value('method') as DepositMethod]],
          ['Date', formatDate(value('date'))],
        ] as Array<[string, string]>)
      : []),
    ...(value('reason') ? ([['Reason', value('reason')]] as Array<[string, string]>) : []),
  ];

  return (
    <div className="fin-modal-backdrop">
      <form
        ref={ref}
        className="fin-modal"
        role="dialog"
        aria-modal="true"
        aria-label={titles[kind]}
        tabIndex={-1}
        onSubmit={(e) => void submit(e)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !save.busy) onClose();
        }}
        noValidate
      >
        <h3>{reviewing ? 'Please check and confirm' : titles[kind]}</h3>
        {reviewing ? (
          <dl className="dep-review">
            {summary.map(([name, text]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        ) : (
          fields
        )}
        <FormError message={problem ?? save.error} />
        <div className="fin-modal-actions">
          <button
            type="button"
            className="outline-button"
            disabled={save.busy}
            onClick={() => (reviewing ? setReviewing(false) : onClose())}
          >
            {reviewing ? 'Back' : 'Cancel'}
          </button>
          <button type="submit" className="primary-button" disabled={save.busy}>
            {save.busy ? 'Saving…' : reviewing ? 'Confirm' : 'Review'}
          </button>
        </div>
      </form>
    </div>
  );
}

/** Every booking of one resident that has a deposit, including ended and cancelled ones. */
export function ResidentDepositsCard({ residentId }: { residentId: string }) {
  const { data, loading, error, reload } = useAsync(
    () => depositApi.forResident(residentId),
    [residentId],
  );
  const withDeposit = data?.items.filter((item) => item.deposit) ?? [];
  return (
    <section className="profile-card" aria-labelledby="deposits-heading">
      <h3 id="deposits-heading" className="profile-section-title">
        Security deposit
      </h3>
      {loading && !data ? <LoadingState label="Loading deposits…" /> : null}
      {error ? <ErrorState message={error} onRetry={reload} /> : null}
      {data && withDeposit.length === 0 ? (
        <p className="fin-lede">
          No deposit recorded. Open a booking to set one up
          {data.items[0] ? (
            <>
              : <a href={opsLinks.booking(data.items[0].bookingId)}>latest booking</a>
            </>
          ) : null}
          .
        </p>
      ) : null}
      {withDeposit.length > 0 ? (
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Booking</th>
                <th className="num">Required</th>
                <th className="num">Collected</th>
                <th className="num">Held</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {withDeposit.map(({ deposit, ...booking }) => (
                <tr key={booking.bookingId}>
                  <td>
                    {formatDate(booking.startDate.slice(0, 10))}
                    {booking.bookingStatus === 'CANCELLED' ? <Tag>Cancelled</Tag> : null}
                  </td>
                  <td className="num">{formatMoney(deposit!.requiredAmount)}</td>
                  <td className="num">{formatMoney(deposit!.collectedAmount)}</td>
                  <td className="num">{formatMoney(deposit!.heldBalance)}</td>
                  <td>
                    <Tag>{settlementLabels[deposit!.settlementStatus]}</Tag>
                  </td>
                  <td>
                    <a href={opsLinks.booking(booking.bookingId)}>Open</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

/** Asks for the audited reason when a booking with money still held is cancelled. */
export function PendingRefundDialog({
  held,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  held: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const ref = useModalFocus<HTMLFormElement>();
  const [reason, setReason] = useState('');
  return (
    <div className="fin-modal-backdrop">
      <form
        ref={ref}
        className="fin-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Cancel booking with a deposit held"
        tabIndex={-1}
        onSubmit={(e) => {
          e.preventDefault();
          if (reason.trim().length >= 3) onConfirm(reason.trim());
        }}
      >
        <h3>{formatMoney(held)} of deposit is still held</h3>
        <p className="fin-lede">
          Cancelling does not refund or remove it. You can settle it afterwards from this booking.
          To settle it first, close this and open the booking.
        </p>
        <Field label="Why is the refund being left pending?">
          <textarea value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <FormError message={error} />
        <div className="fin-modal-actions">
          <button type="button" className="outline-button" onClick={onCancel} disabled={busy}>
            Keep booking
          </button>
          <button className="primary-button" disabled={busy || reason.trim().length < 3}>
            {busy ? 'Cancelling…' : 'Cancel with refund pending'}
          </button>
        </div>
      </form>
    </div>
  );
}
