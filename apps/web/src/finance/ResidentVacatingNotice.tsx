import { useState, useEffect } from 'react';
import { Field, FormError, useGuardedAction } from '../ops/ui';
import { LoadingState, ErrorState, EmptyState, useAsync } from './shared';
import {
  noticePeriodApi,
  type VacatingNotice,
  formatDateOnly,
  noticeStatusLabels,
} from './noticePeriodApi';
import './deposit.css';

const STATUS_COLORS: Record<string, string> = {
  PENDING: 'status-pending',
  APPROVED: 'status-approved',
  INSUFFICIENT_NOTICE: 'status-warning',
  WAIVED: 'status-waived',
  WITHDRAWN: 'status-withdrawn',
  COMPLETED: 'status-completed',
};

function StatusTag({ status }: { status: string }) {
  return (
    <span className={`fin-tag ${STATUS_COLORS[status] ?? ''}`}>
      {noticeStatusLabels[status] ?? status}
    </span>
  );
}

type FormData = { intendedDepartureDate: string; modifiedDepartureDate: string; reason: string };

export function ResidentVacatingNotice({ bookingId }: { bookingId: string }) {
  const [notice, setNotice] = useState<VacatingNotice | null>(null);
  const [action, setAction] = useState<'submit' | 'modify' | 'withdraw' | null>(null);
  const [formData, setFormData] = useState<FormData>({
    intendedDepartureDate: '',
    modifiedDepartureDate: '',
    reason: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const submit = useGuardedAction();

  const load = useAsync(() => noticePeriodApi.residentList(), []);
  useEffect(() => {
    if (load.data?.items.length) {
      const active = load.data.items.find(
        (n) =>
          n.bookingId === bookingId &&
          ['PENDING', 'APPROVED', 'INSUFFICIENT_NOTICE', 'WAIVED'].includes(n.status),
      );
      if (active) setNotice(active);
      else if (load.data.items[0]) setNotice(load.data.items[0]);
    }
  }, [load.data, bookingId]);

  if (load.loading && !load.data) return <LoadingState label="Loading vacating notice…" />;
  if (load.error) return <ErrorState message={load.error} onRetry={load.reload} />;

  const canSubmit = !notice || ['WITHDRAWN', 'COMPLETED'].includes(notice.status);
  const isActive =
    notice && ['PENDING', 'APPROVED', 'INSUFFICIENT_NOTICE', 'WAIVED'].includes(notice.status);
  const isModificationPending = notice?.modificationRequestedAt && !notice?.modifiedDepartureDate;
  const isWithdrawalPending = notice?.withdrawalRequestedAt && notice?.status !== 'WITHDRAWN';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    const d = formData.intendedDepartureDate;
    if (!d) {
      setErrors({ intendedDepartureDate: 'Choose your intended departure date' });
      return;
    }
    if (new Date(d) <= new Date()) {
      setErrors({ intendedDepartureDate: 'Departure date must be in the future' });
      return;
    }
    try {
      await submit.run(async () => {
        const created = await noticePeriodApi.residentSubmit(bookingId, d);
        setNoticeMsg('Notice submitted. The owner will review it.');
        setNotice(created);
        setAction(null);
        setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to submit notice' });
    }
  }

  async function handleModify(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    const d = formData.modifiedDepartureDate;
    const r = formData.reason;
    if (!d) {
      setErrors({ modifiedDepartureDate: 'Choose the new departure date' });
      return;
    }
    if (new Date(d) <= new Date()) {
      setErrors({ modifiedDepartureDate: 'Departure date must be in the future' });
      return;
    }
    if (!r.trim() || r.trim().length < 3) {
      setErrors({ reason: 'Enter a reason (at least 3 characters)' });
      return;
    }
    try {
      await submit.run(async () => {
        await noticePeriodApi.residentRequestModification(notice!.id, d, r.trim());
        setNoticeMsg('Modification requested. The owner will review it.');
        setAction(null);
        setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to request modification' });
    }
  }

  async function handleWithdraw(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    const r = formData.reason;
    if (!r.trim() || r.trim().length < 3) {
      setErrors({ reason: 'Enter a reason (at least 3 characters)' });
      return;
    }
    try {
      await submit.run(async () => {
        await noticePeriodApi.residentRequestWithdrawal(notice!.id, r.trim());
        setNoticeMsg('Withdrawal requested. The owner will review it.');
        setAction(null);
        setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to request withdrawal' });
    }
  }

  return (
    <section className="deposit-panel profile-card" aria-label="Vacating Notice">
      <div className="fin-card-head">
        <h2>Vacating Notice</h2>
        {notice && <StatusTag status={notice.status} />}
      </div>

      {noticeMsg && (
        <p className="fin-success" role="status">
          {noticeMsg}
        </p>
      )}

      {canSubmit && !action && (
        <div className="ops-section">
          <p className="fin-lede">
            You may submit a vacating notice at any time during your stay. The notice period is{' '}
            <strong>30 calendar days</strong>
            from the date you submit this notice. The notice period does not start from the
            management review date.
          </p>
          <p className="fin-note">
            Once submitted, you can request a date modification or withdrawal, which the owner must
            approve. If your intended departure gives less than 30 days' notice, the owner may waive
            the shortfall with a mandatory reason.
          </p>
          <button
            className="primary-button"
            onClick={() => {
              setAction('submit');
              setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
            }}
          >
            Submit Vacating Notice
          </button>
        </div>
      )}

      {notice && isActive && !action && (
        <div className="ops-section">
          <dl className="ops-kv">
            <dt>Notice submitted</dt>
            <dd>{formatDateOnly(notice.submittedAt)}</dd>
            <dt>Intended departure</dt>
            <dd>{formatDateOnly(notice.intendedDepartureDate)}</dd>
            <dt>Notice period</dt>
            <dd>{notice.noticePeriodDays} days</dd>
            <dt>Notice completes</dt>
            <dd>{formatDateOnly(notice.noticeCompletionDate)}</dd>
            <dt>Days remaining</dt>
            <dd>
              <strong>{notice.remainingDays}</strong> day{notice.remainingDays === 1 ? '' : 's'}
            </dd>
            {notice.waiverReason && (
              <>
                <dt>Waiver reason</dt>
                <dd>{notice.waiverReason}</dd>
              </>
            )}
          </dl>
          <div className="ops-actions">
            <button
              className="outline-button"
              onClick={() => {
                setAction('modify');
                setFormData((prev) => ({
                  ...prev,
                  modifiedDepartureDate: notice.intendedDepartureDate,
                  reason: '',
                }));
              }}
            >
              Request date modification
            </button>
            <button
              className="outline-button"
              onClick={() => {
                setAction('withdraw');
                setFormData((prev) => ({ ...prev, reason: '' }));
              }}
            >
              Request withdrawal
            </button>
          </div>
          {isModificationPending && (
            <p className="fin-warning">Date modification requested — awaiting owner approval.</p>
          )}
          {isWithdrawalPending && (
            <p className="fin-warning">Withdrawal requested — awaiting owner approval.</p>
          )}
        </div>
      )}

      {action === 'submit' && (
        <form className="ops-form ops-section" onSubmit={handleSubmit} noValidate>
          <h3>Submit Vacating Notice</h3>
          <Field label="Intended departure date" error={errors.intendedDepartureDate}>
            <input
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={formData.intendedDepartureDate}
              onChange={(e) => setFormData({ ...formData, intendedDepartureDate: e.target.value })}
              required
            />
          </Field>
          <p className="fin-note">
            The 30-day notice period starts from today. Management review delays do not extend the
            notice period.
          </p>
          <FormError message={errors.submit ?? null} />
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Submitting…' : 'Submit notice'}
            </button>
            <button type="button" className="outline-button" onClick={() => setAction(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {action === 'modify' && (
        <form className="ops-form ops-section" onSubmit={handleModify} noValidate>
          <h3>Request Date Modification</h3>
          <p className="fin-note">
            Your original notice submission date (
            {notice?.submittedAt ? formatDateOnly(notice.submittedAt) : '—'}) is preserved. The
            notice completion date will be recalculated from that date.
          </p>
          <Field label="New intended departure date" error={errors.modifiedDepartureDate}>
            <input
              type="date"
              min={new Date().toISOString().slice(0, 10)}
              value={formData.modifiedDepartureDate}
              onChange={(e) => setFormData({ ...formData, modifiedDepartureDate: e.target.value })}
              required
            />
          </Field>
          <Field label="Reason for modification (required)" error={errors.reason}>
            <textarea
              rows={3}
              maxLength={500}
              value={formData.reason}
              onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
              required
            />
          </Field>
          <FormError message={errors.submit ?? null} />
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Requesting…' : 'Request modification'}
            </button>
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                setAction(null);
                setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {action === 'withdraw' && (
        <form className="ops-form ops-section" onSubmit={handleWithdraw} noValidate>
          <h3>Request Notice Withdrawal</h3>
          <p className="fin-warning">
            Withdrawing your notice means you intend to stay. The owner must approve the withdrawal.
          </p>
          <Field label="Reason for withdrawal (required)" error={errors.reason}>
            <textarea
              rows={3}
              maxLength={500}
              value={formData.reason}
              onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
              required
            />
          </Field>
          <FormError message={errors.submit ?? null} />
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Requesting…' : 'Request withdrawal'}
            </button>
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                setAction(null);
                setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {notice && ['WITHDRAWN', 'COMPLETED'].includes(notice.status) && !action && (
        <div className="ops-section">
          <p className="fin-lede">
            This notice is{' '}
            <strong>
              {noticeStatusLabels[notice.status]?.toLowerCase() ?? notice.status.toLowerCase()}
            </strong>
            .
          </p>
          <dl className="ops-kv">
            <dt>Notice submitted</dt>
            <dd>{formatDateOnly(notice.submittedAt)}</dd>
            <dt>Intended departure</dt>
            <dd>{formatDateOnly(notice.intendedDepartureDate)}</dd>
            <dt>Notice period</dt>
            <dd>{notice.noticePeriodDays} days</dd>
            <dt>Notice completed</dt>
            <dd>{formatDateOnly(notice.noticeCompletionDate)}</dd>
            {notice.withdrawalReason && (
              <>
                <dt>Withdrawal reason</dt>
                <dd>{notice.withdrawalReason}</dd>
              </>
            )}
          </dl>
          {notice.status === 'WITHDRAWN' && (
            <button
              className="primary-button"
              onClick={() => {
                setAction('submit');
                setFormData({ intendedDepartureDate: '', modifiedDepartureDate: '', reason: '' });
              }}
            >
              Submit New Vacating Notice
            </button>
          )}
        </div>
      )}

      {!notice && !load.loading && (
        <EmptyState
          title="No vacating notice"
          hint="Submit a notice when you plan to vacate. The 30-day notice period starts from your submission date."
        />
      )}
    </section>
  );
}
