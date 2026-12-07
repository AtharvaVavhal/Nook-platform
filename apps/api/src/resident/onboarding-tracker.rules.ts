/** Pure rules for the Residents page onboarding tracker. No I/O. */

/**
 * NOT_APPLICABLE: the resident cannot use the portal (not ACTIVE, no ACTIVE portal account, or no ADMITTED admission),
 * so there is no onboarding to track. The other three apply to eligible residents only:
 *   NOT_STARTED  no resident_onboardings row (the row is created by the first save, "Let's get started");
 *   IN_PROGRESS  a row exists and completedAt is null;
 *   COMPLETED    completedAt is set (the database allows that only at the last step, so completedAt is the one test to make).
 */
export const ONBOARDING_STATUSES = [
  'NOT_APPLICABLE',
  'NOT_STARTED',
  'IN_PROGRESS',
  'COMPLETED',
] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

export function onboardingStatus(
  eligible: boolean,
  row: { completedAt: Date | null } | null,
): OnboardingStatus {
  if (!eligible) return 'NOT_APPLICABLE';
  if (!row) return 'NOT_STARTED';
  return row.completedAt ? 'COMPLETED' : 'IN_PROGRESS';
}

/** Completed out of eligible, to one decimal (8 of 45 is 17.8). Nothing eligible is 0, never NaN. */
export function completionPercent(completed: number, eligible: number): number {
  if (eligible <= 0) return 0;
  return Math.round((completed / eligible) * 1000) / 10;
}
