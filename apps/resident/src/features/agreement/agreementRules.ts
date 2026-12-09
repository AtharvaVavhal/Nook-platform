import type { AgreementSummary } from '../../api/types.js';

/** Typed names are compared the way the server does: ignoring case and repeated spaces. */
export const normalizeName = (value: string) =>
  value.normalize('NFC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-IN');

export const nameMatches = (typed: string, expected: string) =>
  normalizeName(typed).length >= 3 && normalizeName(typed) === normalizeName(expected);

export const STATUS_LABEL: Record<AgreementSummary['status'], string> = {
  ISSUED: 'Waiting for you to read and accept',
  ACCEPTED: 'Accepted',
  SUPERSEDED: 'Replaced by a newer version',
};

/** The agreement the resident needs to act on, if any. */
export const openAgreement = (items: AgreementSummary[]) =>
  items.find((a) => a.status === 'ISSUED') ?? null;
