import { createHash } from 'node:crypto';
import { BadRequestException, ConflictException } from '@nestjs/common';

/**
 * Digital resident agreements: the pure rules. Nothing here reads a database or a clock except where a date is passed in.
 *
 * A template is the hostel's own wording (a title and numbered clauses). An agreement is one issued copy for one booking: the
 * financial terms are frozen when it is issued and the PDF is stored once. Acceptance is a digital acknowledgement by the signed-in
 * resident. It is not an Aadhaar eSign or a digital signature certificate, and the document says so.
 */

/** Documents live under their own prefix. The photograph sweep and the photograph retention report only ever look under `residents/`. */
export const AGREEMENT_PREFIX = 'agreements/';
export const agreementKey = (organizationId: string, agreementId: string) =>
  `${AGREEMENT_PREFIX}${organizationId}/${agreementId}.pdf`;

export const TEMPLATE_STATUSES = ['DRAFT', 'APPROVED', 'RETIRED'] as const;
export const AGREEMENT_STATUSES = ['ISSUED', 'ACCEPTED', 'SUPERSEDED', 'WITHDRAWN'] as const;
export type AgreementStatus = (typeof AGREEMENT_STATUSES)[number];

export const MAX_CLAUSES = 40;
export const MAX_CLAUSE_CHARS = 1500;

/** The hostel rules the owner approved on 3 December 2026 (registration notice). A starting draft only: NOT a legally approved agreement. */
export const SEED_TITLE = 'Hostel stay agreement';
export const SEED_CLAUSES: readonly string[] = [
  'You must be 18 or older.',
  'Give true details and tell the hostel when your phone number, address or guardian contact changes.',
  'Registering does not reserve a room. Your stay starts only after the hostel approves it.',
  'Rent, deposit and due dates are what the hostel confirms to you when it approves your stay.',
  'Follow the hostel timings, visitor and safety rules explained to you at joining.',
  'Look after hostel property. Damage may be charged to you.',
  'Tell the hostel in advance before you leave.',
];

const PRINTABLE_REPLACEMENTS: Readonly<Record<string, string>> = {
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '–': '-',
  '—': '-',
  '•': '-',
  '…': '...',
  '₹': 'Rs. ',
  ' ': ' ',
};

/**
 * The PDF uses a standard font, which prints Latin text only. A few common typographic characters are mapped to plain
 * ones; anything else is refused with a clear message instead of being printed as a wrong glyph.
 */
export function pdfSafe(value: string, field: string): string {
  const text = [...value.normalize('NFC')]
    .map((c) => PRINTABLE_REPLACEMENTS[c] ?? c)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (!((code >= 32 && code <= 126) || (code >= 161 && code <= 255)))
      throw new BadRequestException({
        code: 'AGREEMENT_UNPRINTABLE_TEXT',
        message: `${field} contains a character the PDF cannot print (${JSON.stringify(ch)}). Use plain Latin letters and digits.`,
      });
  }
  return text;
}

export interface TemplateInput {
  title: string;
  clauses: string[];
  retentionMonths: number | null;
}

const invalid = (message: string) =>
  new BadRequestException({ code: 'INVALID_AGREEMENT_TEMPLATE', message });

/** Validates a template body. Unknown keys are refused. Retention is empty until the owner approves a retention policy. */
export function parseTemplateInput(raw: unknown): TemplateInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('A template body is required');
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !['title', 'clauses', 'retentionMonths'].includes(key)))
    throw invalid('Unknown field in the template');
  if (typeof body.title !== 'string') throw invalid('A title is required');
  const title = pdfSafe(body.title, 'The title');
  if (title.length < 3 || title.length > 120)
    throw invalid('The title must be 3 to 120 characters');
  if (!Array.isArray(body.clauses) || body.clauses.length < 1 || body.clauses.length > MAX_CLAUSES)
    throw invalid(`Add between 1 and ${MAX_CLAUSES} clauses`);
  const clauses = body.clauses.map((clause, index) => {
    if (typeof clause !== 'string') throw invalid(`Clause ${index + 1} must be text`);
    const text = pdfSafe(clause, `Clause ${index + 1}`);
    if (text.length < 3 || text.length > MAX_CLAUSE_CHARS)
      throw invalid(`Clause ${index + 1} must be 3 to ${MAX_CLAUSE_CHARS} characters`);
    return text;
  });
  let retentionMonths: number | null = null;
  if (
    body.retentionMonths !== undefined &&
    body.retentionMonths !== null &&
    body.retentionMonths !== ''
  ) {
    if (
      !Number.isInteger(body.retentionMonths) ||
      (body.retentionMonths as number) < 1 ||
      (body.retentionMonths as number) > 1200
    )
      throw invalid('Retention must be a whole number of months from 1 to 1200, or empty');
    retentionMonths = body.retentionMonths as number;
  }
  return { title, clauses, retentionMonths };
}

/** The fingerprint of the wording an owner approved. Stored on the template and shown beside it. */
export function templateHash(input: TemplateInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: input.title,
        clauses: input.clauses,
        retentionMonths: input.retentionMonths,
      }),
    )
    .digest('hex');
}

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Everything the agreement states about the resident and the money. Frozen when issued; never recomputed for an issued agreement. */
export interface AgreementTerms {
  hostelName: string;
  residentName: string;
  propertyName: string;
  roomLabel: string;
  bedLabel: string;
  startDate: string;
  endDate: string | null;
  monthlyRent: string;
  rentFromMonth: string;
  upcomingRent: Array<{ effectiveMonth: string; amount: string }>;
  securityDeposit: string;
  noticePeriodDays: number;
}

export interface TermsSource {
  organizationName: string;
  resident: { firstName: string; lastName: string; dateOfBirth: Date | null };
  booking: {
    status: string;
    financialSetupPending: boolean;
    startDate: Date;
    endDate: Date | null;
    bed: { label: string; room: { label: string; floor: { property: { name: string } } } } | null;
  };
  /** The rent that applies this month and the rent changes already scheduled, as decimal strings. Null when no rent is on record. */
  rent: {
    current: string | null;
    currentMonth: string;
    upcoming: Array<{ effectiveMonth: string; amount: string }>;
  };
  /** Null when no deposit record exists. An explicit zero is a recorded amount; a missing record is unknown. */
  depositRequired: string | null;
  noticePeriodDays: number;
  today: Date;
}

export interface Blocker {
  code: string;
  message: string;
}

const blocked = (code: string, message: string): Blocker => ({ code, message });
const dateText = (date: Date) => date.toISOString().slice(0, 10);

/** Why an agreement cannot be issued yet. An unknown amount is never treated as zero. */
export function issueBlockers(
  source: TermsSource,
  isAdultOn: (dob: Date, today: Date) => boolean,
): Blocker[] {
  const found: Blocker[] = [];
  if (source.booking.status !== 'CONFIRMED')
    found.push(blocked('AGREEMENT_BOOKING_NOT_ACTIVE', 'The booking is not confirmed.'));
  if (source.booking.financialSetupPending)
    found.push(
      blocked(
        'AGREEMENT_FINANCIAL_SETUP_INCOMPLETE',
        'Complete the financial setup for this stay first (rent and security deposit are not recorded yet).',
      ),
    );
  else {
    if (source.rent.current === null)
      found.push(blocked('AGREEMENT_RENT_MISSING', 'No monthly rent is recorded for this stay.'));
    else if (!(Number(source.rent.current) > 0))
      found.push(blocked('AGREEMENT_RENT_MISSING', 'The monthly rent must be above zero.'));
    if (source.depositRequired === null)
      found.push(
        blocked(
          'AGREEMENT_DEPOSIT_MISSING',
          'The security deposit amount is not recorded for this stay.',
        ),
      );
  }
  if (source.resident.dateOfBirth === null)
    found.push(
      blocked(
        'AGREEMENT_RESIDENT_AGE_UNKNOWN',
        "The resident's date of birth is not recorded, so adulthood cannot be confirmed.",
      ),
    );
  else if (!isAdultOn(source.resident.dateOfBirth, source.today))
    found.push(
      blocked(
        'AGREEMENT_GUARDIAN_WORKFLOW_REQUIRED',
        'This resident is under 18. A guardian acceptance workflow has not been approved, so an agreement cannot be issued.',
      ),
    );
  return found;
}

/** The frozen terms. Call only when `issueBlockers` is empty. */
export function buildTerms(source: TermsSource): AgreementTerms {
  const bed = source.booking.bed;
  return {
    hostelName: pdfSafe(source.organizationName, 'The hostel name'),
    residentName: pdfSafe(
      `${source.resident.firstName} ${source.resident.lastName}`,
      'The resident name',
    ),
    propertyName: pdfSafe(bed?.room.floor.property.name ?? 'Not recorded', 'The property name'),
    roomLabel: pdfSafe(bed?.room.label ?? 'Not recorded', 'The room label'),
    bedLabel: pdfSafe(bed?.label ?? 'Not recorded', 'The bed label'),
    startDate: dateText(source.booking.startDate),
    endDate: source.booking.endDate ? dateText(source.booking.endDate) : null,
    monthlyRent: source.rent.current!,
    rentFromMonth: source.rent.currentMonth,
    upcomingRent: source.rent.upcoming,
    securityDeposit: source.depositRequired!,
    noticePeriodDays: source.noticePeriodDays,
  };
}

/** JSON with object keys sorted, so a value read back from PostgreSQL jsonb (which reorders keys) compares equal to the original. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
export const sameTerms = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** Indian digit grouping: 1250000.5 -> "12,50,000.50". Input is a decimal string with two places. */
export function inrText(amount: string): string {
  const [whole = '0', fraction = '00'] = amount.split('.');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `Rs. ${grouped}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

/**
 * Why an issued agreement may need a second look. Shown to staff as a hint. Nothing here changes or voids an agreement: the
 * hostel decides whether to issue a new version.
 */
export function reviewReasons(
  frozen: AgreementTerms,
  now: {
    rent: string | null;
    upcoming: Array<{ effectiveMonth: string; amount: string }>;
    depositRequired: string | null;
  },
  templateReplaced: boolean,
): string[] {
  const reasons: string[] = [];
  if (now.rent !== null && now.rent !== frozen.monthlyRent)
    reasons.push('Rent has changed since this agreement was issued.');
  if (!sameTerms(now.upcoming, frozen.upcomingRent))
    reasons.push('Scheduled rent changes differ from this agreement.');
  if (now.depositRequired !== null && now.depositRequired !== frozen.securityDeposit)
    reasons.push('The security deposit amount has changed since this agreement was issued.');
  if (templateReplaced) reasons.push('A newer approved wording exists.');
  return reasons;
}

/** Typed names are compared ignoring case and repeated spaces; the resident types the name exactly as the agreement shows it. */
export const normalizeName = (value: string) =>
  value.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-IN');

export function parseAcceptInput(raw: unknown): { typedName: string } {
  const bad = () => new BadRequestException({ code: 'INVALID_AGREEMENT_ACCEPTANCE' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad();
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !['typedName', 'confirm'].includes(key))) throw bad();
  if (body.confirm !== true || typeof body.typedName !== 'string') throw bad();
  const typedName = body.typedName.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (typedName.length < 3 || typedName.length > 120) throw bad();
  return { typedName };
}

export function parseIssueInput(raw: unknown): {
  bookingId: string;
  replacesAgreementId: string | null;
} {
  const bad = () => new BadRequestException({ code: 'INVALID_AGREEMENT_ISSUE' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad();
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => !['bookingId', 'replacesAgreementId'].includes(key)))
    throw bad();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (typeof body.bookingId !== 'string' || !uuid.test(body.bookingId)) throw bad();
  const replaces = body.replacesAgreementId ?? null;
  if (replaces !== null && (typeof replaces !== 'string' || !uuid.test(replaces))) throw bad();
  return { bookingId: body.bookingId, replacesAgreementId: replaces as string | null };
}

export function parseWithdrawInput(raw: unknown): { reason: string } {
  const bad = () => new BadRequestException({ code: 'INVALID_AGREEMENT_WITHDRAWAL' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad();
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== 'reason') || typeof body.reason !== 'string')
    throw bad();
  const reason = body.reason.replace(/\s+/g, ' ').trim();
  if (reason.length < 3 || reason.length > 500) throw bad();
  return { reason };
}

export function parseDraftInput(raw: unknown): { source: 'seed' | 'current' } {
  const bad = () =>
    new BadRequestException({
      code: 'INVALID_AGREEMENT_TEMPLATE',
      message: 'source must be "seed" or "current"',
    });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad();
  const body = raw as Record<string, unknown>;
  if (
    Object.keys(body).some((key) => key !== 'source') ||
    (body.source !== 'seed' && body.source !== 'current')
  )
    throw bad();
  return { source: body.source };
}

export const conflict = (code: string, message: string) => new ConflictException({ code, message });
