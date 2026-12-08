import { useState, type FormEvent } from 'react';
import '../finance/finance.css';
import './deposit.css';
import { useAuth } from '../auth/AuthContext';
import { formatDate, formatMoney, istDate, monthLabel } from '../finance/financeFormat';
import { depositApi } from './depositApi';
import {
  depositPlan,
  emptySetup,
  fixed,
  setupRequest,
  setupSummary,
  validateSetup,
  type SetupForm,
} from './financialSetupRules';
import { opsApi } from './opsApi';
import { Field, FormError, Tag, useGuardedAction } from './ui';

/** One-time financial setup for a resident admitted without it. It never creates an invoice. */
export function FinancialSetup({ bookingId, onDone }: { bookingId: string; onDone: () => void }) {
  const { state } = useAuth();
  const [form, setForm] = useState<SetupForm>(emptySetup);
  const [errors, setErrors] = useState<ReturnType<typeof validateSetup>>({});
  const [reviewing, setReviewing] = useState(false);
  const action = useGuardedAction();

  if (state.status !== 'authenticated') return null;
  if (state.user.role !== 'OWNER')
    return <p className="fin-note">Only the owner can complete financial setup.</p>;

  const set = <K extends keyof SetupForm>(key: K, value: SetupForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));
  const amount = (key: 'monthlyRent' | 'depositRequired' | 'depositHeld' | 'openingDues') => (
    <input
      inputMode="decimal"
      autoComplete="off"
      value={form[key]}
      onChange={(e) => set(key, e.target.value)}
    />
  );

  function review(event: FormEvent) {
    event.preventDefault();
    const found = validateSetup(form, istDate());
    setErrors(found);
    if (Object.keys(found).length === 0) setReviewing(true);
  }

  async function save() {
    await action.run(async () => {
      const view = await depositApi.read(bookingId);
      const plan = depositPlan(form, view.deposit);
      if (plan.action === 'conflict')
        throw new Error(
          'The deposit already recorded for this booking is different. Check the Security deposit section below, then try again.',
        );
      if (plan.action === 'record') {
        const deposit = await depositApi.configure(bookingId, fixed(form.depositRequired));
        const held = fixed(form.depositHeld);
        if (held !== '0.00')
          await depositApi.post(
            deposit.id,
            'opening-balance',
            {
              collectedAmount: held,
              deductedAmount: '0.00',
              refundedAmount: '0.00',
              heldBalance: held,
              effectiveDate: form.balanceDate,
            },
            `financial-setup:${deposit.id}:${view.deposit?.transactions.length ?? 0}`,
          );
      }
      await opsApi.bookings.financialSetup(
        bookingId,
        setupRequest(form, plan.action === 'keep' ? plan.totals : null),
      );
      onDone();
    });
  }

  const dues = reviewing ? fixed(form.openingDues) : '0.00';
  return (
    <section className="ops-section" aria-labelledby="financial-setup-title">
      <h3 id="financial-setup-title">
        Financial setup <Tag>Pending</Tag>
      </h3>
      {reviewing ? (
        <>
          <p className="fin-lede">Check every figure. Saved setup cannot be edited here.</p>
          <dl className="ops-kv">
            <dt>Monthly rent</dt>
            <dd>{formatMoney(fixed(form.monthlyRent))}</dd>
            <dt>Required deposit</dt>
            <dd>{formatMoney(fixed(form.depositRequired))}</dd>
            <dt>Deposit already held</dt>
            <dd>{formatMoney(fixed(form.depositHeld))}</dd>
            <dt>Opening dues</dt>
            <dd>{formatMoney(dues)}</dd>
            {dues !== '0.00' ? (
              <>
                <dt>Dues recorded in</dt>
                <dd>{form.duesReference.trim()}</dd>
              </>
            ) : null}
            <dt>Balances as of</dt>
            <dd>{formatDate(form.balanceDate)}</dd>
            <dt>First billing month</dt>
            <dd>{monthLabel(form.billingFromMonth)}</dd>
            <dt>Rent due</dt>
            <dd>Day {Number(form.rentDueDay)} of each month</dd>
          </dl>
          {dues !== '0.00' ? (
            <p className="fin-warning">
              Opening dues are recorded for reference only. Nook will not invoice or collect them.
            </p>
          ) : null}
          <p className="fin-note">
            Saving authorises billing from {monthLabel(form.billingFromMonth)}. It creates no
            invoice and records no rent payment.
          </p>
          <FormError message={action.error} />
          <div className="fin-actions">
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
              className="primary-button"
              disabled={action.busy}
              onClick={() => void save()}
            >
              {action.busy ? 'Saving…' : 'Save financial setup'}
            </button>
          </div>
        </>
      ) : (
        <form className="fin-form fin-setup" onSubmit={review} noValidate>
          <div className="fin-sections">
            <fieldset className="fin-section">
              <legend>Rent</legend>
              <Field label="Monthly rent (₹)" error={errors.monthlyRent}>
                {amount('monthlyRent')}
              </Field>
              <Field label="First billing month" error={errors.billingFromMonth}>
                <input
                  type="month"
                  value={form.billingFromMonth}
                  onChange={(e) => set('billingFromMonth', e.target.value)}
                />
              </Field>
              <Field label="Rent due day (1–28)" error={errors.rentDueDay}>
                <input
                  inputMode="numeric"
                  value={form.rentDueDay}
                  onChange={(e) => set('rentDueDay', e.target.value)}
                />
              </Field>
            </fieldset>
            <fieldset className="fin-section">
              <legend>Security deposit</legend>
              <Field label="Required security deposit (₹)" error={errors.depositRequired}>
                {amount('depositRequired')}
              </Field>
              <Field label="Deposit already held (₹)" error={errors.depositHeld}>
                {amount('depositHeld')}
              </Field>
            </fieldset>
            <fieldset className="fin-section">
              <legend>Opening balance</legend>
              <Field label="Unpaid rent from before billing starts (₹)" error={errors.openingDues}>
                {amount('openingDues')}
              </Field>
              <Field label="Dues reference (if any dues)" error={errors.duesReference}>
                <input
                  value={form.duesReference}
                  onChange={(e) => set('duesReference', e.target.value)}
                />
              </Field>
              <Field label="Balances as of" error={errors.balanceDate}>
                <input
                  type="date"
                  max={istDate()}
                  value={form.balanceDate}
                  onChange={(e) => set('balanceDate', e.target.value)}
                />
              </Field>
            </fieldset>
          </div>
          <Summary form={form} />
          <label className="fin-check">
            <input
              type="checkbox"
              checked={form.rentNotCollected}
              onChange={(e) => set('rentNotCollected', e.target.checked)}
            />
            No rent for the first billing month or later has been collected, and the dues above do
            not include it.
          </label>
          <FormError message={errors.rentNotCollected ?? null} />
          <button type="submit" className="primary-button">
            Review
          </button>
        </form>
      )}
    </section>
  );
}

/** Updates as the owner types. A value that is blank or not yet valid shows as a dash, never as zero. */
function Summary({ form }: { form: SetupForm }) {
  const values = setupSummary(form);
  const money = (value: string | null) => (value === null ? '—' : formatMoney(value));
  const cards: Array<[string, string]> = [
    ['Monthly rent', money(values.monthlyRent)],
    ['Deposit still to collect', money(values.depositToCollect)],
    ['Opening dues', money(values.openingDues)],
    ['First billing month', values.month ? monthLabel(values.month) : '—'],
  ];
  return (
    <div className="dep-cards" aria-live="polite" aria-label="Financial summary">
      {cards.map(([name, value]) => (
        <div className="dep-card" key={name}>
          <small>{name}</small>
          <strong>{value}</strong>
        </div>
      ))}
    </div>
  );
}
