/** Counts of current stays by financial setup state: the same population as the owner-only setup tracker. */
export interface SetupCoverage {
  eligible: number;
  completed: number;
  pending: number;
}

export function summarizeSetupCoverage(pendingFlags: readonly boolean[]): SetupCoverage {
  const pending = pendingFlags.filter(Boolean).length;
  return { eligible: pendingFlags.length, completed: pendingFlags.length - pending, pending };
}
