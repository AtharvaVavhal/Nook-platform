import { BadRequestException } from '@nestjs/common';
import { MINIMUM_AGE, isAdult } from '../registration/registration.rules.js';
import { normalizeIndianMobile } from '../resident-auth/phone.js';

/** Pure rules for the "Complete your information" and "Parent, guardian and emergency contacts" screens. No I/O. */

export const OCCUPATIONS = ['STUDENT', 'WORKING', 'OTHER'] as const;
export type Occupation = (typeof OCCUPATIONS)[number];
export const DEFAULT_COUNTRY = 'India';

export interface Issue {
  field: string;
  code: string;
}

export interface DetailsInput {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  district: string;
  state: string;
  pinCode: string;
  country: string;
  occupation: Occupation;
  institution: string | null;
  course: string | null;
  academicYear: string | null;
  employer: string | null;
  designation: string | null;
}

export interface ContactInput {
  name: string;
  relation: string;
  phone: string; // E.164
}

export interface ContactsInput {
  guardian: ContactInput | null;
  emergency: ContactInput | null;
  sameAsGuardian: boolean;
  extra: ContactInput | null;
}

/** What management already holds for the resident (verified by them). Residents cannot overwrite it. */
export interface OnFileContact {
  name: string | null;
  phone: string | null; // E.164 or a legacy spelling
  relation: string | null;
}

const invalid = (issues: Issue[]) => new BadRequestException({ code: 'INVALID_PROFILE', issues });

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Trimmed, single-spaced text, or null when blank. Control characters and oversize values are issues, never silently cut. */
function text(
  raw: unknown,
  field: string,
  max: number,
  issues: Issue[],
  options: { min?: number; required?: boolean } = {},
): string | null {
  if (raw === undefined || raw === null || raw === '') {
    if (options.required) issues.push({ field, code: 'REQUIRED' });
    return null;
  }
  if (typeof raw !== 'string') {
    issues.push({ field, code: 'INVALID' });
    return null;
  }
  const value = raw.trim().replace(/\s+/g, ' ');
  if (!value) {
    if (options.required) issues.push({ field, code: 'REQUIRED' });
    return null;
  }
  if (CONTROL.test(value) || value.length > max || value.length < (options.min ?? 1)) {
    issues.push({ field, code: value.length > max ? 'TOO_LONG' : 'INVALID' });
    return null;
  }
  return value;
}

export function parseDetailsInput(raw: unknown): DetailsInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid([{ field: 'details', code: 'INVALID' }]);
  const b = raw as Record<string, unknown>;
  const allowed = [
    'addressLine1',
    'addressLine2',
    'city',
    'district',
    'state',
    'pinCode',
    'country',
    'occupation',
    'institution',
    'course',
    'academicYear',
    'employer',
    'designation',
  ];
  const issues: Issue[] = [];
  for (const key of Object.keys(b))
    if (!allowed.includes(key)) issues.push({ field: key, code: 'UNKNOWN_FIELD' });

  const addressLine1 = text(b.addressLine1, 'addressLine1', 200, issues, {
    min: 3,
    required: true,
  });
  const addressLine2 = text(b.addressLine2, 'addressLine2', 200, issues);
  const city = text(b.city, 'city', 80, issues, { min: 2, required: true });
  const district = text(b.district, 'district', 80, issues, { min: 2, required: true });
  const state = text(b.state, 'state', 80, issues, { min: 2, required: true });
  const country = text(b.country, 'country', 80, issues, { min: 2 }) ?? DEFAULT_COUNTRY;
  let pinCode: string | null = null;
  if (b.pinCode === undefined || b.pinCode === null || String(b.pinCode).trim() === '')
    issues.push({ field: 'pinCode', code: 'REQUIRED' });
  else if (typeof b.pinCode !== 'string' || !/^[1-9][0-9]{5}$/.test(b.pinCode.trim()))
    issues.push({ field: 'pinCode', code: 'INVALID' });
  else pinCode = b.pinCode.trim();

  const occupation = b.occupation;
  let valid: Occupation | null = null;
  if (typeof occupation !== 'string' || !(OCCUPATIONS as readonly string[]).includes(occupation))
    issues.push({ field: 'occupation', code: occupation === undefined ? 'REQUIRED' : 'INVALID' });
  else valid = occupation as Occupation;

  const institution = text(b.institution, 'institution', 160, issues, {
    min: 2,
    required: valid === 'STUDENT',
  });
  const course = text(b.course, 'course', 160, issues, { min: 2, required: valid === 'STUDENT' });
  const academicYear = text(b.academicYear, 'academicYear', 40, issues, {
    required: valid === 'STUDENT',
  });
  const employer = text(b.employer, 'employer', 160, issues, {
    min: 2,
    required: valid === 'WORKING',
  });
  const designation = text(b.designation, 'designation', 120, issues);
  // Fields for the other occupation are refused, so a record never carries contradictory details.
  if (valid && valid !== 'STUDENT')
    for (const [field, value] of [
      ['institution', institution],
      ['course', course],
      ['academicYear', academicYear],
    ] as const)
      if (value) issues.push({ field, code: 'NOT_APPLICABLE' });
  if (valid && valid !== 'WORKING')
    for (const [field, value] of [
      ['employer', employer],
      ['designation', designation],
    ] as const)
      if (value) issues.push({ field, code: 'NOT_APPLICABLE' });
  if (issues.length) throw invalid(issues);
  return {
    addressLine1: addressLine1!,
    addressLine2,
    city: city!,
    district: district!,
    state: state!,
    pinCode: pinCode!,
    country,
    occupation: valid!,
    institution,
    course,
    academicYear,
    employer,
    designation,
  };
}

const sameNumber = (a: string | null | undefined, b: string | null | undefined) => {
  const x = normalizeIndianMobile(a ?? '');
  const y = normalizeIndianMobile(b ?? '');
  return x !== null && x === y;
};

function contact(raw: unknown, prefix: string, issues: Issue[]): ContactInput | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    issues.push({ field: prefix, code: 'INVALID' });
    return null;
  }
  const c = raw as Record<string, unknown>;
  for (const key of Object.keys(c))
    if (!['name', 'relation', 'phone'].includes(key))
      issues.push({ field: `${prefix}.${key}`, code: 'UNKNOWN_FIELD' });
  const blank = ['name', 'relation', 'phone'].every(
    (k) => c[k] === undefined || c[k] === null || String(c[k]).trim() === '',
  );
  if (blank) return null;
  const before = issues.length;
  const name = text(c.name, `${prefix}.name`, 120, issues, { min: 2, required: true });
  const relation = text(c.relation, `${prefix}.relation`, 40, issues, { min: 2, required: true });
  let phone: string | null = null;
  if (c.phone === undefined || c.phone === null || String(c.phone).trim() === '')
    issues.push({ field: `${prefix}.phone`, code: 'REQUIRED' });
  else {
    phone = normalizeIndianMobile(c.phone);
    if (!phone) issues.push({ field: `${prefix}.phone`, code: 'INVALID' });
  }
  return issues.length === before ? { name: name!, relation: relation!, phone: phone! } : null;
}

export interface ContactsContext {
  residentPhone: string | null;
  /** The number on the resident's record, if it differs from the sign-in number. */
  residentRecordPhone?: string | null;
  dateOfBirth: Date | null;
  onFile: OnFileContact;
  today: Date;
}

/**
 * Validates the contacts screen. Rules, all enforced here on the server:
 * - a minor must name a guardian; an adult is never forced to give parent details, but a started contact must be complete;
 * - at least one emergency contact, which may be the guardian ("same person");
 * - no contact may carry the resident's own number, and one number may not be given for two differently named people (the same person in two roles is fine);
 * - a contact management already holds is locked: the resident can add the missing relationship but not change the name or number.
 */
export function parseContactsInput(raw: unknown, ctx: ContactsContext): ContactsInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid([{ field: 'contacts', code: 'INVALID' }]);
  const b = raw as Record<string, unknown>;
  const issues: Issue[] = [];
  for (const key of Object.keys(b))
    if (!['guardian', 'emergency', 'sameAsGuardian', 'extra'].includes(key))
      issues.push({ field: key, code: 'UNKNOWN_FIELD' });
  if (b.sameAsGuardian !== undefined && typeof b.sameAsGuardian !== 'boolean')
    issues.push({ field: 'sameAsGuardian', code: 'INVALID' });
  const sameAsGuardian = b.sameAsGuardian === true;
  const guardian = contact(b.guardian, 'guardian', issues);
  let emergency = sameAsGuardian ? null : contact(b.emergency, 'emergency', issues);
  const extra = contact(b.extra, 'extra', issues);

  const minor = isMinor(ctx.dateOfBirth, ctx.today);
  if (minor && !guardian && !issues.some((i) => i.field.startsWith('guardian')))
    issues.push({ field: 'guardian', code: 'GUARDIAN_REQUIRED_FOR_MINOR' });
  if (sameAsGuardian) {
    if (!guardian) {
      if (!issues.some((i) => i.field.startsWith('guardian')))
        issues.push({ field: 'guardian', code: 'REQUIRED' });
    } else emergency = guardian;
  } else if (!emergency && !issues.some((i) => i.field.startsWith('emergency')))
    issues.push({ field: 'emergency', code: 'REQUIRED' });

  const all: [string, ContactInput | null][] = [
    ['guardian', guardian],
    ['emergency', emergency],
    ['extra', extra],
  ];
  for (const [field, c] of all)
    if (
      c &&
      (sameNumber(c.phone, ctx.residentPhone) || sameNumber(c.phone, ctx.residentRecordPhone))
    )
      issues.push({ field: `${field}.phone`, code: 'CONTACT_IS_SELF' });
  // One person may legitimately fill two roles (guardian and emergency contact). The same number under a different
  // name is more likely a typing slip, so that is the only case refused.
  const seen = new Map<string, ContactInput>();
  for (const [field, c] of all) {
    if (!c || (sameAsGuardian && field === 'emergency')) continue;
    const prior = seen.get(c.phone);
    if (!prior) seen.set(c.phone, c);
    else if (prior.name.toLowerCase() !== c.name.toLowerCase())
      issues.push({ field: `${field}.phone`, code: 'CONTACT_DUPLICATE' });
  }

  const held = ctx.onFile;
  if (emergency && held.phone) {
    if (held.name && emergency.name.toLowerCase() !== held.name.toLowerCase())
      issues.push({ field: 'emergency.name', code: 'LOCKED_BY_MANAGEMENT' });
    if (!sameNumber(emergency.phone, held.phone))
      issues.push({ field: 'emergency.phone', code: 'LOCKED_BY_MANAGEMENT' });
    if (held.relation && emergency.relation.toLowerCase() !== held.relation.toLowerCase())
      issues.push({ field: 'emergency.relation', code: 'LOCKED_BY_MANAGEMENT' });
  }
  if (issues.length) throw invalid(issues);
  return { guardian, emergency, sameAsGuardian, extra };
}

export function isMinor(dateOfBirth: Date | null, today: Date): boolean {
  return dateOfBirth !== null && !isAdult(dateOfBirth, today);
}

export interface CompletionFacts {
  detailsSubmitted: boolean;
  contactsSubmitted: boolean;
  minor: boolean;
  guardianAcknowledged: boolean;
  photoPolicy: string;
  hasPhoto: boolean;
  /** Management has recorded the guardian's consent (only meaningful for a minor). */
  guardianConsentRecorded: boolean;
  /** False when photograph storage could not be reached just now: a photograph cannot be demanded of someone who cannot upload it. */
  storageReachable?: boolean;
}

/** Everything that must be true before the introduction can be completed. */
export function completionIssues(f: CompletionFacts): Issue[] {
  const issues: Issue[] = [];
  if (!f.detailsSubmitted) issues.push({ field: 'details', code: 'REQUIRED' });
  if (!f.contactsSubmitted) issues.push({ field: 'contacts', code: 'REQUIRED' });
  if (f.minor && !f.guardianAcknowledged)
    issues.push({ field: 'guardianAcknowledged', code: 'GUARDIAN_ACKNOWLEDGEMENT_REQUIRED' });
  // A minor cannot add a photograph until management has recorded guardian consent, so it cannot be demanded of them.
  const photoPossible = (!f.minor || f.guardianConsentRecorded) && f.storageReachable !== false;
  if (f.photoPolicy === 'REQUIRED' && !f.hasPhoto && photoPossible)
    issues.push({ field: 'photo', code: 'REQUIRED' });
  return issues;
}

/**
 * Where a resident's photograph stands, for the resident's dashboard and the owner portal. One rule, used by both, so the two
 * never disagree. PROVIDED wins over everything; a policy that does not require a photograph never reports one as missing; and
 * a minor whose guardian consent management has not recorded is "awaiting consent", which is not something the resident can fix.
 */
export type PhotoStatus = 'PROVIDED' | 'MISSING' | 'AWAITING_GUARDIAN_CONSENT' | 'NOT_REQUIRED';

export function photoStatus(f: {
  policy: string;
  hasPhoto: boolean;
  minor: boolean;
  guardianConsentRecorded: boolean;
}): PhotoStatus {
  if (f.hasPhoto) return 'PROVIDED';
  if (f.policy !== 'REQUIRED') return 'NOT_REQUIRED';
  if (f.minor && !f.guardianConsentRecorded) return 'AWAITING_GUARDIAN_CONSENT';
  return 'MISSING';
}

export { MINIMUM_AGE };
