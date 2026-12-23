import { useRef, useState, type FormEvent } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import type { ContactEntry, Onboarding } from '../../api/types.js';
import { Banner } from '../../ui/Feedback.js';
import { ErrorSummary, Field, describe, issuesFrom, summaryFrom, type Issues } from './fields.js';
import type { SummaryItem } from './issueMessages.js';
import { describeSaveFailure } from './onboardingFlow.js';
import { CorrectionAsk } from './CorrectionAsk.js';

export const CONTACTS_FORM = 'rp-contacts-form';

const empty = (): ContactEntry => ({ name: '', relation: '', phone: '' });
const any = (c: ContactEntry) => Boolean(c.name.trim() || c.relation.trim() || c.phone.trim());

/** Screen 4 — Parent, guardian and emergency contacts. */
export function ContactsScreen({
  data,
  busy,
  onSaved,
  onRefresh,
  onBusy,
}: {
  data: Onboarding;
  busy: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onBusy: (b: boolean) => void;
}) {
  const info = data.information;
  const saved = info.contacts;
  const held = info.contactOnFile;
  const [guardian, setGuardian] = useState<ContactEntry>(saved?.guardian ?? empty());
  const [emergency, setEmergency] = useState<ContactEntry>(
    saved?.emergency ??
      (held
        ? { name: held.name ?? '', relation: held.relation ?? '', phone: held.phone }
        : empty()),
  );
  const [extra, setExtra] = useState<ContactEntry>(saved?.extra ?? empty());
  const [same, setSame] = useState(saved?.sameAsGuardian ?? false);
  const [summary, setSummary] = useState<SummaryItem[]>([]);
  const [token, setToken] = useState(0);
  const submitting = useRef(false);
  /** The exact payload the server last rejected: sending it again can only fail the same way. */
  const rejected = useRef<string | null>(null);
  const [issues, setIssues] = useState<Issues>({});
  const [failure, setFailure] = useState<string | null>(null);
  const locked = info.contactsVerified;
  const minor = info.minor;
  // Management already holds this contact: name and number can't be edited here, only a missing relationship added.
  const onFile = Boolean(held) && !same;

  const part = (
    key: 'guardian' | 'emergency' | 'extra',
    value: ContactEntry,
    setter: (c: ContactEntry) => void,
    options: { lock?: boolean } = {},
  ) =>
    (
      [
        ['name', 'Full name', 'name'],
        ['relation', 'Relationship', 'off'],
        ['phone', 'Mobile number', 'tel'],
      ] as const
    ).map(([field, label, auto]) => {
      const id = `c-${key}-${field}`;
      const error = issues[`${key}.${field}`];
      const fixed = options.lock && field !== 'relation' ? true : false;
      return (
        <Field key={id} id={id} label={label} error={error}>
          <input
            id={id}
            value={value[field]}
            onChange={(e) => setter({ ...value, [field]: e.target.value })}
            disabled={
              locked ||
              busy ||
              fixed ||
              (options.lock && field === 'relation' && Boolean(held?.relation))
            }
            autoComplete={auto}
            inputMode={field === 'phone' ? 'tel' : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={describe(id, error)}
          />
        </Field>
      );
    });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (locked) return onSaved();
    // A double tap or Enter-then-click must not send twice.
    if (submitting.current) return;
    const payload = {
      guardian: any(guardian) ? guardian : null,
      emergency: same ? null : any(emergency) ? emergency : null,
      sameAsGuardian: same,
      extra: any(extra) ? extra : null,
    };
    const key = JSON.stringify(payload);
    if (rejected.current === key && summary.length > 0) {
      // Nothing changed since the server said no: show the same list again instead of asking again.
      setToken((n) => n + 1);
      return;
    }
    submitting.current = true;
    onBusy(true);
    setFailure(null);
    setIssues({});
    setSummary([]);
    try {
      await api.saveContacts(data.state.version, payload);
      rejected.current = null;
      await onSaved();
    } catch (error) {
      const err = asApiError(error);
      if (err.kind === 'badRequest' && err.issues.length) {
        rejected.current = key;
        setIssues(issuesFrom(err));
        setSummary(summaryFrom(err));
        setToken((n) => n + 1);
      } else if (err.code === 'SECTION_VERIFIED') {
        setFailure('Your hostel has already verified these contacts.');
        await onRefresh().catch(() => undefined);
      } else {
        const outcome = describeSaveFailure(err);
        // A stale version: reload the saved place, keep what was typed here, and let the resident press Continue again.
        if (outcome.kind === 'stale') await onRefresh().catch(() => undefined);
        setFailure(outcome.message);
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  return (
    <form id={CONTACTS_FORM} className="rp-ob-form" onSubmit={(e) => void submit(e)} noValidate>
      <ErrorSummary items={summary} token={token} />
      {locked ? (
        <Banner tone="info" role="status">
          Your hostel has verified these contacts. To change one, ask for a correction.
        </Banner>
      ) : null}
      <fieldset className="rp-ob-group" disabled={locked}>
        <legend>
          Parent or guardian
          {minor ? null : <span className="rp-ob-field__opt"> · optional</span>}
        </legend>
        <p className="rp-onboarding__note">
          {minor
            ? 'Because you’re under 18, your hostel needs a parent or guardian’s details.'
            : 'You’re an adult, so you don’t have to share this. Add it only if you’d like your hostel to have it.'}
        </p>
        {issues.guardian ? (
          <small id="c-guardian-group-err" className="rp-ob-field__err">
            {issues.guardian}
          </small>
        ) : null}
        {part('guardian', guardian, setGuardian)}
      </fieldset>
      <fieldset className="rp-ob-group" disabled={locked}>
        <legend>Emergency contact</legend>
        <label className="rp-onboarding__consent">
          <input
            id="c-same-as-guardian"
            type="checkbox"
            checked={same}
            onChange={(e) => setSame(e.target.checked)}
            disabled={locked || busy}
          />
          <span>My parent or guardian is also my emergency contact.</span>
        </label>
        {same ? null : (
          <>
            {onFile ? (
              <p className="rp-onboarding__note">
                Your hostel already has this contact on file, so the name and number are locked. If
                something is wrong, ask for a correction below.
              </p>
            ) : null}
            {issues.emergency ? (
              <small id="c-emergency-group-err" className="rp-ob-field__err">
                {issues.emergency}
              </small>
            ) : null}
            {part('emergency', emergency, setEmergency, { lock: onFile })}
          </>
        )}
      </fieldset>
      <details className="rp-ob-more" open={any(extra)}>
        <summary>Add another emergency contact (optional)</summary>
        <fieldset className="rp-ob-group" disabled={locked}>
          <legend className="rp-ob-sr">Additional emergency contact</legend>
          {part('extra', extra, setExtra)}
        </fieldset>
      </details>
      {failure ? (
        <Banner tone="warning" role="alert">
          {failure}
        </Banner>
      ) : null}
      {onFile || locked ? <CorrectionAsk section="CONTACTS" onAsked={onRefresh} /> : null}
      <p className="rp-onboarding__note">
        Contacts are used only to reach someone for you. Nook doesn’t message them or track where
        you go.
      </p>
    </form>
  );
}
