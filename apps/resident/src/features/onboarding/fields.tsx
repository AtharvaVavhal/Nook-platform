import { useEffect, useRef, type ReactNode } from 'react';
import type { ApiError } from '../../api/errors.js';
import { Icon } from '../../ui/Icon.js';
import {
  fieldLabel,
  issueText,
  summaryOf,
  summaryTitle,
  type SummaryItem,
} from './issueMessages.js';

export type Issues = Record<string, string>;

/** Turns the API's field issues into one specific message per field (wording lives in issueMessages.ts). */
export function issuesFrom(error: ApiError): Issues {
  const out: Issues = {};
  for (const i of error.issues) out[i.field] ??= issueText(i.field, i.code);
  return out;
}

/** The server's problems as a list, for the summary above the form. */
export const summaryFrom = (error: ApiError): SummaryItem[] => summaryOf(error.issues);

/** Moves keyboard focus to the input a message is about (radio groups have no single id, so fall back to the first one by name). */
const scrollBehavior = (): ScrollBehavior =>
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';

export function focusField(item: SummaryItem) {
  const el =
    document.getElementById(item.target) ??
    document.querySelector<HTMLElement>(`[name="${item.field}"]`);
  el?.focus();
  el?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
}

/**
 * What needs fixing, in one place at the top of the form. It takes focus when `token` changes (a new failed submit), so
 * keyboard and screen-reader users hear the list first and can jump to each field. Buttons, not links: the portal uses hash routing.
 */
export function ErrorSummary({ items, token }: { items: SummaryItem[]; token: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (items.length === 0) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    // Only a new failed submit should steal focus, not every re-render.
  }, [token]);
  if (items.length === 0) return null;
  return (
    <div
      ref={ref}
      className="rp-ob-summary"
      tabIndex={-1}
      role="group"
      aria-labelledby="rp-ob-summary-title"
    >
      <strong id="rp-ob-summary-title">
        <Icon name="alert" />
        {summaryTitle(items.length)}
      </strong>
      <ul>
        {items.map((item) => (
          <li key={item.field}>
            <button type="button" onClick={() => focusField(item)}>
              {fieldLabel(item.field)}
              <span className="rp-visually-hidden"> — {item.message}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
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
        <span>
          {label}
          {optional ? null : (
            <span className="rp-ob-field__star" aria-hidden="true">
              *
            </span>
          )}
        </span>
        {optional ? <span className="rp-ob-field__opt">Optional</span> : null}
      </label>
      {children}
      {hint && !error ? <small id={`${id}-hint`}>{hint}</small> : null}
      {error ? (
        <small id={`${id}-err`} className="rp-ob-field__err">
          <Icon name="alert" />
          <span>{error}</span>
        </small>
      ) : null}
    </div>
  );
}

export const describe = (id: string, error?: string, hint?: string) =>
  error ? `${id}-err` : hint ? `${id}-hint` : undefined;
