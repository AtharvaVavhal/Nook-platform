import { useState, type FormEvent } from 'react';
import '../finance/finance.css';
import './deposit.css';
import { useAuth } from '../auth/AuthContext';
import { formatDate, formatMoney, monthLabel } from '../finance/financeFormat';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { opsApi, type RentOverview } from './opsApi';
import { scheduledRentIn, validateRentChange, type RentForm } from './rentRules';
import { Field, FormError, Tag, useGuardedAction } from './ui';

/** Current rent, scheduled changes and history. Changing it is for the owner; the API enforces that too. */
export function RentSection({
  bookingId,
  onChanged,
}: {
  bookingId: string;
  onChanged: () => void;
}) {
  const { state } = useAuth();
  const owner = state.status === 'authenticated' && state.user.role === 'OWNER';
  const { data, error, reload } = useAsync(() => opsApi.bookings.rent(bookingId), [bookingId]);
  const [editing, setEditing] = useState<{ form: RentForm; cancelling: boolean } | null>(null);

  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading rent…" />;
  if (data.currentRent === null) return null;
  const next = data.upcoming[0];
  // Only the last scheduled change can be cancelled, by recording the rent that applied before it.
  const last = data.upcoming.at(-1);
  const beforeLast = data.upcoming.at(-2)?.amount ?? data.currentRent;

  return (
    <section className="ops-section" aria-labelledby="rent-title">
      <h3 id="rent-title">Monthly rent</h3>
      <div className="dep-cards">
        <div className="dep-card">
          <small>Current monthly rent</small>
          <strong>{formatMoney(data.currentRent)}</strong>
        </div>
        <div className="dep-card">
          <small>Upcoming monthly rent</small>
          <strong>{next ? formatMoney(next.amount) : 'No change'}</strong>
        </div>
        <div className="dep-card">
          <small>Effective from</small>
          <strong>{next ? `1 ${monthLabel(next.effectiveMonth)}` : '—'}</strong>
        </div>
      </div>
      {data.upcoming.length > 1 ? (
        <p className="fin-note">
          Then{' '}
          {data.upcoming
            .slice(1)
            .map((c) => `${formatMoney(c.amount)} from ${monthLabel(c.effectiveMonth)}`)
            .join(', ')}
          .
        </p>
      ) : null}
      {editing ? (
        <RentChangeForm
          bookingId={bookingId}
          rent={data}
          start={editing.form}
          cancelling={editing.cancelling}
          onClose={(saved) => {
            setEditing(null);
            reload();
            if (saved) onChanged();
          }}
        />
      ) : owner && data.earliestMonth ? (
        <div className="fin-actions">
          <button
            type="button"
            className="primary-button"
            onClick={() =>
              setEditing({
                cancelling: false,
                form: { monthlyRent: '', effectiveMonth: data.earliestMonth!, reason: '' },
              })
            }
          >
            Change rent
          </button>
          {last ? (
            <button
              type="button"
              className="outline-button"
              onClick={() =>
                setEditing({
                  cancelling: true,
                  form: {
                    monthlyRent: beforeLast,
                    effectiveMonth: last.effectiveMonth,
                    reason: '',
                  },
                })
              }
            >
              Cancel the {monthLabel(last.effectiveMonth)} change
            </button>
          ) : null}
        </div>
      ) : null}
      {data.history.length ? (
        <div className="fin-table-wrap">
          <table className="fin-table">
            <caption className="sr-only">Rent revision history, newest first</caption>
            <thead>
              <tr>
                <th>From</th>
                <th className="num">Rent</th>
                <th>Reason</th>
                <th className="res-col-contact">Recorded</th>
              </tr>
            </thead>
            <tbody>
              {data.history.map((entry) => (
                <tr key={entry.revisionNo}>
                  <td>
                    {monthLabel(entry.effectiveMonth)} {entry.replaced ? <Tag>Replaced</Tag> : null}
                  </td>
                  <td className="num">
                    {formatMoney(entry.previousRent)} → {formatMoney(entry.monthlyRent)}
                  </td>
                  <td>{entry.reason}</td>
                  <td className="res-col-contact">
                    {formatDate(entry.createdAt.slice(0, 10))} · {entry.createdBy}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="fin-note">
          No changes since the agreed rent of {formatMoney(data.agreedRent)}.
        </p>
      )}
    </section>
  );
}

function RentChangeForm({
  bookingId,
  rent,
  start,
  cancelling,
  onClose,
}: {
  bookingId: string;
  rent: RentOverview;
  start: RentForm;
  cancelling: boolean;
  onClose: (saved: boolean) => void;
}) {
  const [form, setForm] = useState(start);
  const [errors, setErrors] = useState<ReturnType<typeof validateRentChange>>({});
  const [reviewing, setReviewing] = useState(false);
  const action = useGuardedAction();
  const set = (key: keyof RentForm, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const previous = scheduledRentIn(rent.currentRent!, rent.upcoming, form.effectiveMonth);

  function review(event: FormEvent) {
    event.preventDefault();
    const found = validateRentChange(form, {
      earliestMonth: rent.earliestMonth!,
      currentRent: rent.currentRent!,
      upcoming: rent.upcoming,
    });
    setErrors(found);
    if (Object.keys(found).length === 0) setReviewing(true);
  }

  async function save() {
    await action.run(async () => {
      await opsApi.bookings.reviseRent(bookingId, {
        monthlyRent: form.monthlyRent.trim(),
        effectiveMonth: form.effectiveMonth,
        reason: form.reason.trim(),
        // What the owner reviewed; the API refuses if it is no longer true.
        basedOnRevision: rent.revisionNo,
        expectedPreviousRent: previous,
      });
      onClose(true);
    });
  }

  if (reviewing)
    return (
      <div className="fin-section">
        <h4>{cancelling ? 'Review the cancellation' : 'Review the rent change'}</h4>
        <dl>
          <dt>Rent now set for {monthLabel(form.effectiveMonth)}</dt>
          <dd>{formatMoney(previous)}</dd>
          <dt>New rent</dt>
          <dd>{formatMoney(Number(form.monthlyRent).toFixed(2))}</dd>
          <dt>Effective from</dt>
          <dd>1 {monthLabel(form.effectiveMonth)}</dd>
          <dt>Reason (staff only)</dt>
          <dd>{form.reason.trim()}</dd>
        </dl>
        <p className="fin-warning">
          The resident sees this as soon as you confirm. Invoices already created do not change. A
          saved entry cannot be edited or deleted; to undo it, add another change.
        </p>
        <FormError message={action.error} />
        <div className="fin-actions">
          <button
            type="button"
            className="primary-button"
            disabled={action.busy}
            onClick={() => void save()}
          >
            {action.busy ? 'Saving…' : 'Confirm'}
          </button>
          <button
            type="button"
            className="outline-button"
            disabled={action.busy}
            onClick={() => setReviewing(false)}
          >
            Back
          </button>
          <button
            type="button"
            className="outline-button"
            disabled={action.busy}
            onClick={() => onClose(false)}
          >
            Close
          </button>
        </div>
      </div>
    );

  return (
    <form className="fin-form fin-section" onSubmit={review} noValidate>
      <Field label="New monthly rent (₹)" error={errors.monthlyRent}>
        <input
          inputMode="decimal"
          autoComplete="off"
          readOnly={cancelling}
          value={form.monthlyRent}
          onChange={(e) => set('monthlyRent', e.target.value)}
        />
      </Field>
      <Field label="Effective billing month" error={errors.effectiveMonth}>
        <input
          type="month"
          min={rent.earliestMonth!}
          readOnly={cancelling}
          value={form.effectiveMonth}
          onChange={(e) => set('effectiveMonth', e.target.value)}
        />
      </Field>
      <Field label="Reason (staff only)" error={errors.reason}>
        <input value={form.reason} onChange={(e) => set('reason', e.target.value)} />
      </Field>
      <div className="fin-actions">
        <button type="submit" className="primary-button">
          Review
        </button>
        <button type="button" className="outline-button" onClick={() => onClose(false)}>
          Close
        </button>
      </div>
    </form>
  );
}
