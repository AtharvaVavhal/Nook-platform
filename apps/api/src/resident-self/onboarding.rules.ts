import { BadRequestException, ConflictException } from '@nestjs/common';

/** Version of the rules and privacy notice shown on the last onboarding screen. Bump it whenever that text changes; it is separate from the applicant registration notice. */
export const ONBOARDING_NOTICE_VERSION = '2026-12-12';
export interface OnboardingRecord {
  step: number;
  version: number;
  profileReview: string | null;
  profileIssue: string | null;
  profileReviewedAt: Date | null;
  termsVersion: string | null;
  privacyVersion: string | null;
  acknowledgedAt: Date | null;
  completedAt: Date | null;
}
export const initialOnboarding = (): OnboardingRecord => ({
  step: 0,
  version: 0,
  profileReview: null,
  profileIssue: null,
  profileReviewedAt: null,
  termsVersion: null,
  privacyVersion: null,
  acknowledgedAt: null,
  completedAt: null,
});
export function onboardingState(row: OnboardingRecord) {
  return {
    // A row finished by the earlier six-screen release sits at step 5; either way a completed row is the last screen.
    step: row.completedAt ? LAST_STEP : row.step,
    version: row.version,
    profileReview: row.profileReview,
    profileIssue: row.profileIssue,
    profileReviewedAt: row.profileReviewedAt?.toISOString() ?? null,
    termsVersion: row.termsVersion,
    privacyVersion: row.privacyVersion,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    noticeVersion: ONBOARDING_NOTICE_VERSION,
  };
}

/**
 * Eight screens, by step: 0 Welcome, 1 Review profile, 2 Complete your information, 3 Contacts, 4 Accommodation,
 * 5 Financial information, 6 Rules and privacy, 7 Welcome home (completed).
 */
export const LAST_STEP = 7;
export const RULES_STEP = 6;

export type OnboardingCommand =
  | { action: 'advance'; version: number; step: number }
  | { action: 'details-submitted'; version: number }
  | { action: 'contacts-submitted'; version: number }
  | {
      action: 'review-profile';
      version: number;
      review: 'CONFIRMED' | 'REPORTED';
      issue: string | null;
    }
  | { action: 'complete'; version: number; termsVersion: string; privacyVersion: string };

export function parseOnboardingCommand(raw: unknown): OnboardingCommand {
  const bad = () => new BadRequestException({ code: 'INVALID_ONBOARDING' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad();
  const b = raw as Record<string, unknown>;
  if (!Number.isSafeInteger(b.version) || (b.version as number) < 0) throw bad();
  const version = b.version as number;
  const keys = (allowed: string[]) => {
    if (Object.keys(b).some((k) => !allowed.includes(k))) throw bad();
  };
  if (b.action === 'advance') {
    keys(['action', 'version', 'step']);
    if (![1, 4, 5, 6].includes(b.step as number)) throw bad();
    return { action: 'advance', version, step: b.step as number };
  }
  if (b.action === 'details-submitted' || b.action === 'contacts-submitted') {
    keys(['action', 'version']);
    return { action: b.action, version };
  }
  if (b.action === 'review-profile') {
    keys(['action', 'version', 'review', 'issue']);
    if (b.review !== 'CONFIRMED' && b.review !== 'REPORTED') throw bad();
    const issue = typeof b.issue === 'string' ? b.issue.trim() : null;
    if (
      b.review === 'REPORTED' &&
      (!issue ||
        issue.length < 3 ||
        issue.length > 1000 ||
        [...issue].some((c) => c.charCodeAt(0) < 32 && !['\n', '\r', '\t'].includes(c)))
    )
      throw bad();
    if (b.review === 'CONFIRMED' && b.issue !== undefined && b.issue !== null) throw bad();
    return {
      action: 'review-profile',
      version,
      review: b.review,
      issue: b.review === 'REPORTED' ? issue : null,
    };
  }
  if (b.action === 'complete') {
    keys(['action', 'version', 'termsVersion', 'privacyVersion']);
    if (
      b.termsVersion !== ONBOARDING_NOTICE_VERSION ||
      b.privacyVersion !== ONBOARDING_NOTICE_VERSION
    )
      throw new ConflictException({ code: 'NOTICE_VERSION_CHANGED' });
    return {
      action: 'complete',
      version,
      termsVersion: b.termsVersion,
      privacyVersion: b.privacyVersion,
    };
  }
  throw bad();
}

/** A monotonic state machine; callers cannot skip review or submit a client-supplied timestamp. */
export function nextOnboarding(
  row: OnboardingRecord,
  command: OnboardingCommand,
  now = new Date(),
): OnboardingRecord {
  const conflict = () => new ConflictException({ code: 'ONBOARDING_CHANGED' });
  if (row.completedAt) {
    if (
      command.action === 'complete' &&
      command.termsVersion === row.termsVersion &&
      command.privacyVersion === row.privacyVersion
    )
      return row;
    throw conflict();
  }
  if (row.version !== command.version) throw conflict();
  const next: OnboardingRecord = {
    step: row.step,
    version: row.version + 1,
    profileReview: row.profileReview,
    profileIssue: row.profileIssue,
    profileReviewedAt: row.profileReviewedAt,
    termsVersion: row.termsVersion,
    privacyVersion: row.privacyVersion,
    acknowledgedAt: row.acknowledgedAt,
    completedAt: row.completedAt,
  };
  if (command.action === 'advance') {
    // Steps 2 and 3 are reached only by saving the information and the contacts, never by a bare advance.
    if (command.step !== row.step + 1 || command.step === 2 || command.step === 3) throw conflict();
    next.step = command.step;
  } else if (command.action === 'details-submitted' || command.action === 'contacts-submitted') {
    const at = command.action === 'details-submitted' ? 2 : 3;
    // Editing again after moving on is allowed and changes no progress.
    if (row.step > at) return row;
    if (row.step !== at) throw conflict();
    next.step = at + 1;
  } else if (command.action === 'review-profile') {
    if (row.step < 1 || row.step > RULES_STEP) throw conflict();
    next.step = Math.max(row.step, 2);
    next.profileReview = command.review;
    next.profileIssue = command.issue;
    next.profileReviewedAt = now;
  } else {
    if (row.step !== RULES_STEP || !row.profileReview || !row.profileReviewedAt) throw conflict();
    next.step = LAST_STEP;
    next.termsVersion = command.termsVersion;
    next.privacyVersion = command.privacyVersion;
    next.acknowledgedAt = now;
    next.completedAt = now;
  }
  return next;
}
