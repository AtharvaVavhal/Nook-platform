/**
 * Plain-language wording for the field problems the API reports while a resident completes their information and contacts.
 * Pure on purpose (no React), so every code the server can send is covered by a unit test. The API's codes are the contract
 * (see profile.rules.ts); this file only decides how each one is worded and which input it points at.
 */

/** What each field is called when a message names it ("Enter your city."). */
const NAMES: Record<string, string> = {
  addressLine1: 'address',
  addressLine2: 'second address line',
  city: 'city',
  district: 'district',
  state: 'state',
  country: 'country',
  pinCode: 'PIN code',
  occupation: 'occupation',
  institution: 'college or institution',
  course: 'course',
  academicYear: 'year of study',
  employer: 'company or organisation',
  designation: 'designation',
};

const MOBILE_HELP = 'Enter a 10-digit mobile number starting with 6, 7, 8 or 9.';

/** "emergency.phone" -> ["emergency", "phone"]; "city" -> ["city", ""]. */
function split(field: string): [string, string] {
  const dot = field.indexOf('.');
  return dot < 0 ? [field, ''] : [field.slice(0, dot), field.slice(dot + 1)];
}

const WHO: Record<string, string> = {
  guardian: 'the parent or guardian',
  emergency: 'the emergency contact',
  extra: 'the additional contact',
};

/** One message for one problem. Never the same text for every field, so a resident can tell what to fix. */
export function issueText(field: string, code: string): string {
  const [group, part] = split(field);
  const isContact = group in WHO;
  switch (code) {
    case 'REQUIRED':
      if (isContact && !part)
        return group === 'guardian'
          ? 'Add a parent or guardian: their name, relationship and mobile number.'
          : 'Add an emergency contact: their name, relationship and mobile number.';
      if (isContact && part === 'name') return `Enter the full name of ${WHO[group]}.`;
      if (isContact && part === 'relation')
        return 'Enter how they are related to you, for example Mother.';
      if (isContact && part === 'phone') return `Enter the mobile number of ${WHO[group]}.`;
      if (field === 'occupation') return 'Choose what you do: student, working or something else.';
      if (field === 'pinCode') return 'Enter your 6-digit PIN code.';
      if (field === 'photo') return 'Your hostel needs a photo of you.';
      return `Enter your ${NAMES[field] ?? 'answer'}.`;
    case 'INVALID':
      if (isContact && part === 'phone') return MOBILE_HELP;
      if (field === 'pinCode') return 'A PIN code has 6 digits and doesn’t start with 0.';
      if (field === 'occupation') return 'Choose one of the options.';
      return `Check your ${NAMES[field] ?? 'answer'}: it doesn’t look right.`;
    case 'TOO_LONG':
      return 'This is too long. Please shorten it.';
    case 'NOT_APPLICABLE':
      return 'Remove this for the occupation you chose.';
    case 'UNKNOWN_FIELD':
      return 'Something went wrong with this form. Please reload the page and try again.';
    case 'CONTACT_IS_SELF':
      return 'This is your own number. Please give someone else’s.';
    case 'CONTACT_DUPLICATE':
      return 'This number is already used for another contact.';
    case 'GUARDIAN_REQUIRED_FOR_MINOR':
      return 'You’re under 18, so a parent or guardian’s details are needed.';
    case 'LOCKED_BY_MANAGEMENT':
      return 'Your hostel has already verified this. Use “Ask for a correction”.';
    default:
      return 'Please check this.';
  }
}

/** The element a message should send the resident to. A whole-group problem points at the group's first input. */
export function targetFor(field: string): string {
  const [group, part] = split(field);
  if (group in WHO) return `c-${group}-${part || 'name'}`;
  if (field === 'occupation') return 'i-occupation';
  if (field === 'sameAsGuardian') return 'c-same-as-guardian';
  return `i-${field}`;
}

export interface SummaryItem {
  field: string;
  message: string;
  target: string;
}

/**
 * The server's problems, de-duplicated and in the order they were sent. One message per field: when a field has two
 * problems, the first is shown (fixing it usually fixes the second).
 */
export function summaryOf(issues: ReadonlyArray<{ field: string; code: string }>): SummaryItem[] {
  const seen = new Set<string>();
  const out: SummaryItem[] = [];
  for (const i of issues) {
    if (seen.has(i.field)) continue;
    seen.add(i.field);
    out.push({ field: i.field, message: issueText(i.field, i.code), target: targetFor(i.field) });
  }
  return out;
}

export const summaryTitle = (n: number) =>
  n === 1 ? '1 thing needs your attention' : `${n} things need your attention`;

/** Short name for a field, used on the compact summary chips ("City"). The full sentence stays on the field and in the chip's hidden text. */
const LABELS: Record<string, string> = {
  addressLine1: 'Address',
  addressLine2: 'Address line 2',
  city: 'City',
  district: 'District',
  state: 'State',
  country: 'Country',
  pinCode: 'PIN code',
  occupation: 'Occupation',
  institution: 'College',
  course: 'Course',
  academicYear: 'Year of study',
  employer: 'Company',
  designation: 'Designation',
  guardian: 'Parent or guardian',
  emergency: 'Emergency contact',
  extra: 'Additional contact',
  sameAsGuardian: 'Same as guardian',
};
const PART: Record<string, string> = { name: 'name', relation: 'relationship', phone: 'mobile' };
const GROUP: Record<string, string> = {
  guardian: 'Guardian',
  emergency: 'Emergency',
  extra: 'Extra contact',
};
export function fieldLabel(field: string): string {
  const [group, part] = split(field);
  if (group in GROUP && part) return `${GROUP[group]} ${PART[part] ?? part}`;
  return LABELS[field] ?? 'This field';
}
