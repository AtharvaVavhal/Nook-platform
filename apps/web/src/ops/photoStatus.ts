/** Where a resident's photograph stands, as the API reports it (one rule shared with the resident app). */
export type PhotoStatus = 'PROVIDED' | 'MISSING' | 'AWAITING_GUARDIAN_CONSENT' | 'NOT_REQUIRED';

/** Short tag for lists and headers. Only the states that need the hostel's attention get one. */
export function photoTag(status: PhotoStatus | undefined): string | null {
  if (status === 'MISSING') return 'Photo missing';
  if (status === 'AWAITING_GUARDIAN_CONSENT') return 'Photo awaiting guardian consent';
  return null;
}

/** What the hostel should know, in a sentence, for the resident profile. */
export function photoExplanation(status: PhotoStatus | undefined): string {
  switch (status) {
    case 'MISSING':
      return 'Missing. The hostel requires a photograph. The resident can add it from Profile in the resident app.';
    case 'AWAITING_GUARDIAN_CONSENT':
      return 'Not added yet. This resident is under 18: record the guardian’s consent first; the resident can add a photograph after that.';
    default:
      return 'Not provided (not required by the hostel).';
  }
}
