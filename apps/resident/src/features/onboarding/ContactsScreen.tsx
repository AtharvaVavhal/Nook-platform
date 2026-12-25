import { useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from 'react';
import { api } from '../../api/index.js';
import { asApiError } from '../../api/errors.js';
import type { ContactEntry, Onboarding } from '../../api/types.js';
import { Banner } from '../../ui/Feedback.js';
import { Icon } from '../../ui/Icon.js';
import { ErrorSummary, Field, describe, issuesFrom, summaryFrom, type Issues } from './fields.js';
import type { SummaryItem } from './issueMessages.js';
import { describeSaveFailure, guardianSectionOpen, type SaveState } from './onboardingFlow.js';
import { CorrectionAsk } from './CorrectionAsk.js';

export const CONTACTS_FORM = 'rp-contacts-form';

const empty = (): ContactEntry => ({ name: '', relation: '', phone: '' });
const any = (c: ContactEntry) => Boolean(c.name.trim() || c.relation.trim() || c.phone.trim());
const RELATIONS = ['Mother', 'Father', 'Guardian', 'Other'];

/** Screen 4 — Parent, guardian and emergency contacts. */
export function ContactsScreen({
  data,
  busy,
  onSaved,
  onRefresh,
  onBusy,
  onSaveState,
  onFailure,
}: {
  data: Onboarding;
  busy: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onBusy: (b: boolean) => void;
  /** Reports only what the server confirmed, so the header never says "Saved" before it is true. */
  onSaveState: (state: SaveState) => void;
  /** The reason a save did not go through, shown above the action buttons (null clears it). */
  onFailure: (message: string | null) => void;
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
  const [guardianAsked, setGuardianAsked] = useState(false);
  const [extraAsked, setExtraAsked] = useState(false);
  const locked = info.contactsVerified;
  const minor = info.minor;
  // Management already holds this contact: name and number can't be edited here, only a missing relationship added.
  const onFile = Boolean(held) && !same;

  /** Editing a field clears its own message, its group's message and its chip, and drops the "already refused" guard. */
  const edit = (
    key: 'guardian' | 'emergency' | 'extra',
    value: ContactEntry,
    setter: Dispatch<SetStateAction<ContactEntry>>,
    field: keyof ContactEntry,
    next: string,
  ) => {
    setter((prev) => ({ ...prev, [field]: next }));
    rejected.current = null;
    const cleared = new Set([`${key}.${field}`, key]);
    if ([...cleared].some((f) => issues[f])) {
      setIssues((all) => Object.fromEntries(Object.entries(all).filter(([f]) => !cleared.has(f))));
      setSummary((items) => items.filter((i) => !cleared.has(i.field)));
    }
  };

  const part = (
    key: 'guardian' | 'emergency' | 'extra',
    value: ContactEntry,
    setter: Dispatch<SetStateAction<ContactEntry>>,
    options: { lock?: boolean } = {},
  ) =>
    (
      [
        ['name', 'Full name'],
        ['relation', 'Relationship'],
        ['phone', 'Mobile number'],
      ] as const
    ).map(([field, label]) => {
      const id = `c-${key}-${field}`;
      const error = issues[`${key}.${field}`];
      const fixed = options.lock && field !== 'relation' ? true : false;
      const off =
        locked ||
        busy ||
        fixed ||
        (options.lock && field === 'relation' && Boolean(held?.relation));
      const input = (
        <input
          id={id}
          value={value[field]}
          onChange={(e) => edit(key, value, setter, field, e.target.value)}
          disabled={off}
          autoComplete="off"
          inputMode={field === 'phone' ? 'tel' : undefined}
          type={field === 'phone' ? 'tel' : 'text'}
          placeholder={field === 'phone' ? '98765 43210' : undefined}
          aria-required={key === 'extra' ? undefined : true}
          aria-invalid={error ? true : undefined}
          aria-describedby={describe(id, error)}
        />
      );
      return (
        <Field key={id} id={id} label={label} error={error}>
          {field === 'phone' ? (
            <div className="rp-ob-phone">
              <span className="rp-ob-phone__pre" aria-hidden="true">
                +91
              </span>
              {input}
            </div>
          ) : (
            input
          )}
          {field === 'relation' && !off ? (
            <div className="rp-ob-quick" role="group" aria-label="Quick pick a relationship">
              {RELATIONS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="rp-ob-quick__btn"
                  aria-pressed={value.relation === r}
                  onClick={() => edit(key, value, setter, 'relation', r)}
                >
                  {r}
                </button>
              ))}
            </div>
          ) : null}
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
    onFailure(null);
    setIssues({});
    setSummary([]);
    try {
      await api.saveContacts(data.state.version, payload);
      onSaveState('saved');
      rejected.current = null;
      await onSaved();
    } catch (error) {
      const err = asApiError(error);
      onSaveState(err.kind === 'badRequest' && err.issues.length ? 'review' : 'failed');
      if (err.kind === 'badRequest' && err.issues.length) {
        rejected.current = key;
        setIssues(issuesFrom(err));
        setSummary(summaryFrom(err));
        setToken((n) => n + 1);
      } else if (err.code === 'SECTION_VERIFIED') {
        onFailure('Your hostel has already verified these contacts.');
        await onRefresh().catch(() => undefined);
      } else {
        const outcome = describeSaveFailure(err);
        // A stale version: reload the saved place, keep what was typed here, and let the resident press Continue again.
        if (outcome.kind === 'stale') await onRefresh().catch(() => undefined);
        onFailure(outcome.message);
      }
    } finally {
      submitting.current = false;
      onBusy(false);
    }
  }

  const guardianIssue = Object.keys(issues).some(
    (f) => f === 'guardian' || f.startsWith('guardian.'),
  );
  const guardianOpen = guardianSectionOpen({
    minor,
    locked,
    hasSaved: Boolean(saved?.guardian),
    hasTyped: any(guardian),
    hasIssue: guardianIssue,
    userOpened: guardianAsked || same,
  });
  const extraIssue = Object.keys(issues).some((f) => f.startsWith('extra'));
  const extraOpen = extraAsked || any(extra) || extraIssue;
  return (
    <form id={CONTACTS_FORM} className="rp-ob-form" onSubmit={(e) => void submit(e)} noValidate>
      <ErrorSummary items={summary} token={token} />
      {locked ? (
        <Banner tone="info" role="status">
          Your hostel has verified these contacts. To change one, ask for a correction.
        </Banner>
      ) : (
        <p className="rp-ob-required">
          <span aria-hidden="true">*</span> Required, unless marked Optional.
        </p>
      )}
      {guardianOpen ? (
        <fieldset className="rp-ob-group" disabled={locked}>
          <legend>
            <span className="rp-ob-icon">
              <Icon name="users" />
            </span>
            Parent or guardian
            <span className={minor ? 'rp-tag rp-tag--req' : 'rp-tag'}>
              {minor ? 'Required' : 'Optional'}
            </span>
          </legend>
          <p className="rp-onboarding__note">
            {minor
              ? 'Because you’re under 18, your hostel needs a parent or guardian’s details.'
              : 'You’re an adult, so you don’t have to share this. Add it only if you’d like your hostel to have it.'}
          </p>
          {issues.guardian ? (
            <small id="c-guardian-group-err" className="rp-ob-field__err">
              <Icon name="alert" />
              <span>{issues.guardian}</span>
            </small>
          ) : null}
          {part('guardian', guardian, setGuardian)}
        </fieldset>
      ) : (
        <div className="rp-ob-fold">
          <button
            type="button"
            className="rp-acc__btn"
            id="c-guardian-open"
            aria-expanded="false"
            aria-controls="c-guardian-name"
            onClick={() => setGuardianAsked(true)}
          >
            <span className="rp-acc__icon">
              <Icon name="users" />
            </span>
            <span className="rp-acc__title">
              Add a parent or guardian
              <small>You’re an adult, so you don’t have to share this.</small>
            </span>
            <Icon name="down" className="rp-acc__chev" />
          </button>
        </div>
      )}
      <fieldset className="rp-ob-group" disabled={locked}>
        <legend>
          <span className="rp-ob-icon">
            <Icon name="phone" />
          </span>
          Emergency contact
          <span className="rp-tag rp-tag--req">Required</span>
        </legend>
        <label className="rp-ob-switch">
          <span>Same as my parent or guardian</span>
          <input
            id="c-same-as-guardian"
            type="checkbox"
            role="switch"
            checked={same}
            onChange={(e) => setSame(e.target.checked)}
            disabled={locked || busy}
          />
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
                <Icon name="alert" />
                <span>{issues.emergency}</span>
              </small>
            ) : null}
            {part('emergency', emergency, setEmergency, { lock: onFile })}
          </>
        )}
      </fieldset>
      {extraOpen ? (
        <fieldset className="rp-ob-group" disabled={locked}>
          <legend>
            <span className="rp-ob-icon">
              <Icon name="plus" />
            </span>
            Additional emergency contact
            <span className="rp-tag">Optional</span>
          </legend>
          {part('extra', extra, setExtra)}
        </fieldset>
      ) : locked ? null : (
        <div className="rp-ob-fold">
          <button
            type="button"
            className="rp-acc__btn"
            id="c-extra-open"
            aria-expanded="false"
            aria-controls="c-extra-name"
            onClick={() => setExtraAsked(true)}
          >
            <span className="rp-acc__icon">
              <Icon name="plus" />
            </span>
            <span className="rp-acc__title">
              Add another emergency contact
              <small>Optional</small>
            </span>
            <Icon name="down" className="rp-acc__chev" />
          </button>
        </div>
      )}
      {onFile || locked ? <CorrectionAsk section="CONTACTS" onAsked={onRefresh} /> : null}
      <p className="rp-onboarding__note rp-ob-privacy">
        <Icon name="lock" />
        <span>
          Contacts are used only to reach someone for you. Nook doesn’t message them or track where
          you go.
        </span>
      </p>
    </form>
  );
}
