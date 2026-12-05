import { dateOnly, dateTime } from './opsFormat';
import {
  lastRevokedAccount,
  openAccount,
  planPortalAccess,
  statusLabel,
  type PortalAccessAction,
  type PortalAccount,
} from './portalAccessRules';

export type PortalDialogKind = 'provision' | 'phone' | PortalAccessAction;

export const ACTION_LABEL: Record<PortalDialogKind, string> = {
  provision: 'Give portal access',
  phone: 'Change number',
  suspend: 'Suspend access',
  reactivate: 'Reactivate access',
  revoke: 'Revoke access',
};

/** What the owner sees: the state of the resident's portal access and the actions available to their role. */
export function PortalAccessView({
  accounts,
  residentStatus,
  role,
  notice,
  onAction,
}: {
  accounts: readonly PortalAccount[];
  residentStatus: string;
  role: string | null;
  notice?: string;
  onAction: (kind: PortalDialogKind) => void;
}) {
  const open = openAccount(accounts);
  const revoked = open ? null : lastRevokedAccount(accounts);
  const plan = planPortalAccess({ account: open, residentStatus, role });
  return (
    <>
      {notice ? (
        <p className="fin-note" role="status">
          {notice}
        </p>
      ) : null}
      {open ? (
        <dl className="ops-kv">
          <dt>Status</dt>
          <dd>
            <span className="fin-tag">{statusLabel(open.status)}</span>
          </dd>
          <dt>Sign-in number</dt>
          <dd>{open.phone}</dd>
          <dt>Access given</dt>
          <dd>{dateOnly(open.createdAt)}</dd>
          {open.status === 'SUSPENDED' && open.suspendedAt ? (
            <>
              <dt>Suspended on</dt>
              <dd>{dateOnly(open.suspendedAt)}</dd>
            </>
          ) : null}
          <dt>Last signed in</dt>
          <dd>{open.lastLoginAt ? dateTime(open.lastLoginAt) : 'Not yet'}</dd>
        </dl>
      ) : (
        <>
          <p>No portal access. This resident cannot sign in to the resident portal.</p>
          {revoked?.revokedAt ? (
            <p className="fin-note">Earlier access was revoked on {dateOnly(revoked.revokedAt)}.</p>
          ) : null}
        </>
      )}
      {plan.actions.length > 0 ? (
        <div className="fin-modal-actions">
          {plan.actions.map((kind) => (
            <button
              key={kind}
              type="button"
              className={kind === 'provision' ? 'primary-button' : 'outline-button'}
              onClick={() => onAction(kind)}
            >
              {ACTION_LABEL[kind]}
            </button>
          ))}
        </div>
      ) : null}
      {(open ?? revoked)?.onboardingIssue ? (
        <section className="fin-note" aria-label="Resident detail correction request">
          <strong>Resident reported incorrect details</strong>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {(open ?? revoked)!.onboardingIssue!.message}
          </p>
          <p>Review the resident’s profile and contact them before changing their records.</p>
        </section>
      ) : null}
      {plan.blockedReason ? <p className="fin-note">{plan.blockedReason}</p> : null}
    </>
  );
}
