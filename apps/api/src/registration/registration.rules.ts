import { BadRequestException } from '@nestjs/common';
import { istDateOf, todayIst } from '../common/time.js';
import { normalizeIndianMobile } from '../resident-auth/phone.js';

/** Bump when the rules or privacy text shown to applicants changes: the version they accepted is stored. */
export const RULES_VERSION = '2026-12-03';
export const MINIMUM_AGE = 18;
export const OPEN_FOR_APPLICANT = ['DRAFT', 'CORRECTION_REQUIRED'] as const;
export const OPEN_FOR_REVIEW = ['SUBMITTED', 'UNDER_REVIEW'] as const;
export const REGISTRATION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'UNDER_REVIEW',
  'CORRECTION_REQUIRED',
  'APPROVED',
  'REJECTED',
] as const;

export type Details = Record<string, string>;

const TEXT_FIELDS: Record<string, number> = {
  firstName: 60,
  lastName: 60,
  guardianName: 120,
  guardianRelation: 40,
  address: 500,
  institution: 160,
  course: 160,
  year: 40,
  existingRoom: 40,
};
const PHONE_FIELDS = ['guardianPhone', 'emergencyPhone'];
const DATE_FIELDS = ['dateOfBirth', 'joiningDate'];
const OPTIONAL = new Set(['email', 'course', 'year', 'existingRoom']);
export const FIELDS = [
  ...Object.keys(TEXT_FIELDS),
  ...PHONE_FIELDS,
  ...DATE_FIELDS,
  'email',
  'occupation',
  'acceptedRules',
];

const invalid = (field: string) => new BadRequestException({ code: 'INVALID_FIELD', field });

export function parseDay(value: string, field: string): Date {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value)
    throw invalid(field);
  return day;
}

export function isAdult(dateOfBirth: Date, today: Date = todayIst()): boolean {
  const latest = new Date(today);
  latest.setUTCFullYear(latest.getUTCFullYear() - MINIMUM_AGE);
  return dateOfBirth.getTime() <= latest.getTime();
}

/** Validates whatever was sent. Unknown keys are refused; a blank value clears the field. */
export function parseDetails(raw: unknown): Details {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw invalid('details');
  const out: Details = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!FIELDS.includes(key) || typeof value !== 'string') throw invalid(key);
    const text = value.trim();
    if (!text) {
      out[key] = '';
      continue;
    }
    if (key in TEXT_FIELDS) {
      if (text.length > TEXT_FIELDS[key]!) throw invalid(key);
      out[key] = text;
    } else if (PHONE_FIELDS.includes(key)) {
      const phone = normalizeIndianMobile(text);
      if (!phone) throw invalid(key);
      out[key] = phone;
    } else if (key === 'dateOfBirth') {
      const day = parseDay(text, key);
      if (day.getUTCFullYear() < 1920 || !isAdult(day)) throw invalid(key);
      out[key] = text;
    } else if (key === 'joiningDate') {
      parseDay(text, key);
      out[key] = text;
    } else if (key === 'email') {
      if (text.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) throw invalid(key);
      out[key] = text;
    } else if (key === 'occupation') {
      if (text !== 'STUDENT' && text !== 'WORKING') throw invalid(key);
      out[key] = text;
    } else {
      if (text !== RULES_VERSION) throw invalid(key);
      out[key] = text;
    }
  }
  return out;
}

/** Everything needed before an application can be submitted. Also re-checks age on the day of submission. */
export function assertComplete(details: Details, today: Date = istDateOf(new Date())): void {
  const missing = FIELDS.filter((field) => !OPTIONAL.has(field) && !details[field]);
  if (missing.length) throw new BadRequestException({ code: 'INCOMPLETE', fields: missing });
  if (!isAdult(parseDay(details.dateOfBirth!, 'dateOfBirth'), today)) throw invalid('dateOfBirth');
  if (details.acceptedRules !== RULES_VERSION) throw invalid('acceptedRules');
}
