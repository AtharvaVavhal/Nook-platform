/** Display rules for the Residents page onboarding tracker. The statuses are decided by the API; this only words them. */
export type OnboardingStatus = 'NOT_APPLICABLE' | 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED';

export const ONBOARDING_FILTER: ReadonlyArray<readonly [OnboardingStatus, string]> = [
  ['NOT_STARTED', 'Not started'],
  ['IN_PROGRESS', 'In progress'],
  ['COMPLETED', 'Completed'],
  ['NOT_APPLICABLE', 'Not applicable'],
];

export function onboardingLabel(status: OnboardingStatus | undefined): string {
  return ONBOARDING_FILTER.find(([value]) => value === status)?.[1] ?? '—';
}

/** Screen names by saved step, as the resident app shows them (step 0 is the welcome screen, step 7 "Welcome home"). */
const SCREENS = [
  'Welcome',
  'Your profile',
  'Your information',
  'Your contacts',
  'Your accommodation',
  'Your finances',
  'Rules & privacy',
  'Welcome home',
];

/** "Your contacts · 4 of 8". Only meaningful while onboarding is in progress. */
export function stepText(step: number | null | undefined): string {
  if (step === null || step === undefined || !SCREENS[step]) return '—';
  return `${SCREENS[step]} · ${step + 1} of ${SCREENS.length}`;
}

/** 17.8 becomes "17.8%", 100 becomes "100%". */
export function percentText(value: number): string {
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}
