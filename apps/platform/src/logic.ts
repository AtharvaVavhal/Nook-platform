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
  SECTIONS.find(([id]) => `#/${id}` === hash)?.[0] ?? 'overview';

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
