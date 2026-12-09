// Display rules for the agreements screens. Nothing here decides anything the server does not also enforce.
export const CLAUSE_MAX = 1500;
export const CLAUSES_MAX = 40;

export interface WordingForm {
  title: string;
  clausesText: string;
  retention: string;
}

/** One clause per non-empty line. */
export const clausesFromText = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function validateWording(form: WordingForm): {
  ok: boolean;
  errors: Partial<Record<keyof WordingForm, string>>;
} {
  const errors: Partial<Record<keyof WordingForm, string>> = {};
  const title = form.title.trim();
  if (title.length < 3 || title.length > 120)
    errors.title = 'Enter a title of 3 to 120 characters.';
  const clauses = clausesFromText(form.clausesText);
  if (clauses.length === 0) errors.clausesText = 'Add at least one clause, one per line.';
  else if (clauses.length > CLAUSES_MAX) errors.clausesText = `Use at most ${CLAUSES_MAX} clauses.`;
  else if (clauses.some((c) => c.length > CLAUSE_MAX))
    errors.clausesText = `Each clause can be at most ${CLAUSE_MAX} characters.`;
  const retention = form.retention.trim();
  if (retention && !/^\d{1,4}$/.test(retention))
    errors.retention = 'Enter whole months, or leave blank.';
  else if (retention && (Number(retention) < 1 || Number(retention) > 1200))
    errors.retention = 'Enter 1 to 1200 months, or leave blank.';
  return { ok: Object.keys(errors).length === 0, errors };
}

export const retentionFromText = (value: string): number | null =>
  value.trim() === '' ? null : Number(value.trim());

export const STATE_LABEL: Record<'NOT_ISSUED' | 'WAITING' | 'ACCEPTED', string> = {
  NOT_ISSUED: 'Not issued',
  WAITING: 'Waiting for resident',
  ACCEPTED: 'Accepted',
};

export const VERSION_STATUS_LABEL: Record<string, string> = {
  ISSUED: 'Issued',
  ACCEPTED: 'Accepted',
  SUPERSEDED: 'Replaced by a newer version',
  WITHDRAWN: 'Withdrawn',
};
