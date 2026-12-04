import { randomInt } from 'node:crypto';

/** How long a temporary password stays usable. It also works for one sign-in only. */
export const TEMP_PASSWORD_HOURS = 24;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; // no look-alike characters

/** A random temporary password. It is shown once and never stored or logged. */
export function randomTemporaryPassword(length = 20): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}
