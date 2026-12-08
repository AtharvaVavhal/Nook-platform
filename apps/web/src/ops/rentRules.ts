/** Display and form rules for rent changes. The API decides what is allowed; this words it and fills the review. */
export interface RentRevisionPoint {
  revisionNo: number;
  effectiveMonth: string;
  monthlyPrice: string;
}

export interface ScheduledRent {
  effectiveMonth: string;
  amount: string;
}

/** Same rule as the API: the newest revision starting on or before the month (YYYY-MM) wins, else the agreed rent. */
export function rentIn<T extends string | number | null>(
  agreed: T,
  revisions: readonly RentRevisionPoint[] | undefined,
  month: string,
): string | T {
  let found: RentRevisionPoint | null = null;
  for (const revision of revisions ?? [])
    if (
      revision.effectiveMonth.slice(0, 7) <= month &&
      (!found || revision.revisionNo > found.revisionNo)
    )
      found = revision;
  return found ? found.monthlyPrice : agreed;
}

/** The rent that currently applies in a month that is this month or later. */
export function scheduledRentIn(
  currentRent: string,
  upcoming: readonly ScheduledRent[],
  month: string,
): string {
  return upcoming.filter((change) => change.effectiveMonth <= month).at(-1)?.amount ?? currentRent;
}

export interface RentForm {
  monthlyRent: string;
  effectiveMonth: string;
  reason: string;
}

export function validateRentChange(
  form: RentForm,
  context: { earliestMonth: string; currentRent: string; upcoming: readonly ScheduledRent[] },
): Partial<Record<keyof RentForm, string>> {
  const errors: Partial<Record<keyof RentForm, string>> = {};
  const amount = form.monthlyRent.trim();
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(form.effectiveMonth);
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0)
    errors.monthlyRent = 'Enter the new monthly rent';
  else if (
    validMonth &&
    Number(amount) ===
      Number(scheduledRentIn(context.currentRent, context.upcoming, form.effectiveMonth))
  )
    errors.monthlyRent = 'This is already the rent for that month';
  if (!validMonth || form.effectiveMonth < context.earliestMonth)
    errors.effectiveMonth = 'Choose an allowed month';
  const reason = form.reason.trim();
  if (reason.length < 3 || reason.length > 500)
    errors.reason = 'Give a reason (3 to 500 characters)';
  return errors;
}
