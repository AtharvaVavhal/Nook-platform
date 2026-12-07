import type { ReactNode } from 'react';
import type { ApiError } from '../../api/errors.js';

export type Issues = Record<string, string>;

const MESSAGES: Record<string, string> = {
  REQUIRED: 'This is needed.',
  INVALID: 'This doesn’t look right.',
  TOO_LONG: 'This is too long.',
  NOT_APPLICABLE: 'Remove this for the occupation you chose.',
  CONTACT_IS_SELF: 'This is your own number. Please give someone else’s.',
  CONTACT_DUPLICATE: 'This number is already used for another contact.',
  GUARDIAN_REQUIRED_FOR_MINOR: 'A parent or guardian is needed.',
  LOCKED_BY_MANAGEMENT: 'Your hostel has already verified this. Use “Ask for a correction”.',
};

/** Turns the API's field issues into one message per field. */
export function issuesFrom(error: ApiError): Issues {
  const out: Issues = {};
  for (const i of error.issues) out[i.field] ??= MESSAGES[i.code] ?? 'Please check this.';
  return out;
}

export function Field({
  id,
  label,
  error,
  hint,
  optional,
  children,
}: {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: string | undefined;
  optional?: boolean | undefined;
  children: ReactNode;
}) {
  return (
    <div className="rp-ob-field" data-invalid={error ? true : undefined}>
      <label htmlFor={id}>
        {label}
        {optional ? <span className="rp-ob-field__opt"> · optional</span> : null}
      </label>
      {children}
      {hint && !error ? <small id={`${id}-hint`}>{hint}</small> : null}
      {error ? (
        <small id={`${id}-err`} className="rp-ob-field__err" role="alert">
          {error}
        </small>
      ) : null}
    </div>
  );
}

export const describe = (id: string, error?: string, hint?: string) =>
  error ? `${id}-err` : hint ? `${id}-hint` : undefined;
