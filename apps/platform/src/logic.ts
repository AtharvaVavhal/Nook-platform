import { ApiError } from './api';

/** Everything a signed-in administrator can open. Only sections that exist appear; nothing is a placeholder. */
export type Section =
  | 'overview'
  | 'organizations'
  | 'properties'
  | 'health'
  | 'backups'
  | 'audit'
  | 'settings'
  | 'hostels'
  | 'accounts'
  | 'modules'
  | 'features'
  | 'limits';

type Group = readonly [string, readonly (readonly [Section, string])[]];

const PLATFORM: Group = [
  'PLATFORM',
  [
    ['overview', 'Overview'],
    ['organizations', 'Organizations'],
    ['properties', 'Properties'],
  ],
];
/** Customer management (V2.5b). Offered only while the API has it switched on. */
const MANAGEMENT: Group = [
  'MANAGEMENT',
  [
    ['hostels', 'Hostels'],
    ['accounts', 'Accounts'],
  ],
];
/** Module access, feature flags and capacity limits (V2.5c). They change customers, so they follow the management switch. */
const CONTROLS: Group = [
  'CONTROLS',
  [
    ['modules', 'Module access'],
    ['features', 'Feature flags'],
    ['limits', 'Capacity limits'],
  ],
];
const OPERATIONS: Group = [
  'OPERATIONS',
  [
    ['health', 'System health'],
    ['backups', 'Backups'],
    ['audit', 'Audit logs'],
  ],
];
const ACCOUNT: Group = ['ACCOUNT', [['settings', 'Settings']]];

export const navGroups = (management: boolean): readonly Group[] =>
  management
    ? [PLATFORM, MANAGEMENT, CONTROLS, OPERATIONS, ACCOUNT]
    : [PLATFORM, OPERATIONS, ACCOUNT];

/** Anything unknown, and any management section while management is off, is the Overview. */
export function sectionFromHash(hash: string, management = false): Section {
  if (organizationFromHash(hash)) return 'organizations';
  if (management && (hostelFromHash(hash) || setupFromHash(hash))) return 'hostels';
  const found = navGroups(management)
    .flatMap(([, items]) => items)
    .find(([id]) => hash === `#/${id}`);
  return found ? found[0] : 'overview';
}

const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';

/** `#/hostels/<id>` opens one hostel (management only). */
export const hostelFromHash = (hash: string): string | null =>
  new RegExp(`^#/hostels/${UUID}$`, 'i').exec(hash)?.[1] ?? null;

/** `#/hostels/new` starts the new-customer wizard; `#/hostels/<id>/setup` resumes it for a hostel that exists. */
export const setupFromHash = (hash: string): string | null =>
  hash === '#/hostels/new'
    ? 'new'
    : (new RegExp(`^#/hostels/${UUID}/setup$`, 'i').exec(hash)?.[1] ?? null);

/** `#/organizations/<id>` opens one organization. */
export const organizationFromHash = (hash: string): string | null =>
  new RegExp(`^#/organizations/${UUID}$`, 'i').exec(hash)?.[1] ?? null;

/** "1 property", "2 properties": the count in Indian grouping, then the right word. */
export const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;

/** Whole numbers the way Indian readers expect them: 1,23,456. */
export const count = (n: number) => n.toLocaleString('en-IN');

export const STATE_LABELS = {
  ONBOARDING: 'Onboarding',
  ACTIVE: 'Active',
  SUSPENDED: 'Suspended',
  DISABLED: 'Disabled',
} as const;
export type HostelState = keyof typeof STATE_LABELS;

export const profileInput = (values: Record<string, string>) => ({
  name: values.name ?? '',
  city: values.city ?? '',
  contactName: values.contactName ?? '',
  contactPhone: values.contactPhone ?? '',
  contactEmail: values.contactEmail ?? '',
  bedCapacity: values.bedCapacity ?? '',
});
export const propertyInput = (values: Record<string, string>) => ({
  code: values.code ?? '',
  name: values.propertyName ?? '',
});
export const ownerInput = (values: Record<string, string>) => ({
  name: values.ownerName ?? '',
  email: values.ownerEmail ?? '',
});

const ACTIONS: Record<string, string> = {
  'platform.hostel.created': 'Hostel created',
  'platform.hostel.updated': 'Details edited',
  'platform.hostel.activated': 'Activated',
  'platform.hostel.suspended': 'Suspended',
  'platform.hostel.reactivated': 'Reactivated',
  'platform.property.created': 'Property added',
  'platform.account.provisioned': 'Account created',
  'platform.account.reset': 'Access reset',
  'platform.account.disabled': 'Account disabled',
  'platform.account.enabled': 'Account enabled',
  'platform.account.sessions_revoked': 'Sessions ended',
};
export const actionLabel = (action: string): string =>
  ACTIONS[action] ?? action.replace(/^platform\./, '').replaceAll('.', ' ');

export const ROLE_LABELS: Record<string, string> = {
  OWNER: 'Owner',
  PROPERTY_MANAGER: 'Manager',
};

/** Which wizard step to open: the first one that is not finished yet (1 details, 2 people, 3 property, 4 review). */
export function firstOpenStep(onboarding: { ownerAssigned: boolean; propertyAdded: boolean }) {
  if (!onboarding.ownerAssigned) return 2;
  if (!onboarding.propertyAdded) return 3;
  return 4;
}

/** The one thing worth knowing about an account, most restrictive first. */
export function accessNote(account: {
  status: string;
  access: string;
  passwordChangeRequired: boolean;
  temporaryPasswordExpired: boolean;
  activeSessions: number;
}): string {
  if (account.status !== 'ACTIVE') return 'Disabled';
  if (account.access !== 'ACTIVE') return 'Access revoked';
  if (account.temporaryPasswordExpired) return 'Temporary password used or expired';
  if (account.passwordChangeRequired) return 'Temporary password issued';
  return account.activeSessions ? `Active · signed in (${account.activeSessions})` : 'Active';
}

/** No usable session means "sign in"; any other failure must not look like being signed out. */
export const needsSignIn = (error: unknown): boolean =>
  error instanceof ApiError && (error.status === 401 || error.status === 403);

export const needsStepUp = (error: unknown): boolean =>
  error instanceof ApiError && error.code === 'STEP_UP_REQUIRED';

/** Runs a sensitive action; if the API wants a fresh second factor, confirms with the code and runs it once more. */
export async function withStepUp(
  action: () => Promise<unknown>,
  confirm: (code: string) => Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (!needsStepUp(error)) throw error;
    if (!code) throw new Error('Enter a current authenticator code to confirm.');
    await confirm(code);
    await action();
  }
}
