import { api } from '../../api/index.js';
import { formatDate } from '../../lib/format.js';
import { hrefs } from '../../lib/route.js';
import { useResource } from '../../lib/useResource.js';
import { useState, type FormEvent, type ChangeEvent } from 'react';
import { Banner, EmptyState, ErrorState, SkeletonRows } from '../../ui/Feedback.js';
import { Card, DefList, PageHeader } from '../../ui/Layout.js';
import { Button } from '../../ui/Button.js';

/** Exported so the Home dashboard words a notice's status exactly as the Vacating Notice page does. */
export const statuses: Record<string, string> = {
  PENDING: 'Pending review',
  APPROVED: 'Approved',
  INSUFFICIENT_NOTICE: 'Insufficient notice',
  WAIVED: 'Waived by owner',
  WITHDRAWN: 'Withdrawn',
  COMPLETED: 'Completed',
};

const statusTones: Record<string, 'info' | 'warning' | 'success' | 'error'> = {
  PENDING: 'info',
  APPROVED: 'success',
  INSUFFICIENT_NOTICE: 'warning',
  WAIVED: 'info',
  WITHDRAWN: 'error',
  COMPLETED: 'success',
};

export function VacatingNoticePage() {
  const { state, reload } = useResource((s) => api.vacatingNotices(s), []);
  const [action, setAction] = useState<'submit' | 'modify' | 'withdraw' | null>(null);
  const [formData, setFormData] = useState({
    bookingId: '',
    intendedDepartureDate: '',
    noticeId: '',
    modifiedDepartureDate: '',
    reason: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const notices = state.status === 'ready' ? state.data.items : [];
  const activeNotice = notices.find((n) =>
    ['PENDING', 'APPROVED', 'INSUFFICIENT_NOTICE', 'WAIVED'].includes(n.status),
  );
  const canSubmit = !activeNotice || ['WITHDRAWN', 'COMPLETED'].includes(activeNotice.status);

  function handleChange(field: string, value: string) {
    setFormData((prev) => ({ ...prev, [field]: value }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrors({});
    const { bookingId, intendedDepartureDate } = formData;
    if (!bookingId) {
      setErrors({ bookingId: 'Select a booking' });
      return;
    }
    if (!intendedDepartureDate) {
      setErrors({ intendedDepartureDate: 'Choose your intended departure date' });
      return;
    }
    if (new Date(intendedDepartureDate) <= new Date()) {
      setErrors({ intendedDepartureDate: 'Departure date must be in the future' });
      return;
    }
    setSubmitting(true);
    try {
      await api.submitVacatingNotice(bookingId, intendedDepartureDate);
      setAction(null);
      setFormData({
        bookingId: '',
        intendedDepartureDate: '',
        noticeId: '',
        modifiedDepartureDate: '',
        reason: '',
      });
      reload();
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to submit notice' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleModify(e: FormEvent) {
    e.preventDefault();
    setErrors({});
    const { noticeId, modifiedDepartureDate, reason } = formData;
    if (!modifiedDepartureDate) {
      setErrors({ modifiedDepartureDate: 'Choose the new departure date' });
      return;
    }
    if (new Date(modifiedDepartureDate) <= new Date()) {
      setErrors({ modifiedDepartureDate: 'Departure date must be in the future' });
      return;
    }
    if (!reason.trim() || reason.trim().length < 3) {
      setErrors({ reason: 'Enter a reason (at least 3 characters)' });
      return;
    }
    setSubmitting(true);
    try {
      await api.requestNoticeModification(noticeId, modifiedDepartureDate, reason.trim());
      setAction(null);
      setFormData({
        bookingId: '',
        intendedDepartureDate: '',
        noticeId: '',
        modifiedDepartureDate: '',
        reason: '',
      });
      reload();
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to request modification' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleWithdraw(e: FormEvent) {
    e.preventDefault();
    setErrors({});
    const { noticeId, reason } = formData;
    if (!reason.trim() || reason.trim().length < 3) {
      setErrors({ reason: 'Enter a reason (at least 3 characters)' });
      return;
    }
    setSubmitting(true);
    try {
      await api.requestNoticeWithdrawal(noticeId, reason.trim());
      setAction(null);
      setFormData({
        bookingId: '',
        intendedDepartureDate: '',
        noticeId: '',
        modifiedDepartureDate: '',
        reason: '',
      });
      reload();
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to request withdrawal' });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rp-stack rp-stack--lg">
      <PageHeader
        title="Vacating Notice"
        subtitle="Submit or track your 30-day notice to vacate."
      />
      <div className="rp-linkrow">
        <a className="rp-link" href={hrefs.stay}>
          Back to Stay
        </a>
        <a className="rp-link" href={hrefs.deposits}>
          Security deposit
        </a>
      </div>

      {state.status === 'loading' && (
        <Card>
          <SkeletonRows label="Loading your notice" />
        </Card>
      )}
      {state.status === 'error' && (
        <Card>
          <ErrorState error={state.error} onRetry={reload} />
        </Card>
      )}

      {state.status === 'ready' && (
        <>
          {canSubmit && action !== 'modify' && action !== 'withdraw' && (
            <Card>
              <h3>Submit Vacating Notice</h3>
              <Banner tone="info">
                You may submit a vacating notice at any time during your stay. The notice period is{' '}
                <strong>30 calendar days</strong>
                from the date you submit this notice. The notice period does not start from the
                management review date.
              </Banner>
              <form onSubmit={handleSubmit} noValidate>
                <div className="rp-field">
                  <label className="rp-field__label" htmlFor="booking-select">
                    Booking
                  </label>
                  <select
                    id="booking-select"
                    className="rp-field__input"
                    value={formData.bookingId}
                    onChange={(e: ChangeEvent<HTMLSelectElement>) =>
                      handleChange('bookingId', e.target.value)
                    }
                  >
                    <option value="">Select a booking</option>
                    {state.data.bookings.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.hostelName}
                      </option>
                    )) || []}
                  </select>
                  {errors.bookingId && <p className="rp-field__error">{errors.bookingId}</p>}
                </div>
                <div className="rp-field">
                  <label className="rp-field__label" htmlFor="departure-date">
                    Intended departure date
                  </label>
                  <input
                    id="departure-date"
                    type="date"
                    className="rp-field__input"
                    min={new Date().toISOString().slice(0, 10)}
                    value={formData.intendedDepartureDate}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      handleChange('intendedDepartureDate', e.target.value)
                    }
                    required
                  />
                  {errors.intendedDepartureDate && (
                    <p className="rp-field__error">{errors.intendedDepartureDate}</p>
                  )}
                </div>
                <p className="rp-muted">
                  The 30-day notice period starts from today. Management review delays do not extend
                  the notice period.
                </p>
                {errors.submit && <Banner tone="error">{errors.submit}</Banner>}
                <Button type="submit" disabled={submitting}>
                  {submitting ? 'Submitting…' : 'Submit notice'}
                </Button>
              </form>
            </Card>
          )}

          {activeNotice && !action && (
            <Card title={activeNotice.hostelName || 'Your notice'}>
              <DefList
                rows={[
                  { label: 'Notice submitted', value: formatDate(activeNotice.submittedAt) },
                  {
                    label: 'Intended departure',
                    value: formatDate(activeNotice.intendedDepartureDate),
                  },
                  { label: 'Notice period', value: `${activeNotice.noticePeriodDays} days` },
                  {
                    label: 'Notice completes',
                    value: formatDate(activeNotice.noticeCompletionDate),
                  },
                  { label: 'Days remaining', value: <strong>{activeNotice.remainingDays}</strong> },
                  {
                    label: 'Status',
                    value: (
                      <span
                        className={`rp-badge rp-badge--${statusTones[activeNotice.status] || 'info'}`}
                      >
                        {statuses[activeNotice.status] || activeNotice.status}
                      </span>
                    ),
                  },
                ]}
              />
              {activeNotice.waiverReason && (
                <Banner tone="info">Waiver reason: {activeNotice.waiverReason}</Banner>
              )}
              {activeNotice.modificationRequestedAt && (
                <Banner tone="warning">
                  Date modification requested — awaiting owner approval.
                </Banner>
              )}
              {activeNotice.withdrawalRequestedAt && activeNotice.status !== 'WITHDRAWN' && (
                <Banner tone="warning">Withdrawal requested — awaiting owner approval.</Banner>
              )}
              <div className="rp-stack">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setAction('modify');
                    setFormData({
                      ...formData,
                      noticeId: activeNotice.id,
                      modifiedDepartureDate: activeNotice.intendedDepartureDate,
                      reason: '',
                    });
                  }}
                >
                  Request date modification
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => {
                    setAction('withdraw');
                    setFormData({ ...formData, noticeId: activeNotice.id, reason: '' });
                  }}
                >
                  Request withdrawal
                </Button>
              </div>
            </Card>
          )}

          {action === 'modify' && activeNotice && (
            <Card>
              <h3>Request Date Modification</h3>
              <p className="rp-muted">
                Your original notice submission date ({formatDate(activeNotice.submittedAt)}) is
                preserved. The notice completion date will be recalculated from that date.
              </p>
              <form onSubmit={handleModify} noValidate>
                <div className="rp-field">
                  <label className="rp-field__label" htmlFor="modified-departure">
                    New intended departure date
                  </label>
                  <input
                    id="modified-departure"
                    type="date"
                    className="rp-field__input"
                    min={new Date().toISOString().slice(0, 10)}
                    value={formData.modifiedDepartureDate}
                    onChange={(e: ChangeEvent<HTMLInputElement>) =>
                      handleChange('modifiedDepartureDate', e.target.value)
                    }
                    required
                  />
                  {errors.modifiedDepartureDate && (
                    <p className="rp-field__error">{errors.modifiedDepartureDate}</p>
                  )}
                </div>
                <div className="rp-field">
                  <label className="rp-field__label" htmlFor="modify-reason">
                    Reason for modification (required)
                  </label>
                  <textarea
                    id="modify-reason"
                    className="rp-field__textarea"
                    value={formData.reason}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                      handleChange('reason', e.target.value)
                    }
                    rows={3}
                    required
                  />
                  {errors.reason && <p className="rp-field__error">{errors.reason}</p>}
                </div>
                {errors.submit && <Banner tone="error">{errors.submit}</Banner>}
                <div className="rp-stack">
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Requesting…' : 'Request modification'}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setAction(null);
                      setFormData({
                        bookingId: '',
                        intendedDepartureDate: '',
                        noticeId: '',
                        modifiedDepartureDate: '',
                        reason: '',
                      });
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {action === 'withdraw' && activeNotice && (
            <Card>
              <h3>Request Notice Withdrawal</h3>
              <Banner tone="warning">
                Withdrawing your notice means you intend to stay. The owner must approve the
                withdrawal.
              </Banner>
              <form onSubmit={handleWithdraw} noValidate>
                <div className="rp-field">
                  <label className="rp-field__label" htmlFor="withdraw-reason">
                    Reason for withdrawal (required)
                  </label>
                  <textarea
                    id="withdraw-reason"
                    className="rp-field__textarea"
                    value={formData.reason}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                      handleChange('reason', e.target.value)
                    }
                    rows={3}
                    required
                  />
                  {errors.reason && <p className="rp-field__error">{errors.reason}</p>}
                </div>
                {errors.submit && <Banner tone="error">{errors.submit}</Banner>}
                <div className="rp-stack">
                  <Button type="submit" disabled={submitting}>
                    {submitting ? 'Requesting…' : 'Request withdrawal'}
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setAction(null);
                      setFormData({
                        bookingId: '',
                        intendedDepartureDate: '',
                        noticeId: '',
                        modifiedDepartureDate: '',
                        reason: '',
                      });
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {!activeNotice && state.data?.items.length === 0 && !action && (
            <Card>
              <EmptyState
                icon="mail"
                title="No vacating notice"
                text="Submit a notice when you plan to vacate. The 30-day notice period starts from your submission date."
              />
            </Card>
          )}

          {state.data && state.data.items.length > 0 && !action && (
            <details>
              <summary>All notices</summary>
              <ul className="rp-list">
                {state.data.items.map((n) => (
                  <li key={n.id}>
                    <div className="rp-row">
                      <div className="rp-row__main">
                        <strong>{statuses[n.status] || n.status}</strong>
                        <p>
                          {formatDate(n.submittedAt)} → {formatDate(n.intendedDepartureDate)}
                        </p>
                        {n.waiverReason && <p className="rp-muted">Waived: {n.waiverReason}</p>}
                      </div>
                      <div className="rp-row__side">
                        <span className={`rp-badge rp-badge--${statusTones[n.status] || 'info'}`}>
                          {statuses[n.status] || n.status}
                        </span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}
