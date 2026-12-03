/**
 * The hostel named by a QR link (`/?hostel=<public id>`). It only chooses which name to show: it is never stored, never sent
 * with a sign-in and grants nothing. Anything that is not exactly a public id is ignored.
 */
export function hostelIdFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get('hostel') ?? '';
  return /^[0-9a-f]{12}$/.test(value) ? value : null;
}
