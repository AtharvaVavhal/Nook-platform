import { useState, type FormEvent } from 'react';
import '../finance/finance.css';
import './deposit.css';
import { useAuth } from '../auth/AuthContext';
import { formatDate, formatDateTime, formatMoney, monthLabel } from '../finance/financeFormat';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import {
  agreementsApi,
  type AgreementTerms,
  type BookingAgreements,
  type Preview,
  type Template,
  type TrackerRow,
} from './agreementsApi';
import {
  STATE_LABEL,
  VERSION_STATUS_LABEL,
  clausesFromText,
  retentionFromText,
  validateWording,
  type WordingForm,
} from './agreementRules';
import { Field, FormError, Tag, useGuardedAction } from './ui';

/** What the filled-in details of an agreement say. Used for previews and for issued copies. */
function TermsList({ terms }: { terms: AgreementTerms }) {
  return (
    <dl className="ops-kv">
      <dt>Resident</dt>
      <dd>{terms.residentName}</dd>
      <dt>Room and bed</dt>
      <dd>
        {terms.propertyName}, room {terms.roomLabel}, bed {terms.bedLabel}
      </dd>
      <dt>Stay</dt>
      <dd>
        From {formatDate(terms.startDate)}
        {terms.endDate ? ` to ${formatDate(terms.endDate)}` : ', no end date'}
      </dd>
      <dt>Monthly rent</dt>
      <dd>
        {formatMoney(terms.monthlyRent)} from {monthLabel(terms.rentFromMonth)}
        {terms.upcomingRent.map((c) => (
          <span key={c.effectiveMonth}>
            , then {formatMoney(c.amount)} from {monthLabel(c.effectiveMonth)}
          </span>
        ))}
      </dd>
      <dt>Security deposit</dt>
      <dd>{formatMoney(terms.securityDeposit)}</dd>
      <dt>Notice before leaving</dt>
      <dd>{terms.noticePeriodDays} days</dd>
    </dl>
  );
}

function Clauses({ clauses }: { clauses: string[] }) {
  return (
    <ol className="agr-clauses">
      {clauses.map((c, i) => (
        <li key={i}>{c}</li>
      ))}
    </ol>
  );
}

// ------------------------------------------------------------------------------------------------ one stay

function BookingPanel({
  row,
  onChanged,
}: {
  row: TrackerRow;
  onChanged: (message: string) => void;
}) {
  const { data, error, reload } = useAsync(
    () => agreementsApi.forBooking(row.bookingId),
    [row.bookingId],
  );
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirm, setConfirm] = useState<'issue' | 'withdraw' | null>(null);
  const [reason, setReason] = useState('');
  const action = useGuardedAction();
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading agreement…" />;
  const current = data.agreements.find((a) => a.id === data.currentId) ?? null;

  const done = (message: string) => {
    setConfirm(null);
    setReason('');
    setPreview(null);
    onChanged(message);
  };

  return (
    <div className="agr-panel" role="region" aria-label={`Agreement for ${row.residentName}`}>
      <h3>{row.residentName}</h3>
      {data.needsReview.length ? (
        <div className="fin-state fin-state-error" role="status">
          <strong>This agreement may need review or a new version.</strong>
          <ul>
            {data.needsReview.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
          <p>
            The accepted agreement is unchanged. Issue a new version if the resident should accept
            the updated terms.
          </p>
        </div>
      ) : null}
      {!current && data.blockers.length ? (
        <div className="fin-state" role="status">
          <strong>An agreement cannot be issued yet:</strong>
          <ul>
            {data.blockers.map((b) => (
              <li key={b.code}>{b.message}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {current ? (
        <>
          <p>
            <Tag>Version {current.agreementNo}</Tag>{' '}
            <Tag>{VERSION_STATUS_LABEL[current.status] ?? current.status}</Tag>{' '}
            <span className="fin-note">Issued {formatDateTime(current.issuedAt)}</span>
          </p>
          {current.acceptedAt ? (
            <p className="fin-note">
              Accepted {formatDateTime(current.acceptedAt)} by typing the name “
              {current.acceptedName}” while signed in as the resident.
            </p>
          ) : null}
          <TermsList terms={current.terms} />
        </>
      ) : null}
      <div className="fin-actions">
        <button
          type="button"
          className="outline-button"
          onClick={() =>
            void action.run(async () => setPreview(await agreementsApi.preview(row.bookingId)))
          }
          disabled={action.busy || !data.template}
        >
          Preview
        </button>
        {current ? (
          <button
            type="button"
            className="outline-button"
            onClick={() =>
              void action.run(() =>
                agreementsApi.download(current.id, `agreement-v${current.agreementNo}.pdf`),
              )
            }
            disabled={action.busy}
          >
            Download PDF
          </button>
        ) : null}
        {data.canIssue ? (
          <button
            type="button"
            className="primary-button"
            onClick={() => setConfirm('issue')}
            disabled={action.busy}
          >
            {current ? 'Issue a new version' : 'Issue agreement'}
          </button>
        ) : null}
        {current?.status === 'ISSUED' ? (
          <button
            type="button"
            className="outline-button"
            onClick={() => setConfirm('withdraw')}
            disabled={action.busy}
          >
            Withdraw
          </button>
        ) : null}
      </div>
      <FormError message={action.error} />
      {confirm === 'issue' ? (
        <div className="fin-state" role="group" aria-label="Confirm issue">
          <p>
            {current
              ? 'The current agreement stays on record as replaced. The resident will be asked to accept the new version.'
              : 'The rent, deposit and stay details are frozen into the agreement now. The resident can then read and accept it in the resident portal.'}
          </p>
          <div className="fin-actions">
            <button
              type="button"
              className="primary-button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await agreementsApi.issue(row.bookingId, current?.id);
                  done('Agreement issued.');
                })
              }
            >
              {action.busy ? 'Issuing…' : 'Confirm and issue'}
            </button>
            <button type="button" className="outline-button" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {confirm === 'withdraw' && current ? (
        <form
          className="fin-state"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void action.run(async () => {
              await agreementsApi.withdraw(current.id, reason.trim());
              done('Agreement withdrawn.');
            });
          }}
        >
          <Field label="Why is it being withdrawn?">
            <input
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={3}
            />
          </Field>
          <div className="fin-actions">
            <button type="submit" className="primary-button" disabled={action.busy}>
              Withdraw agreement
            </button>
            <button type="button" className="outline-button" onClick={() => setConfirm(null)}>
              Cancel
            </button>
          </div>
        </form>
      ) : null}
      {preview ? (
        <section aria-label="Preview" className="agr-preview">
          <h4>Preview, wording version {preview.template.versionNo} (not issued)</h4>
          {preview.terms ? (
            <TermsList terms={preview.terms} />
          ) : (
            <p className="fin-note">
              The details cannot be filled in yet:{' '}
              {preview.blockers.map((b) => b.message).join(' ')}
            </p>
          )}
          <h4>{preview.template.title}</h4>
          <Clauses clauses={preview.template.clauses} />
        </section>
      ) : null}
      <HistoryTable data={data} />
    </div>
  );
}

function HistoryTable({ data }: { data: BookingAgreements }) {
  if (data.agreements.length < 2) return null;
  return (
    <div className="fin-table-wrap">
      <table className="fin-table">
        <caption className="sr-only">Agreement versions, newest first</caption>
        <thead>
          <tr>
            <th>Version</th>
            <th>Status</th>
            <th className="num">Rent</th>
            <th>Issued</th>
            <th>Accepted</th>
          </tr>
        </thead>
        <tbody>
          {data.agreements.map((a) => (
            <tr key={a.id}>
              <td>{a.agreementNo}</td>
              <td>{VERSION_STATUS_LABEL[a.status] ?? a.status}</td>
              <td className="num">{formatMoney(a.terms.monthlyRent)}</td>
              <td>{formatDateTime(a.issuedAt)}</td>
              <td>{a.acceptedAt ? formatDateTime(a.acceptedAt) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ wording

function toForm(t: Template): WordingForm {
  return {
    title: t.title,
    clausesText: t.clauses.join('\n'),
    retention: t.retentionMonths === null ? '' : String(t.retentionMonths),
  };
}

function WordingEditor({ draft, onChanged }: { draft: Template; onChanged: () => void }) {
  const [form, setForm] = useState<WordingForm>(() => toForm(draft));
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState(false);
  const action = useGuardedAction();
  const check = validateWording(form);
  const save = () =>
    agreementsApi.saveDraft(draft.id, {
      title: form.title.trim(),
      clauses: clausesFromText(form.clausesText),
      retentionMonths: retentionFromText(form.retention),
    });
  return (
    <form
      className="agr-editor"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (!check.ok) return;
        void action.run(async () => {
          await save();
          setSaved(true);
        });
      }}
    >
      <h3>Draft wording, version {draft.versionNo}</h3>
      <Field label="Title" error={check.errors.title}>
        <input
          value={form.title}
          maxLength={120}
          onChange={(e) => {
            setSaved(false);
            setForm({ ...form, title: e.target.value });
          }}
        />
      </Field>
      <Field label="Clauses, one per line" error={check.errors.clausesText}>
        <textarea
          rows={10}
          value={form.clausesText}
          onChange={(e) => {
            setSaved(false);
            setForm({ ...form, clausesText: e.target.value });
          }}
        />
      </Field>
      <Field
        label="Keep issued agreements for (months), if your policy says so"
        error={check.errors.retention}
      >
        <input
          inputMode="numeric"
          value={form.retention}
          onChange={(e) => {
            setSaved(false);
            setForm({ ...form, retention: e.target.value });
          }}
        />
      </Field>
      <p className="fin-note">
        Resident, room, dates, rent, deposit and notice period are filled in automatically; do not
        type them into the clauses. Nothing is deleted automatically, whatever you enter here.
      </p>
      <FormError message={action.error} />
      {saved ? (
        <p className="fin-note" role="status">
          Draft saved.
        </p>
      ) : null}
      <div className="fin-actions">
        <button type="submit" className="outline-button" disabled={!check.ok || action.busy}>
          Save draft
        </button>
        <button
          type="button"
          className="primary-button"
          disabled={!check.ok || action.busy}
          onClick={() => setConfirming(true)}
        >
          Approve this wording
        </button>
      </div>
      {confirming ? (
        <div className="fin-state" role="group" aria-label="Confirm approval">
          <p>
            Once approved this wording can never be edited; a change needs a new version. Approving
            records that you accepted the text. It is not legal advice, so have your lawyer review
            it before you rely on it.
          </p>
          <div className="fin-actions">
            <button
              type="button"
              className="primary-button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await save();
                  await agreementsApi.approve(draft.id);
                  setConfirming(false);
                  onChanged();
                })
              }
            >
              Approve
            </button>
            <button type="button" className="outline-button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}

function WordingSection({ onChanged }: { onChanged: () => void }) {
  const { state } = useAuth();
  const owner = state.status === 'authenticated' && state.user.role === 'OWNER';
  const { data, error, reload } = useAsync(() => agreementsApi.templates(), []);
  const action = useGuardedAction();
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading wording…" />;
  const draft = data.templates.find((t) => t.status === 'DRAFT') ?? null;
  const approved = data.templates.find((t) => t.status === 'APPROVED') ?? null;
  const changed = () => {
    reload();
    onChanged();
  };
  return (
    <section className="ops-section" aria-labelledby="wording-title">
      <h2 id="wording-title">Agreement wording</h2>
      {approved ? (
        <>
          <p>
            <Tag>Approved version {approved.versionNo}</Tag>{' '}
            <span className="fin-note">
              Approved {approved.approvedAt ? formatDateTime(approved.approvedAt) : ''}
              {approved.approvedBy ? ` by ${approved.approvedBy}` : ''}
            </span>
          </p>
          <h3>{approved.title}</h3>
          <Clauses clauses={approved.clauses} />
        </>
      ) : (
        <p className="fin-note">
          No wording is approved yet, so no agreement can be issued.
          {owner
            ? ' Start a draft from your existing hostel rules, edit it, and approve it. The starting draft is only a starting point; it is not a legally approved agreement.'
            : ' Ask the owner to prepare and approve it.'}
        </p>
      )}
      {owner && !draft ? (
        <div className="fin-actions">
          {!approved ? (
            <button
              type="button"
              className="primary-button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await agreementsApi.createDraft('seed');
                  changed();
                })
              }
            >
              Start from the hostel rules
            </button>
          ) : (
            <button
              type="button"
              className="outline-button"
              disabled={action.busy}
              onClick={() =>
                void action.run(async () => {
                  await agreementsApi.createDraft('current');
                  changed();
                })
              }
            >
              Write a new version
            </button>
          )}
        </div>
      ) : null}
      <FormError message={action.error} />
      {owner && draft ? <WordingEditor key={draft.id} draft={draft} onChanged={changed} /> : null}
      {!owner && draft ? <p className="fin-note">The owner has a draft in preparation.</p> : null}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------ page

export function AgreementsPage() {
  const { data, error, reload } = useAsync(() => agreementsApi.tracker(), []);
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  if (error) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return <LoadingState label="Loading agreements…" />;
  const row = data.rows.find((r) => r.bookingId === selected) ?? null;
  const s = data.summary;
  return (
    <div>
      <p className="fin-note">
        A resident accepts an agreement by reading it in the resident portal and typing their full
        name while signed in. This is a digital acknowledgement. It is not an Aadhaar eSign or a
        digital signature certificate.
      </p>
      <div className="dep-cards">
        <div className="dep-card">
          <small>Accepted</small>
          <strong>{s.accepted}</strong>
        </div>
        <div className="dep-card">
          <small>Waiting for resident</small>
          <strong>{s.waiting}</strong>
        </div>
        <div className="dep-card">
          <small>Not issued</small>
          <strong>{s.notIssued}</strong>
        </div>
        <div className="dep-card">
          <small>May need review</small>
          <strong>{s.needsReview}</strong>
        </div>
      </div>
      <section className="ops-section agr-section" aria-labelledby="tracker-title">
        <h2 id="tracker-title">Residents</h2>
        {data.rows.length === 0 ? (
          <p className="fin-note">No current residents with a confirmed stay.</p>
        ) : (
          <div className="fin-table-wrap">
            <table className="fin-table">
              <caption className="sr-only">Agreement status for each current resident</caption>
              <thead>
                <tr>
                  <th>Resident</th>
                  <th className="res-col-contact">Room</th>
                  <th>Status</th>
                  <th>Notes</th>
                  <th>
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.bookingId}>
                    <td>{r.residentName}</td>
                    <td className="res-col-contact">
                      {r.roomLabel ?? '—'}
                      {r.bedLabel ? ` / ${r.bedLabel}` : ''}
                    </td>
                    <td>
                      <Tag>{STATE_LABEL[r.state]}</Tag>
                      {r.agreement ? ` v${r.agreement.agreementNo}` : ''}
                    </td>
                    <td>
                      {r.needsReview.length ? 'May need review. ' : ''}
                      {r.state === 'NOT_ISSUED' && r.blockers.length ? r.blockers[0]!.message : ''}
                      {r.state === 'WAITING' && !r.hasPortalAccount
                        ? 'The resident has no portal access yet.'
                        : ''}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="outline-button"
                        aria-pressed={selected === r.bookingId}
                        onClick={() => setSelected(selected === r.bookingId ? null : r.bookingId)}
                      >
                        {selected === r.bookingId ? 'Close' : 'Open'}
                        <span className="sr-only"> {r.residentName}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {note ? (
          <p className="fin-note" role="status">
            {note}
          </p>
        ) : null}
        {row ? (
          <BookingPanel
            key={row.bookingId}
            row={row}
            onChanged={(message) => {
              setNote(message);
              reload();
            }}
          />
        ) : null}
      </section>
      <WordingSection onChanged={reload} />
    </div>
  );
}
