/**
 * What the onboarding wizard does when something stops a resident from finishing. Pure (no React, no network) so every
 * confirmed server answer is covered by a unit test. The API stays the authority: nothing here relaxes a rule, it only
 * explains the refusal and sends the resident to the screen that fixes it.
 *
 * Server answers this handles (apps/api/src/resident-self/onboarding.* and profile.rules.ts):
 *   409 ONBOARDING_INCOMPLETE {issues: details|contacts|photo|guardianAcknowledged}  - finishing was refused
 *   409 ONBOARDING_CHANGED                                                           - a stale version or an out-of-order step
 *   409 NOTICE_VERSION_CHANGED                                                       - the rules text changed under the resident
 *   409 ADMISSION_REQUIRED                                                           - the stay has no admission yet
 *   403 HOSTEL_SERVICE_RESTRICTED                                                    - the hostel's service is paused
 */
import type { ApiError } from '../../api/errors.js';
import type { OnboardingInformation } from '../../api/types.js';

/** Screen numbers, as the wizard and the API both count them. */
export const STEP_INFORMATION = 2;
export const STEP_CONTACTS = 3;
export const STEP_RULES = 6;

export type Blocker = 'details' | 'contacts' | 'photo' | 'guardian';

/** Where each blocker is fixed, and what to tell the resident. Order is the order they are fixed in. */
export const BLOCKERS: Record<Blocker, { step: number; message: string }> = {
  details: {
    step: STEP_INFORMATION,
    message:
      'Your address and occupation haven’t been saved yet. Please complete this screen, then we’ll take you back to finish.',
  },
  contacts: {
    step: STEP_CONTACTS,
    message:
      'Your emergency contact hasn’t been saved yet. Please complete this screen, then we’ll take you back to finish.',
  },
  photo: {
    step: STEP_INFORMATION,
    message:
      'Your hostel needs a photo before you finish. Please add it here, then we’ll take you straight back. If it won’t save, you can carry on without it.',
  },
  guardian: {
    step: STEP_RULES,
    message: 'A parent or guardian needs to be aware of these rules. Please tick the box.',
  },
};
const ORDER: Blocker[] = ['details', 'contacts', 'photo', 'guardian'];
const FIELD_TO_BLOCKER: Record<string, Blocker> = {
  details: 'details',
  contacts: 'contacts',
  photo: 'photo',
  guardianAcknowledged: 'guardian',
};

/**
 * Would finishing be refused for want of a photograph? Mirrors the server (completionIssues): a REQUIRED hostel, no photo yet, and a
 * photograph is possible (an adult, or a minor whose guardian consent management has recorded). The API still decides.
 */
export function photoBlocksFinishing(info: OnboardingInformation): boolean {
  const p = info.photo;
  return (
    p.policy === 'REQUIRED' && !p.present && (!info.minor || p.guardianConsentRecorded === true)
  );
}

/** What the screens already know is missing, before asking the server. Details and contacts cannot be missing past step 3. */
export function knownBlockers(info: OnboardingInformation): Blocker[] {
  const out: Blocker[] = [];
  if (!info.details) out.push('details');
  if (!info.contacts) out.push('contacts');
  if (photoBlocksFinishing(info)) out.push('photo');
  return out;
}

export type SaveFailure =
  | { kind: 'incomplete'; blocker: Blocker; step: number; message: string }
  | { kind: 'stale'; message: string }
  | { kind: 'rules-changed'; message: string }
  | { kind: 'admission'; message: string }
  | { kind: 'restricted'; message: string }
  | { kind: 'offline'; message: string }
  | { kind: 'busy'; message: string }
  | { kind: 'other'; message: string };

export const STALE_MESSAGE =
  'Your saved progress changed. We’ve loaded your latest place; please review before continuing.';

/** One honest, specific reaction per confirmed answer. Anything unrecognised gets the safe generic line. */
export function describeSaveFailure(error: ApiError): SaveFailure {
  if (error.status === 409 && error.code === 'ONBOARDING_INCOMPLETE') {
    const found = new Set(
      error.issues.map((i) => FIELD_TO_BLOCKER[i.field]).filter((b): b is Blocker => Boolean(b)),
    );
    const blocker = ORDER.find((b) => found.has(b));
    if (blocker) return { kind: 'incomplete', blocker, ...BLOCKERS[blocker] };
    // Refused as incomplete without a reason we know: reload and let the resident review.
    return { kind: 'stale', message: STALE_MESSAGE };
  }
  if (error.status === 409 && error.code === 'NOTICE_VERSION_CHANGED')
    return {
      kind: 'rules-changed',
      message:
        'The hostel rules were updated while you were reading them. Please reload this page to read the latest version.',
    };
  if (error.status === 409 && error.code === 'ADMISSION_REQUIRED')
    return {
      kind: 'admission',
      message:
        'Your hostel hasn’t finished setting up your stay yet, so this can’t be completed. Please contact your hostel.',
    };
  if (error.status === 409) return { kind: 'stale', message: STALE_MESSAGE };
  if (error.status === 403 && error.code === 'HOSTEL_SERVICE_RESTRICTED')
    return {
      kind: 'restricted',
      message:
        'Your hostel’s service is paused right now, so changes can’t be saved. You can still look at your information.',
    };
  if (error.kind === 'network')
    return {
      kind: 'offline',
      message:
        'We can’t reach Nook. Check your internet connection and try again. Nothing you entered has been lost.',
    };
  if (error.kind === 'rateLimited' || error.status === 503)
    return {
      kind: 'busy',
      message: 'Nook is busy right now. Nothing was changed. Please try again in a moment.',
    };
  return {
    kind: 'other',
    message: 'We couldn’t save this step. Your earlier progress is safe. Please try again.',
  };
}

/** After a fix, is anything still in the way of finishing, going by what the screens know? */
export function remainingBlockers(info: OnboardingInformation): Blocker[] {
  return knownBlockers(info);
}

/**
 * The closing title: "Welcome home, Asha." with the first name, or plain "Welcome home." when the resident has none on file.
 * Never invents a name: whitespace-only counts as missing.
 */
export function welcomeTitle(firstName: string | null | undefined): string {
  const name = (firstName ?? '').trim();
  return name ? `Welcome home, ${name}.` : 'Welcome home.';
}

/**
 * Is the optional "parent or guardian" block shown open? A resident under 18 must give guardian details, so for them it is
 * ALWAYS open. For an adult it starts folded away only when there is nothing in it to lose: anything already saved, anything
 * typed, anything the server flagged, and a section the hostel has verified all keep it open. Mandatory or entered
 * information is never hidden behind a control.
 */
export function guardianSectionOpen(state: {
  minor: boolean;
  locked: boolean;
  hasSaved: boolean;
  hasTyped: boolean;
  hasIssue: boolean;
  userOpened: boolean;
}): boolean {
  if (state.minor || state.locked || state.hasSaved || state.hasTyped || state.hasIssue)
    return true;
  return state.userOpened;
}

/** What the header's save chip says. It shows only what the server has confirmed: nothing at all until the first save. */
export type SaveState = 'idle' | 'saving' | 'saved' | 'review' | 'failed';
export const SAVE_LABEL: Record<Exclude<SaveState, 'idle'>, string> = {
  saving: 'Saving…',
  saved: 'Saved',
  /** The server answered but something the resident entered needs fixing: nothing is wrong with saving itself. */
  review: 'Review required',
  /** Reserved for a real failure to save: offline, a stale version, a server error. */
  failed: 'Couldn’t save',
};
