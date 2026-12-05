import { request, qs, unwrap, type ApiResponse, OpsApiError } from './opsApi';

/**
 * Resident portal access, as the owner sees it. The API (resident-accounts) is the authority on every rule here: reading is
 * open to an owner or a property manager, and creating, suspending, reactivating, revoking and renumbering are OWNER-only.
 * Nothing below decides access on its own; it only explains the state and shapes the requests.
 */

export type PortalAccountStatus = 'ACTIVE' | 'SUSPENDED' | 'REVOKED';

export interface PortalAccount {
  id: string;
  residentId: string;
  residentName?: string;
  /** Masked by the API (+91******1234). */
  phone: string;
  status: PortalAccountStatus;
  createdAt: string;
  suspendedAt: string | null;
  revokedAt: string | null;
  lastLoginAt: string | null;
  onboardingIssue?: { message: string; reportedAt: string | null };
}

export type PortalAccessAction = 'suspend' | 'reactivate' | 'revoke';

export const PORTAL_REASON_MAX = 200;

export const portalAccessApi = {
  /** Every account this resident has had (newest first, at most one of them open). */
  forResident: async (residentId: string): Promise<PortalAccount[]> =>
    unwrap(
      await request<ApiResponse<{ items: PortalAccount[] }>>(
        'GET',
        `/resident-accounts${qs({ residentId })}`,
      ),
    ).items,
  /** `phone` is optional: the API falls back to the number on the resident's record. */
  provision: async (residentId: string, phone?: string): Promise<PortalAccount> =>
    unwrap(
      await request<ApiResponse<PortalAccount>>('POST', '/resident-accounts', {
        residentId,
        ...(phone ? { phone } : {}),
      }),
    ),
  changeStatus: async (
    id: string,
    action: PortalAccessAction,
    reason?: string,
  ): Promise<PortalAccount> =>
    unwrap(
      await request<ApiResponse<PortalAccount>>(
        'POST',
        `/resident-accounts/${encodeURIComponent(id)}/${action}`,
        reason ? { reason } : {},
      ),
    ),
  changePhone: async (id: string, phone: string): Promise<PortalAccount> =>
    unwrap(
      await request<ApiResponse<PortalAccount>>(
        'POST',
        `/resident-accounts/${encodeURIComponent(id)}/phone`,
        { phone },
      ),
    ),
};

/** Only the owner may change portal access; a property manager can read it. Mirrors `requireOwner` in the API. */
export function canManagePortalAccess(role: string | null | undefined): boolean {
  return role === 'OWNER';
}

/** The open (not revoked) account, if any. The API allows at most one per resident. */
export function openAccount(accounts: readonly PortalAccount[]): PortalAccount | null {
  return accounts.find((a) => a.status !== 'REVOKED') ?? null;
}

/** The most recent revoked account, shown only when there is no open one. */
export function lastRevokedAccount(accounts: readonly PortalAccount[]): PortalAccount | null {
  return accounts.find((a) => a.status === 'REVOKED') ?? null;
}

export function statusLabel(status: PortalAccountStatus): string {
  return status === 'ACTIVE' ? 'Active' : status === 'SUSPENDED' ? 'Suspended' : 'Revoked';
}

/**
 * The same rule the API applies (resident-auth/phone.ts): an Indian mobile number, with an optional +91, 0091, 91 or 0 prefix and
 * ordinary separators. Returns the 10-digit number, or null. It is used only to catch typing mistakes early; the API still decides.
 */
export function normalizeIndianMobile(input: string): string | null {
  if (input.length > 24) return null;
  let digits = input.trim().replace(/[\s\-().]/g, '');
  if (digits.startsWith('+91')) digits = digits.slice(3);
  else if (digits.startsWith('0091')) digits = digits.slice(4);
  else if (/^91\d{10}$/.test(digits)) digits = digits.slice(2);
  else if (/^0\d{10}$/.test(digits)) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

/** A problem with the number the owner typed, or null. An empty value is allowed only where the resident's own number is used. */
export function phoneProblem(input: string, { required }: { required: boolean }): string | null {
  if (input.trim() === '') return required ? 'Enter the resident’s 10-digit mobile number.' : null;
  return normalizeIndianMobile(input)
    ? null
    : 'Enter a valid 10-digit Indian mobile number (it must start with 6, 7, 8 or 9).';
}

/**
 * Plain-language text for every business code the account endpoints return. The API answers these with a code and no message, so
 * without this the owner would only see "Request failed (409)". Nothing here confirms whether a number belongs to anyone else.
 */
export const PORTAL_ACCESS_MESSAGES: Readonly<Record<string, string>> = {
  INSUFFICIENT_ROLE: 'Only the owner can change a resident’s portal access.',
  RESIDENT_NOT_ACTIVE: 'Only an active resident can be given portal access.',
  PHONE_REQUIRED_OR_INVALID: 'Enter a valid 10-digit Indian mobile number.',
  RESIDENT_ALREADY_HAS_ACCESS:
    'This resident already has portal access. Refresh the page to see it.',
  PHONE_NOT_AVAILABLE:
    'That number cannot be used for portal access. Check it, or use a different number.',
  INVALID_ACCOUNT_STATE:
    'The access status has changed since this page loaded. Refresh the page and try again.',
  PHONE_UNCHANGED: 'That is already the number on this account.',
};

export function portalAccessMessage(error: unknown): string {
  if (error instanceof OpsApiError) {
    const known = error.code ? PORTAL_ACCESS_MESSAGES[error.code] : undefined;
    return known ?? error.message;
  }
  return error instanceof Error ? error.message : 'Something went wrong. Please try again.';
}

/** What the owner can do next, given the state. `reason` explains a disabled primary action. */
export interface PortalAccessPlan {
  state: 'none' | 'active' | 'suspended';
  canManage: boolean;
  actions: Array<'provision' | 'suspend' | 'reactivate' | 'revoke' | 'phone'>;
  blockedReason: string | null;
}

export function planPortalAccess(args: {
  account: PortalAccount | null;
  residentStatus: string;
  role: string | null | undefined;
}): PortalAccessPlan {
  const canManage = canManagePortalAccess(args.role);
  const residentActive = args.residentStatus === 'ACTIVE';
  if (!args.account) {
    return {
      state: 'none',
      canManage,
      actions: canManage && residentActive ? ['provision'] : [],
      blockedReason: !residentActive
        ? 'Only an active resident can be given portal access.'
        : !canManage
          ? 'Only the owner can give portal access.'
          : null,
    };
  }
  if (args.account.status === 'SUSPENDED') {
    return {
      state: 'suspended',
      canManage,
      // The API refuses to reactivate while the resident is not active.
      actions: canManage
        ? [...(residentActive ? (['reactivate'] as const) : []), 'phone', 'revoke']
        : [],
      blockedReason: !canManage
        ? 'Only the owner can change portal access.'
        : !residentActive
          ? 'Access cannot be reactivated while the resident is not active.'
          : null,
    };
  }
  return {
    state: 'active',
    canManage,
    actions: canManage ? ['suspend', 'phone', 'revoke'] : [],
    blockedReason: canManage ? null : 'Only the owner can change portal access.',
  };
}
