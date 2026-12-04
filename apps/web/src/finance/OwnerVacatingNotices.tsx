import { useState } from 'react';
import { Field, PageHead, useGuardedAction } from '../ops/ui';
import { LoadingState, ErrorState, EmptyState, Pager, useAsync } from './shared';
import { opsLinks } from '../ops/opsRoute';
import {
  noticePeriodApi,
  type VacatingNotice,
  formatDateOnly,
  noticeStatusLabels,
} from './noticePeriodApi';
import './deposit.css';

const STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  { value: 'PENDING', label: 'Pending' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'INSUFFICIENT_NOTICE', label: 'Insufficient notice' },
  { value: 'WAIVED', label: 'Waived' },
  { value: 'WITHDRAWN', label: 'Withdrawn' },
  { value: 'COMPLETED', label: 'Completed' },
] as const;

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

type FormData = {
  bookingId?: string;
  reason: string;
  intendedDepartureDate: string;
  receivedAt: string;
  offlineReason: string;
};

export function OwnerVacatingNotices() {
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [status, setStatus] = useState('');
  const [upcoming, setUpcoming] = useState(false);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<VacatingNotice | null>(null);
  const [action, setAction] = useState<
    'waive' | 'approveModification' | 'approveWithdrawal' | 'offline' | null
  >(null);
  const [formData, setFormData] = useState<FormData>({
    reason: '',
    intendedDepartureDate: '',
    receivedAt: '',
    offlineReason: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const submit = useGuardedAction();

  const load = useAsync(
    () => noticePeriodApi.ownerList({ search: appliedSearch, status, page, limit: 20, upcoming }),
    [appliedSearch, status, page, upcoming],
  );

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setAppliedSearch(search.trim());
    setPage(1);
    setSelected(null);
  }

  async function handleWaive(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    if (!formData.reason.trim() || formData.reason.trim().length < 3) {
      setErrors({ reason: 'Enter a waiver reason (at least 3 characters)' });
      return;
    }
    try {
      await submit.run(async () => {
        await noticePeriodApi.ownerWaive(selected!.id, formData.reason.trim());
        setNoticeMsg('Notice waived. The insufficient notice shortfall has been waived.');
        setAction(null);
        setFormData({ reason: '', intendedDepartureDate: '', receivedAt: '', offlineReason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to waive notice' });
    }
  }

  async function handleApproveModification(e: React.FormEvent) {
    e.preventDefault();
    try {
      await submit.run(async () => {
        await noticePeriodApi.ownerApproveModification(
          selected!.id,
          formData.reason.trim() || undefined,
        );
        setNoticeMsg('Date modification approved. The notice completion date has been updated.');
        setAction(null);
        setFormData({ reason: '', intendedDepartureDate: '', receivedAt: '', offlineReason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to approve modification' });
    }
  }

  async function handleApproveWithdrawal(e: React.FormEvent) {
    e.preventDefault();
    try {
      await submit.run(async () => {
        await noticePeriodApi.ownerApproveWithdrawal(
          selected!.id,
          formData.reason.trim() || undefined,
        );
        setNoticeMsg('Withdrawal approved. The notice has been withdrawn.');
        setAction(null);
        setFormData({ reason: '', intendedDepartureDate: '', receivedAt: '', offlineReason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to approve withdrawal' });
    }
  }

  async function handleRecordOffline(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    const { intendedDepartureDate, receivedAt, offlineReason } = formData;
    if (!formData.bookingId?.trim() && !selected?.bookingId) {
      setErrors({ bookingId: 'Enter the booking ID from the booking page' });
      return;
    }
    if (!intendedDepartureDate) {
      setErrors({ intendedDepartureDate: 'Choose intended departure date' });
      return;
    }
    if (!receivedAt) {
      setErrors({ receivedAt: 'Choose date notice was received' });
      return;
    }
    if (receivedAt > formatDateOnly(new Date().toISOString())) {
      setErrors({ receivedAt: 'Received date cannot be in the future' });
      return;
    }
    if (new Date(intendedDepartureDate) <= new Date(receivedAt)) {
      setErrors({ intendedDepartureDate: 'Departure must be after received date' });
      return;
    }
    const today = formatDateOnly(new Date().toISOString());
    if (receivedAt !== today && !offlineReason.trim()) {
      setErrors({ offlineReason: 'Retrospective entry requires an audit reason' });
      return;
    }
    try {
      await submit.run(async () => {
        const body: { intendedDepartureDate: string; receivedAt: string; offlineReason?: string } =
          {
            intendedDepartureDate,
            receivedAt,
          };
        if (offlineReason.trim()) body.offlineReason = offlineReason.trim();
        await noticePeriodApi.ownerRecordOffline(
          formData.bookingId?.trim() || selected?.bookingId || '',
          body,
        );
        setNoticeMsg('Offline notice recorded.');
        setAction(null);
        setSelected(null);
        setFormData({ reason: '', intendedDepartureDate: '', receivedAt: '', offlineReason: '' });
        load.reload();
      });
    } catch (err: unknown) {
      setErrors({ submit: err instanceof Error ? err.message : 'Failed to record offline notice' });
    }
  }

  return (
    <section aria-labelledby="vn-title">
      <PageHead
        id="vn-title"
        title="Vacating Notices"
        action={
          <button
            className="primary-button"
            onClick={() => {
              setAction('offline');
              setSelected(null);
              setFormData({
                reason: '',
                intendedDepartureDate: '',
                receivedAt: formatDateOnly(new Date().toISOString()),
                offlineReason: '',
              });
            }}
          >
            Record Offline Notice
          </button>
        }
      />

      <form className="fin-toolbar" onSubmit={handleSearch}>
        <Field label="Search">
          <input
            placeholder="Resident name or booking ID"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </Field>
        <Field label="Status">
          <select
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setPage(1);
              setSelected(null);
            }}
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Upcoming only">
          <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <input
              type="checkbox"
              checked={upcoming}
              onChange={(e) => {
                setUpcoming(e.target.checked);
                setPage(1);
              }}
            />
            <span>Show only upcoming departures</span>
          </label>
        </Field>
        <button type="submit" className="outline-button">
          Search
        </button>
      </form>

      {load.loading && !load.data ? <LoadingState label="Loading vacating notices…" /> : null}
      {load.error ? <ErrorState message={load.error} onRetry={load.reload} /> : null}

      {load.data && load.data.items.length === 0 && !load.loading && (
        <EmptyState
          title="No vacating notices"
          hint={
            appliedSearch || status || upcoming
              ? 'Try different filters.'
              : 'No notices have been submitted or recorded yet.'
          }
        />
      )}

      {load.data && load.data.items.length > 0 && (
        <>
          <p className="fin-note">
            {load.data.total} notice{load.data.total === 1 ? '' : 's'} · Page {load.data.page} of{' '}
            {load.data.totalPages}
          </p>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Resident</th>
                  <th>Booking</th>
                  <th>Submitted / Received</th>
                  <th>Intended departure</th>
                  <th>Notice completes</th>
                  <th>Days left</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {load.data.items.map((n) => (
                  <tr key={n.id}>
                    <td>
                      <a href={opsLinks.residentProfile(n.residentId)}>{n.residentName}</a>
                    </td>
                    <td>
                      <a href={opsLinks.booking(n.bookingId)}>{n.bookingId.slice(0, 8)}</a>
                    </td>
                    <td>
                      {formatDateOnly(n.submittedAt)}
                      {n.receivedAt && n.receivedAt !== n.submittedAt && (
                        <small className="deposit-block">
                          Received: {formatDateOnly(n.receivedAt)}
                        </small>
                      )}
                    </td>
                    <td>{formatDateOnly(n.intendedDepartureDate)}</td>
                    <td>{formatDateOnly(n.noticeCompletionDate)}</td>
                    <td>
                      <strong>{n.remainingDays}</strong> day{n.remainingDays === 1 ? '' : 's'}
                    </td>
                    <td>
                      <StatusTag status={n.status} />
                    </td>
                    <td>
                      <button className="fin-link-button" onClick={() => setSelected(n)}>
                        View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={load.data.page} totalPages={load.data.totalPages} onPage={setPage} />
        </>
      )}

      {selected && (
        <VacatingNoticeDetail
          notice={selected}
          onClose={() => setSelected(null)}
          onAction={setAction}
          action={action}
          formData={formData}
          setFormData={setFormData}
          errors={errors}
          setErrors={setErrors}
          noticeMsg={noticeMsg}
          submit={submit}
          handleWaive={handleWaive}
          handleApproveModification={handleApproveModification}
          handleApproveWithdrawal={handleApproveWithdrawal}
        />
      )}

      {action === 'offline' && (
        <RecordOfflineNoticeForm
          onClose={() => {
            setAction(null);
            setFormData({
              reason: '',
              intendedDepartureDate: '',
              receivedAt: formatDateOnly(new Date().toISOString()),
              offlineReason: '',
            });
          }}
          formData={formData}
          setFormData={setFormData}
          errors={errors}
          setErrors={setErrors}
          submit={submit}
          onSubmit={handleRecordOffline}
        />
      )}
    </section>
  );
}

function VacatingNoticeDetail({
  notice,
  onClose,
  onAction,
  action,
  formData,
  setFormData,
  errors,
  noticeMsg,
  submit,
  handleWaive,
  handleApproveModification,
  handleApproveWithdrawal,
}: {
  notice: VacatingNotice;
  onClose: () => void;
  onAction: (a: 'waive' | 'approveModification' | 'approveWithdrawal' | 'offline' | null) => void;
  action: 'waive' | 'approveModification' | 'approveWithdrawal' | 'offline' | null;
  formData: FormData;
  setFormData: React.Dispatch<React.SetStateAction<FormData>>;
  errors: Record<string, string>;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  noticeMsg: string | null;
  submit: ReturnType<typeof useGuardedAction>;
  handleWaive: (e: React.FormEvent) => Promise<void>;
  handleApproveModification: (e: React.FormEvent) => Promise<void>;
  handleApproveWithdrawal: (e: React.FormEvent) => Promise<void>;
}) {
  const canWaive = notice.status === 'INSUFFICIENT_NOTICE';
  const canApproveModification = !!notice.modificationRequestedAt;
  const canApproveWithdrawal = !!notice.withdrawalRequestedAt && notice.status !== 'WITHDRAWN';

  return (
    <div className="ops-section">
      <div className="ops-actions">
        <button className="outline-button" onClick={onClose}>
          Close
        </button>
        <a href={opsLinks.booking(notice.bookingId)}>Open booking</a>
      </div>

      <dl className="ops-kv">
        <dt>Resident</dt>
        <dd>
          <a href={opsLinks.residentProfile(notice.residentId)}>{notice.residentName}</a>
        </dd>
        <dt>Booking</dt>
        <dd>
          <a href={opsLinks.booking(notice.bookingId)}>{notice.bookingId}</a>
        </dd>
        <dt>Notice submitted</dt>
        <dd>{formatDateOnly(notice.submittedAt)}</dd>
        {notice.receivedAt && notice.receivedAt !== notice.submittedAt && (
          <>
            <dt>Actually received</dt>
            <dd>{formatDateOnly(notice.receivedAt)}</dd>
          </>
        )}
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
        <dt>Status</dt>
        <dd>
          <StatusTag status={notice.status} />
        </dd>
        {notice.waiverReason && (
          <>
            <dt>Waiver reason</dt>
            <dd>{notice.waiverReason}</dd>
            <dt>Waived by</dt>
            <dd>
              {notice.waivedBy} · {notice.waivedAt ? formatDateOnly(notice.waivedAt) : '—'}
            </dd>
          </>
        )}
        {notice.modificationRequestedAt && (
          <>
            <dt>Modification requested</dt>
            <dd>{formatDateOnly(notice.modificationRequestedAt)}</dd>
            <dt>Requested departure</dt>
            <dd>
              {notice.modifiedDepartureDate ? formatDateOnly(notice.modifiedDepartureDate) : '—'}
            </dd>
            <dt>Modification reason</dt>
            <dd>{notice.modificationReason}</dd>
          </>
        )}
        {notice.withdrawalRequestedAt && (
          <>
            <dt>Withdrawal requested</dt>
            <dd>{formatDateOnly(notice.withdrawalRequestedAt)}</dd>
            <dt>Withdrawal reason</dt>
            <dd>{notice.withdrawalReason}</dd>
          </>
        )}
        {notice.offlineReason && (
          <>
            <dt>Offline entry reason</dt>
            <dd>{notice.offlineReason}</dd>
          </>
        )}
      </dl>

      {noticeMsg && (
        <p className="fin-success" role="status">
          {noticeMsg}
        </p>
      )}

      {action === 'waive' && canWaive && (
        <form className="ops-form" onSubmit={handleWaive} noValidate>
          <h3>Waive Insufficient Notice</h3>
          <p className="fin-warning">
            Only owners may waive insufficient notice. A mandatory reason is required for audit.
          </p>
          <Field label="Waiver reason (required)" error={errors.reason}>
            <textarea
              rows={3}
              maxLength={500}
              value={formData.reason}
              onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
              required
            />
          </Field>
          <FormError message={errors.submit || submit.error || null} />
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Waiving…' : 'Waive notice'}
            </button>
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                onAction(null);
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {action === 'approveModification' && canApproveModification && (
        <form className="ops-form" onSubmit={handleApproveModification} noValidate>
          <h3>Approve Date Modification</h3>
          <p className="fin-note">
            Original departure: {formatDateOnly(notice.intendedDepartureDate)}
          </p>
          <p className="fin-note">
            Requested departure:{' '}
            {notice.modifiedDepartureDate ? formatDateOnly(notice.modifiedDepartureDate) : '—'}
          </p>
          <p className="fin-note">Requested at: {formatDateOnly(notice.modificationRequestedAt)}</p>
          <p className="fin-note">Reason: {notice.modificationReason}</p>
          <Field label="Approval reason (optional)">
            <textarea
              rows={3}
              maxLength={500}
              value={formData.reason}
              onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
            />
          </Field>
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Approving…' : 'Approve modification'}
            </button>
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                onAction(null);
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {action === 'approveWithdrawal' && canApproveWithdrawal && (
        <form className="ops-form" onSubmit={handleApproveWithdrawal} noValidate>
          <h3>Approve Withdrawal</h3>
          <p className="fin-note">Requested at: {formatDateOnly(notice.withdrawalRequestedAt!)}</p>
          <p className="fin-note">Reason: {notice.withdrawalReason}</p>
          <Field label="Approval reason (optional)">
            <textarea
              rows={3}
              maxLength={500}
              value={formData.reason}
              onChange={(e) => setFormData({ ...formData, reason: e.target.value })}
            />
          </Field>
          <div className="ops-actions">
            <button type="submit" className="primary-button" disabled={submit.busy}>
              {submit.busy ? 'Approving…' : 'Approve withdrawal'}
            </button>
            <button
              type="button"
              className="outline-button"
              onClick={() => {
                onAction(null);
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {!action && (
        <div className="ops-actions">
          {canWaive && (
            <button
              className="outline-button"
              onClick={() => {
                onAction('waive');
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Waive insufficient notice
            </button>
          )}
          {canApproveModification && (
            <button
              className="primary-button"
              onClick={() => {
                onAction('approveModification');
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Approve date modification
            </button>
          )}
          {canApproveWithdrawal && (
            <button
              className="outline-button"
              onClick={() => {
                onAction('approveWithdrawal');
                setFormData({
                  reason: '',
                  intendedDepartureDate: '',
                  receivedAt: '',
                  offlineReason: '',
                });
              }}
            >
              Approve withdrawal
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="form-error" role="alert">
      {message}
    </p>
  );
}

function RecordOfflineNoticeForm({
  onClose,
  formData,
  setFormData,
  errors,
  submit,
  onSubmit,
}: {
  onClose: () => void;
  formData: FormData;
  setFormData: React.Dispatch<React.SetStateAction<FormData>>;
  errors: Record<string, string>;
  setErrors: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  submit: ReturnType<typeof useGuardedAction>;
  onSubmit: (e: React.FormEvent) => Promise<void>;
}) {
  return (
    <div className="fin-modal-backdrop">
      <form className="fin-modal" onSubmit={onSubmit} noValidate>
        <h2>Record Offline Notice</h2>
        <p className="fin-warning">
          Use this when a resident gave notice verbally or on paper. The received date must not be
          in the future.
        </p>
        <Field label="Booking ID" error={errors.bookingId}>
          <input
            required
            value={formData.bookingId || ''}
            onChange={(e) => setFormData({ ...formData, bookingId: e.target.value })}
          />
        </Field>
        <Field label="Intended departure date" error={errors.intendedDepartureDate}>
          <input
            type="date"
            min={new Date().toISOString().slice(0, 10)}
            value={formData.intendedDepartureDate}
            onChange={(e) => setFormData({ ...formData, intendedDepartureDate: e.target.value })}
            required
          />
        </Field>
        <Field label="Date notice was actually received" error={errors.receivedAt}>
          <input
            type="date"
            max={new Date().toISOString().slice(0, 10)}
            value={formData.receivedAt}
            onChange={(e) => setFormData({ ...formData, receivedAt: e.target.value })}
            required
          />
        </Field>
        <Field
          label="Offline entry reason (required if received date ≠ today)"
          error={errors.offlineReason}
        >
          <textarea
            rows={3}
            maxLength={500}
            value={formData.offlineReason}
            onChange={(e) => setFormData({ ...formData, offlineReason: e.target.value })}
            placeholder="Required for retrospective entries (e.g. 'Resident gave notice on paper on 2026-01-15, entered today')"
          />
        </Field>
        <FormError message={errors.submit || submit.error || null} />
        <div className="fin-modal-actions">
          <button type="button" className="outline-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={submit.busy}>
            {submit.busy ? 'Recording…' : 'Record notice'}
          </button>
        </div>
      </form>
    </div>
  );
}
