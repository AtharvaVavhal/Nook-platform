import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useModalFocus } from '../useModalFocus';
import { ErrorState, LoadingState, useAsync } from '../finance/shared';
import { ACTION_LABEL, PortalAccessView, type PortalDialogKind } from './PortalAccessView';
import {
  PORTAL_REASON_MAX,
  openAccount,
  phoneProblem,
  portalAccessApi,
  portalAccessMessage,
  type PortalAccount,
} from './portalAccessRules';
import './ops.css';

const INTRO: Record<PortalDialogKind, (name: string, phoneOnFile: string | null) => string> = {
  provision: (name, phone) =>
    phone
      ? `${name} will sign in to the resident portal with a one-time code sent to their mobile number. Leave the number blank to use the one on file (${phone}).`
      : `${name} will sign in to the resident portal with a one-time code sent to their mobile number. No number is on file, so enter one.`,
  phone: (name) =>
    `${name} is signed out now and must sign in with a code sent to the new number. Codes sent to the old number stop working.`,
  suspend: (name) =>
    `${name} is signed out immediately and cannot sign in until you reactivate access.`,
  reactivate: (name) => `${name} will be able to sign in again with a new one-time code.`,
  revoke: (name) =>
    `This is permanent. ${name} is signed out immediately, and to give access again you must create new access.`,
};

const DONE: Record<PortalDialogKind, string> = {
  provision: 'Portal access given. The resident can now sign in with a one-time code.',
  phone: 'Sign-in number changed. The resident has been signed out.',
  suspend: 'Portal access suspended. The resident has been signed out.',
  reactivate: 'Portal access reactivated.',
  revoke: 'Portal access revoked. The resident has been signed out.',
};

function PortalAccessDialog({
  kind,
  residentId,
  residentName,
  residentPhone,
  account,
  onClose,
  onDone,
}: {
  kind: PortalDialogKind;
  residentId: string;
  residentName: string;
  residentPhone: string | null;
  account: PortalAccount | null;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const dialogRef = useModalFocus<HTMLFormElement>();
  const inFlight = useRef(false);
  const firstField = useRef<HTMLInputElement>(null);
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const needsPhone = kind === 'provision' || kind === 'phone';
  const needsReason = kind === 'suspend' || kind === 'revoke';
  const phoneRequired = kind === 'phone' || (kind === 'provision' && !residentPhone);

  useEffect(() => {
    firstField.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !submitting && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, submitting]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    if (needsPhone) {
      const problem = phoneProblem(phone, { required: phoneRequired });
      if (problem) return setError(problem);
    }
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    try {
      if (kind === 'provision')
        await portalAccessApi.provision(residentId, phone.trim() || undefined);
      else if (kind === 'phone' && account)
        await portalAccessApi.changePhone(account.id, phone.trim());
      else if (account && (kind === 'suspend' || kind === 'revoke' || kind === 'reactivate'))
        await portalAccessApi.changeStatus(account.id, kind, reason.trim() || undefined);
      onDone(DONE[kind]);
    } catch (failure) {
      setError(portalAccessMessage(failure));
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fin-modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && !submitting && onClose()}
    >
      <form
        ref={dialogRef}
        className="fin-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="portal-access-title"
        onSubmit={submit}
        noValidate
      >
        <h2 id="portal-access-title">{ACTION_LABEL[kind]}</h2>
        <p className="fin-note">{INTRO[kind](residentName, residentPhone)}</p>
        {needsPhone ? (
          <label className="fin-field">
            <span>{kind === 'phone' ? 'New mobile number' : 'Mobile number (optional)'}</span>
            <input
              ref={firstField}
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              maxLength={24}
              placeholder="98765 43210"
              onChange={(e) => setPhone(e.target.value)}
              required={phoneRequired}
            />
          </label>
        ) : null}
        {needsReason ? (
          <label className="fin-field">
            <span>Reason (optional, kept in the audit log)</span>
            <input
              ref={firstField}
              value={reason}
              maxLength={PORTAL_REASON_MAX}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
        ) : null}
        {error ? (
          <p className="fin-form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="fin-modal-actions">
          <button type="button" className="outline-button" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" className="primary-button" disabled={submitting}>
            {submitting ? 'Saving…' : ACTION_LABEL[kind]}
          </button>
        </div>
      </form>
    </div>
  );
}

/** The resident's portal access, on the resident profile. Reads and changes it through the existing resident-accounts API. */
export function PortalAccessCard({
  residentId,
  residentName,
  residentStatus,
  residentPhone,
}: {
  residentId: string;
  residentName: string;
  residentStatus: string;
  residentPhone: string | null;
}) {
  const { state } = useAuth();
  const role = state.status === 'authenticated' ? state.user.role : null;
  const query = useAsync(
    useCallback(() => portalAccessApi.forResident(residentId), [residentId]),
    [residentId],
  );
  const [dialog, setDialog] = useState<PortalDialogKind | null>(null);
  const [notice, setNotice] = useState('');
  const accounts = query.data ?? [];

  return (
    <section className="profile-card" aria-labelledby="portal-access-heading">
      <h3 id="portal-access-heading" className="profile-section-title">
        Resident portal access
      </h3>
      {query.loading && query.data === null ? (
        <LoadingState label="Loading portal access…" />
      ) : null}
      {query.error ? <ErrorState message={query.error} onRetry={query.reload} /> : null}
      {query.data ? (
        <PortalAccessView
          accounts={accounts}
          residentStatus={residentStatus}
          role={role}
          notice={notice}
          onAction={setDialog}
        />
      ) : null}
      {dialog ? (
        <PortalAccessDialog
          kind={dialog}
          residentId={residentId}
          residentName={residentName}
          residentPhone={residentPhone}
          account={openAccount(accounts)}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            setDialog(null);
            setNotice(message);
            query.reload();
          }}
        />
      ) : null}
    </section>
  );
}
