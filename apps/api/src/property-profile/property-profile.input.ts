import { invalidInput, parseBody } from '../inventory/inventory.validation.js';

export interface PropertyProfileInput {
  displayName: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  pinCode: string;
  contactPhone: string;
}

export const PROFILE_FIELDS = [
  'displayName',
  'addressLine1',
  'addressLine2',
  'city',
  'state',
  'pinCode',
  'contactPhone',
] as const satisfies readonly (keyof PropertyProfileInput)[];

/**
 * Control characters, plus the invisible marks that can reorder or hide text. The joiners U+200C and U+200D stay allowed:
 * Indian scripts need them.
 */
const FORBIDDEN = /[\p{Cc}\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/u;

function text(
  body: Record<string, unknown>,
  field: string,
  min: number,
  max: number,
): string | null {
  const value = body[field];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalidInput(field, 'INVALID_STRING');
  if (FORBIDDEN.test(value)) throw invalidInput(field, 'INVALID_CHARACTERS');
  const clean = value.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (clean === '') return null;
  // Counted in characters, as the database counts them, not in UTF-16 units.
  const length = [...clean].length;
  if (length < min) throw invalidInput(field, 'TOO_SHORT');
  if (length > max) throw invalidInput(field, 'TOO_LONG');
  if (!/[\p{L}\p{N}]/u.test(clean)) throw invalidInput(field, 'INVALID_VALUE');
  return clean;
}

function required(value: string | null, field: string): string {
  if (value === null) throw invalidInput(field, 'REQUIRED');
  return value;
}

/** Indian PIN code: six digits, not starting with zero. Spaces are accepted and removed. */
function pinCode(body: Record<string, unknown>): string {
  const value = required(text(body, 'pinCode', 1, 10), 'pinCode').replace(/ /g, '');
  if (!/^[1-9][0-9]{5}$/.test(value)) throw invalidInput('pinCode', 'INVALID_PIN_CODE');
  return value;
}

/** Mobile or landline with STD code, stored as digits with an optional leading +. */
function contactPhone(body: Record<string, unknown>): string {
  const value = required(text(body, 'contactPhone', 1, 30), 'contactPhone').replace(/[ ().-]/g, '');
  if (!/^\+?[0-9]{8,15}$/.test(value) || /^\+?([0-9])\1+$/.test(value))
    throw invalidInput('contactPhone', 'INVALID_PHONE');
  return value;
}

/**
 * The whole profile, as a full replacement: an omitted optional field is cleared. Unknown fields are refused rather than
 * dropped, so a misspelt field cannot silently clear a value and a body can never name an organisation or a logo.
 */
export function parsePropertyProfile(body: unknown): PropertyProfileInput {
  const input = parseBody(body);
  for (const key of Object.keys(input)) {
    if (!(PROFILE_FIELDS as readonly string[]).includes(key))
      throw invalidInput(key.slice(0, 40), 'UNKNOWN_FIELD');
  }
  return {
    displayName: text(input, 'displayName', 1, 100),
    addressLine1: required(text(input, 'addressLine1', 5, 120), 'addressLine1'),
    addressLine2: text(input, 'addressLine2', 1, 120),
    city: required(text(input, 'city', 2, 60), 'city'),
    state: required(text(input, 'state', 2, 60), 'state'),
    pinCode: pinCode(input),
    contactPhone: contactPhone(input),
  };
}
