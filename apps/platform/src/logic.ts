import { ApiError } from './api';

export const SECTIONS = [
  ['overview', 'Overview'],
  ['hostels', 'Hostels'],
  ['accounts', 'Accounts'],
  ['subscriptions', 'Subscriptions'],
  ['audit', 'Audit Logs'],
  ['settings', 'Settings'],
] as const;
export type Section = (typeof SECTIONS)[number][0];

/** Anything unknown is the Overview. */
export const sectionFromHash = (hash: string): Section =>
  hostelFromHash(hash)
    ? 'hostels'
    : (SECTIONS.find(([id]) => `#/${id}` === hash)?.[0] ?? 'overview');

/** `#/hostels/<id>` opens one hostel. */
export const hostelFromHash = (hash: string): string | null =>
  /^#\/hostels\/([0-9a-f-]{36})$/i.exec(hash)?.[1] ?? null;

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
export const ownerInput = (values: Record<string, string>) => ({
  name: values.ownerName ?? '',
  email: values.ownerEmail ?? '',
});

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
