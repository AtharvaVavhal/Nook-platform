// The owner's property address and reception number (GET and PUT /properties/:propertyId/profile).
// The rules mirror apps/api/src/property-profile/property-profile.input.ts so a mistake is named next to its field before
// anything is sent. The API stays the authority: what it refuses is shown on the same field.

/** Off unless the build sets it: this screen must not appear before the API that serves it is deployed. */
export const PROPERTY_PROFILE_ENABLED = import.meta.env?.VITE_PROPERTY_PROFILE === '1';

export const FIELDS = [
  'displayName',
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'pinCode',
  'contactPhone',
] as const;
export type FieldName = (typeof FIELDS)[number];
export type FormValues = Record<FieldName, string>;
export type FieldErrors = Partial<Record<FieldName, string>>;
export type ProfileInput = Record<FieldName, string | null>;

export interface PropertyProfileView {
  propertyId: string;
  propertyName: string;
  complete: boolean;
  profile:
    | (Record<'addressLine1' | 'city' | 'state' | 'pinCode' | 'contactPhone', string> & {
        displayName: string | null;
        addressLine2: string | null;
        updatedAt: string;
      })
    | null;
}

const LABELS: Record<FieldName, string> = {
  displayName: 'Display name',
  addressLine1: 'Address line 1',
  addressLine2: 'Address line 2',
  city: 'City',
  state: 'State',
  pinCode: 'PIN code',
  contactPhone: 'Reception contact number',
};
const LENGTHS: Record<FieldName, { min: number; max: number }> = {
  displayName: { min: 1, max: 100 },
  addressLine1: { min: 5, max: 120 },
  addressLine2: { min: 1, max: 120 },
  city: { min: 2, max: 60 },
  state: { min: 2, max: 60 },
  pinCode: { min: 1, max: 10 },
  contactPhone: { min: 1, max: 30 },
};
const OPTIONAL: ReadonlySet<FieldName> = new Set(['displayName', 'addressLine2']);
const FORBIDDEN = /[\p{Cc}\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/u;

export function valuesFrom(view: PropertyProfileView): FormValues {
  return Object.fromEntries(FIELDS.map((f) => [f, view.profile?.[f] ?? ''])) as FormValues;
}

function message(field: FieldName, code: string): string {
  const label = LABELS[field];
  const { min, max } = LENGTHS[field];
  switch (code) {
    case 'REQUIRED':
      return `${label} is required.`;
    case 'TOO_SHORT':
      return `${label} needs at least ${min} characters.`;
    case 'TOO_LONG':
      return `${label} can be at most ${max} characters.`;
    case 'INVALID_CHARACTERS':
      return `${label} contains characters that cannot be used. Type it again.`;
    case 'INVALID_PIN_CODE':
      return 'Enter a six-digit PIN code that does not start with 0.';
    case 'INVALID_PHONE':
      return 'Enter 8 to 15 digits, with the STD code for a landline. A leading + is allowed.';
    default:
      return `Check ${label.toLowerCase()}.`;
  }
}

function check(field: FieldName, raw: string): { value: string | null; code?: string } {
  if (FORBIDDEN.test(raw)) return { value: null, code: 'INVALID_CHARACTERS' };
  let value = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (value === '') return { value: null, ...(OPTIONAL.has(field) ? {} : { code: 'REQUIRED' }) };
  const length = [...value].length;
  if (length < LENGTHS[field].min) return { value, code: 'TOO_SHORT' };
  if (length > LENGTHS[field].max) return { value, code: 'TOO_LONG' };
  if (!/[\p{L}\p{N}]/u.test(value)) return { value, code: 'INVALID_VALUE' };
  if (field === 'pinCode') {
    value = value.replace(/ /g, '');
    if (!/^[1-9][0-9]{5}$/.test(value)) return { value, code: 'INVALID_PIN_CODE' };
  }
  if (field === 'contactPhone') {
    value = value.replace(/[ ().-]/g, '');
    if (!/^\+?[0-9]{8,15}$/.test(value) || /^\+?([0-9])\1+$/.test(value))
      return { value, code: 'INVALID_PHONE' };
  }
  return { value };
}

/** The whole profile to send (an empty optional field is cleared), or what is wrong with it. */
export function validate(values: FormValues): { input: ProfileInput; errors: FieldErrors } {
  const input = {} as ProfileInput;
  const errors: FieldErrors = {};
  for (const field of FIELDS) {
    const result = check(field, values[field]);
    input[field] = result.value;
    if (result.code) errors[field] = message(field, result.code);
  }
  return { input, errors };
}

/** The API's refusals, placed on their fields. Anything it names that this form does not have is left out. */
export function serverErrors(
  details: ReadonlyArray<{ field: string; code: string }> | undefined,
): FieldErrors {
  const errors: FieldErrors = {};
  for (const { field, code } of details ?? [])
    if ((FIELDS as readonly string[]).includes(field))
      errors[field as FieldName] = message(field as FieldName, code);
  return errors;
}
