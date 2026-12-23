import { SetMetadata } from '@nestjs/common';

/**
 * Route permission model (default deny).
 *
 * Every HTTP route must declare exactly one access kind; a route that declares none is refused by the
 * global AccessGuard. The role-to-permission table below is the single place that decides which role may
 * use which permission. It is a fixed, in-code table (no per-member grants).
 *
 * Step 0 of the STAFF milestone: OWNER and PROPERTY_MANAGER hold every permission, which reproduces the
 * behavior the application had before this layer existed (their finer rules — for example OWNER-only
 * financial approvals — are still enforced where they always were, in the services). Any other role value is
 * denied every permission.
 */
export const PERMISSIONS = [
  // inventory
  'inventory.read',
  'inventory.write',
  // sales
  'enquiry.read',
  'enquiry.write',
  'enquiry.convert',
  'enquiry.delete',
  // residents
  'resident.read',
  'resident.write',
  'resident.delete',
  'resident.history.read',
  'stay.summary.read',
  // bookings
  'booking.read',
  'booking.write',
  'booking.extend',
  'booking.cancel',
  // admissions and stays
  'admission.read',
  'admission.write',
  'admission.delete',
  'checkin.read',
  'checkin.write',
  // finance
  'finance.read',
  'finance.invoice.write',
  'finance.payment.record',
  'finance.adjust',
  // lifecycle corrections
  'correction.read',
  'correction.submit',
  'correction.review',
  'correction.finance',
  // transfers
  'transfer.read',
  'transfer.execute',
  'transfer.finance',
  // resident portal accounts (owner-side administration; creating, suspending and revoking is OWNER-only in the service)
  'resident.account.read',
  'resident.account.manage',
  // self-registration applications and the hostel's registration switch
  'registration.read',
  'registration.review',
  // resident agreements: reading and the tracker; wording approval is OWNER-only in the service
  'agreement.read',
  'agreement.write',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

/**
 * The module each permission belongs to, where the module can be switched off for a hostel. Permissions of core modules are not
 * listed: they cannot be switched off. AccessGuard checks the hostel's entitlement here, once, for every route.
 */
export const PERMISSION_MODULE: Readonly<Partial<Record<Permission, string>>> = {
  'agreement.read': 'DIGITAL_AGREEMENTS',
  'agreement.write': 'DIGITAL_AGREEMENTS',
};

/** Roles that exist in the database today. A role not in this table has no permissions at all. */
const ROLE_PERMISSIONS: ReadonlyMap<string, ReadonlySet<Permission>> = new Map([
  ['OWNER', new Set<Permission>(PERMISSIONS)],
  ['PROPERTY_MANAGER', new Set<Permission>(PERMISSIONS)],
]);

/** Default deny: unknown, missing or inherited-looking role names (`constructor`, `__proto__`) get nothing. */
export function roleHasPermission(role: string | undefined, permission: Permission): boolean {
  if (typeof role !== 'string') return false;
  return ROLE_PERMISSIONS.get(role)?.has(permission) === true;
}

export function permissionsForRole(role: string | undefined): readonly Permission[] {
  if (typeof role !== 'string') return [];
  return [...(ROLE_PERMISSIONS.get(role) ?? [])];
}

export const ROUTE_ACCESS_KEY = 'nook:route-access';

/**
 * Resident principal (phone-OTP sign-in). It is a different kind of caller from OWNER and PROPERTY_MANAGER: it has its own
 * cookie, its own session table and its own permission table, and it holds NO staff permission. The table below is the
 * only place that decides what a resident may do, and it starts with the single capability the sign-in flow itself needs.
 */
export const RESIDENT_PERMISSIONS = [
  'resident.self.read',
  'resident.onboarding.write',
  'resident.agreement.accept',
  // Writing a vacating notice is its own capability, so a read-only resident grant can never submit, change or withdraw one.
  'resident.notice.write',
] as const;
export type ResidentPermission = (typeof RESIDENT_PERMISSIONS)[number];
/** Resident routes need the Resident portal module (enforced where portal eligibility is decided); this adds the one extra module. */
export const RESIDENT_PERMISSION_MODULE: Readonly<Partial<Record<ResidentPermission, string>>> = {
  'resident.agreement.accept': 'DIGITAL_AGREEMENTS',
};
const RESIDENT_GRANTS: ReadonlySet<string> = new Set<string>(RESIDENT_PERMISSIONS);

/** Default deny: a resident holds a permission only if it is a resident permission listed above. Staff permissions never match. */
export function residentHasPermission(permission: string): boolean {
  return typeof permission === 'string' && RESIDENT_GRANTS.has(permission);
}

export type RouteAccess =
  | { readonly kind: 'public' }
  | { readonly kind: 'self' }
  | { readonly kind: 'permission'; readonly permission: Permission }
  /** A valid resident session (cookie), and, when given, the resident permission. */
  | { readonly kind: 'resident'; readonly permission?: ResidentPermission }
  | {
      readonly kind: 'platform';
      readonly stage: PlatformStage;
      readonly duringPasswordChange: boolean;
    };

/** No session required (health, login, CSRF token). Use sparingly; every use is visible in the route inventory test. */
export const Public = () => SetMetadata(ROUTE_ACCESS_KEY, { kind: 'public' } satisfies RouteAccess);

/** A valid session is enough, for any role: the caller acts only on their own account (me, logout, password). */
export const SelfService = () =>
  SetMetadata(ROUTE_ACCESS_KEY, { kind: 'self' } satisfies RouteAccess);

/** The caller's role must hold this permission. */
export const RequirePermission = (permission: Permission) =>
  SetMetadata(ROUTE_ACCESS_KEY, { kind: 'permission', permission } satisfies RouteAccess);

/** A valid resident session is enough (for example logout). Staff sessions are not accepted here. */
export const ResidentSessionOnly = () =>
  SetMetadata(ROUTE_ACCESS_KEY, { kind: 'resident' } satisfies RouteAccess);

/** The caller must be a resident whose permission table holds this permission. */
export const RequireResidentPermission = (permission: ResidentPermission) =>
  SetMetadata(ROUTE_ACCESS_KEY, { kind: 'resident', permission } satisfies RouteAccess);

/**
 * Superadmin routes. None is "public": AccessGuard applies the off switch, the exact Origin and CSRF checks to all of them.
 *  anonymous  no session (CSRF token, password step)
 *  any        a platform session in either state (sign out)
 *  pending    password accepted, second factor not yet
 *  active     fully signed in
 *  sensitive  fully signed in AND a second factor confirmed in the last few minutes
 */
export type PlatformStage = 'anonymous' | 'any' | 'pending' | 'active' | 'sensitive';

export const Platform = (stage: PlatformStage, duringPasswordChange = false) =>
  SetMetadata(ROUTE_ACCESS_KEY, {
    kind: 'platform',
    stage,
    duringPasswordChange,
  } satisfies RouteAccess);

export const PLATFORM_MANAGEMENT_KEY = 'nook:platform-management';

/**
 * Marks a platform route (or a whole platform controller) as customer management: it creates or changes organizations, owners
 * or staff accounts, or reads staff accounts. AccessGuard answers 404 for it unless PLATFORM_MANAGEMENT_ENABLED=true, before
 * any session is looked at.
 */
export const PlatformManagement = () => SetMetadata(PLATFORM_MANAGEMENT_KEY, true);
