import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api/index.js';
import { asApiError, type ApiError } from '../../api/errors.js';
import type { Onboarding, OnboardingCommand } from '../../api/types.js';
import { useAuth, useProfile } from '../../auth/AuthContext.js';
import { formatDate, formatInr } from '../../lib/format.js';
import { Button } from '../../ui/Button.js';
import { Banner, ErrorState, SkeletonCard } from '../../ui/Feedback.js';
import { Icon } from '../../ui/Icon.js';
import { DefList } from '../../ui/Layout.js';
import { Logo } from '../../ui/Logo.js';
import {
  ONBOARDING_HOSTEL_RULES,
  ONBOARDING_NOTICE_VERSION as RULES_VERSION,
  ONBOARDING_PRIVACY_NOTICE,
  ONBOARDING_PRIVACY_NOTICE_REQUIRED,
} from '../registration/content.js';
import { Accordion } from './Accordion.js';
import { CONTACTS_FORM, ContactsScreen } from './ContactsScreen.js';
import { INFO_FORM, InformationScreen } from './InformationScreen.js';
import {
  BLOCKERS,
  knownBlockers,
  describeSaveFailure,
  photoBlocksFinishing,
  SAVE_LABEL,
  STEP_INFORMATION,
  STEP_RULES,
  welcomeTitle,
  type SaveState,
} from './onboardingFlow.js';
import type { useInstall } from './useInstall.js';
import './onboarding.css';

const STEPS = [
  'Welcome',
  'Your profile',
  'Your information',
  'Your contacts',
  'Your accommodation',
  'Your finances',
  'Rules & privacy',
  'Welcome home',
];
const LAST = STEPS.length - 1;
const RULES = 6;
const text = (value: string | null | undefined) => value?.trim() || 'Not recorded';
/** A missing amount stays "Not yet recorded". It is never shown as ₹0. */
const amount = (value: string | null) => (value === null ? 'Not yet recorded' : formatInr(value));

export function OnboardingWizard({ install }: { install: ReturnType<typeof useInstall> }) {
  const profile = useProfile();
  const { refresh, signOut } = useAuth();
  const [data, setData] = useState<Onboarding | null>(null);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  /** Where to go back to once what was missing has been supplied (the rules screen, after a photo or a saved form). */
  const [returnTo, setReturnTo] = useState<number | null>(null);
  const [review, setReview] = useState<'CONFIRMED' | 'REPORTED' | ''>('');
  const [issue, setIssue] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [guardianOk, setGuardianOk] = useState(false);
  const [installHelp, setInstallHelp] = useState(false);
  /** What the header's chip says: only ever what the server has confirmed (see SaveState). */
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [leaving, setLeaving] = useState(false);
  const [issueError, setIssueError] = useState<string | null>(null);
  const [open, setOpen] = useState({ rules: true, priv: true });
  const barRef = useRef<HTMLElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const issueRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError(null);
    api
      .onboarding(controller.signal)
      .then(async (saved) => {
        if (controller.signal.aborted) return;
        if (saved.state.completedAt) {
          await refresh();
          return;
        }
        setData(saved);
        setStep(saved.state.step);
        setReview(
          saved.state.profileReview === 'REPORTED'
            ? 'REPORTED'
            : saved.state.profileReview === 'CONFIRMED'
              ? 'CONFIRMED'
              : '',
        );
        setIssue(saved.state.profileIssue ?? '');
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setLoadError(asApiError(e));
      });
    return () => controller.abort();
  }, [attempt, refresh]);

  useEffect(() => {
    if (!data) return;
    document.title = `${STEPS[step]} · Nook`;
    heading.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }, [step, Boolean(data)]);

  async function save(command: OnboardingCommand) {
    if (inFlight.current || !data) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const state = await api.saveOnboarding(command);
      setSaveState('saved');
      setData({ ...data, state });
      setStep(state.step);
    } catch (failure) {
      const outcome = describeSaveFailure(asApiError(failure));
      // Finishing refused because something is missing is for the resident to review; anything else is a real failure to save.
      setSaveState(outcome.kind === 'incomplete' ? 'review' : 'failed');
      if (outcome.kind === 'incomplete') {
        // Finishing was refused for something specific: take the resident to the screen that fixes it, and back afterwards.
        setReturnTo(step === STEP_RULES ? STEP_RULES : null);
        setStep(outcome.step);
        setMessage(outcome.message);
      } else if (outcome.kind === 'stale') {
        try {
          const saved = await api.onboarding();
          if (saved.state.completedAt) {
            await refresh();
            return;
          }
          setData(saved);
          setStep(saved.state.step);
          setMessage(outcome.message);
        } catch {
          setMessage('We couldn’t reload your progress. Please try again when you’re connected.');
        }
      } else setMessage(outcome.message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function next() {
    if (!data) return;
    if (step === LAST) {
      if (inFlight.current) return;
      inFlight.current = true;
      setBusy(true);
      setMessage(null);
      window.location.hash = '#/';
      const result = await refresh();
      if (result.kind !== 'signedIn')
        setMessage('Please reconnect to open your dashboard. Your introduction is complete.');
      setBusy(false);
      inFlight.current = false;
      return;
    }
    if (step === 1) {
      if (!review) {
        setMessage('Confirm your details or tell us what needs correcting.');
        document.querySelector<HTMLInputElement>('input[name="profile-review"]')?.focus();
        return;
      }
      if (review === 'REPORTED' && (issue.trim().length < 3 || issue.trim().length > 1000)) {
        setIssueError('Tell your hostel what needs correcting in 3–1,000 characters.');
        issueRef.current?.focus();
        return;
      }
      await save({
        action: 'review-profile',
        version: data.state.version,
        review,
        ...(review === 'REPORTED' ? { issue: issue.trim() } : {}),
      });
      return;
    }
    if (step === RULES) {
      if (data.state.noticeVersion !== RULES_VERSION) return;
      if (!accepted) {
        setMessage('Please acknowledge the hostel rules and privacy notice to continue.');
        document.getElementById('onboarding-ack')?.focus();
        return;
      }
      if (data.information.minor && !guardianOk) {
        setMessage('A parent or guardian needs to be aware of these rules. Please tick the box.');
        document.getElementById('onboarding-guardian-ack')?.focus();
        return;
      }
      if (data.information.minor && !data.information.guardianAcknowledged) {
        try {
          await api.acknowledgeAsGuardian();
        } catch {
          setMessage('We couldn’t record the guardian acknowledgement. Please try again.');
          return;
        }
      }
      await save({
        action: 'complete',
        version: data.state.version,
        termsVersion: RULES_VERSION,
        privacyVersion: RULES_VERSION,
      });
      return;
    }
    if (step < data.state.step) {
      setStep(step + 1);
      setMessage(null);
      return;
    }
    await save({ action: 'advance', version: data.state.version, step: step + 1 });
  }

  /**
   * After a fix made on the way back from a refused finish: if nothing is missing now, return to where the resident was;
   * if something else still is, say what and where, instead of leaving them to find it.
   */
  function resumeAfterFix(saved: Onboarding): boolean {
    if (returnTo === null) return false;
    const [still] = knownBlockers(saved.information);
    if (still === undefined) {
      setStep(returnTo);
      setReturnTo(null);
      setMessage(null);
      return true;
    }
    setStep(BLOCKERS[still].step);
    setMessage(BLOCKERS[still].message);
    return true;
  }

  /** Reloads the saved information (and progress) after a form or photo change, staying on the same screen unless a photo was the last thing missing. */
  async function reloadInformation() {
    const saved = await api.onboarding();
    setData(saved);
    if (returnTo !== null && step === STEP_INFORMATION && !photoBlocksFinishing(saved.information))
      resumeAfterFix(saved);
  }

  /** After the information or contacts are saved, move on; re-saving an earlier screen just steps forward. */
  async function afterFormSave() {
    const saved = await api.onboarding();
    setData(saved);
    if (resumeAfterFix(saved)) return;
    setMessage(null);
    setStep((current) => Math.min(current + 1, LAST));
  }

  async function leave() {
    if (busy) return;
    setBusy(true);
    setLeaving(true);
    if (!(await signOut()))
      setMessage('We couldn’t sign you out. Please try again when you’re connected.');
    setLeaving(false);
    setBusy(false);
  }

  // Sticky bar and action area: keep browser focus-scrolling clear of both (WCAG 2.4.11 Focus Not Obscured).
  useLayoutEffect(() => {
    const root = document.documentElement;
    const measure = () => {
      root.style.setProperty('--ob-bar-h', `${barRef.current?.offsetHeight ?? 0}px`);
      root.style.setProperty('--ob-dock-h', `${dockRef.current?.offsetHeight ?? 0}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (barRef.current) observer.observe(barRef.current);
    if (dockRef.current) observer.observe(dockRef.current);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--ob-bar-h');
      root.style.removeProperty('--ob-dock-h');
    };
  }, [Boolean(data)]);

  function toggleAll() {
    const v = !(open.rules && open.priv);
    setOpen({ rules: v, priv: v });
  }

  const TITLES = [
    'Welcome to Nook.',
    'Review your profile.',
    'Complete your information.',
    'Parent, guardian and emergency contacts.',
    'Your accommodation.',
    'Financial information.',
    'Hostel rules and privacy notice.',
    welcomeTitle(profile.firstName),
  ];
  const title = TITLES[step] ?? `${STEPS[step]}.`;
  const sub = [
    `Hi ${profile.firstName || 'there'}. A few quick steps and your portal is ready.`,
    'Check the details your hostel has on file.',
    'Where you live and what you do.',
    'People your hostel can reach for you.',
    'Your place, as your hostel has recorded it.',
    'Your rent and deposit records.',
    'Please read these before you finish.',
    '',
  ][step];
  const noticeStale = data ? data.state.noticeVersion !== RULES_VERSION : false;
  const chip: SaveState = busy && step < LAST && !leaving ? 'saving' : saveState;
  const privacy =
    data?.information.photo.policy === 'REQUIRED'
      ? ONBOARDING_PRIVACY_NOTICE_REQUIRED
      : ONBOARDING_PRIVACY_NOTICE;
  const primaryLabel =
    step === 0
      ? 'Let’s get started'
      : step === RULES
        ? 'Acknowledge & finish'
        : step === LAST
          ? 'Go to my dashboard'
          : 'Continue';
  const primaryBlocked =
    step === RULES &&
    data !== null &&
    (!accepted || (data.information.minor && !guardianOk) || noticeStale);

  return (
    <div className="rp-onboarding">
      <a className="rp-skip" href="#onboarding-main">
        Skip to introduction
      </a>
      <header className="rp-ob-bar" ref={barRef}>
        <div className="rp-ob-bar__row">
          <Logo height={20} />
          <span className="rp-ob-bar__grow" />
          <span className="rp-ob-save" role="status" aria-live="polite" data-state={chip}>
            {chip === 'idle' ? null : (
              <>
                {chip === 'saving' ? (
                  <span className="rp-spinner" aria-hidden="true" />
                ) : (
                  <Icon name={chip === 'saved' ? 'check' : 'alert'} />
                )}
                {SAVE_LABEL[chip]}
              </>
            )}
          </span>
          <button
            type="button"
            className="rp-iconbtn rp-iconbtn--dark"
            onClick={() => void leave()}
            disabled={busy}
            title="Sign out. Your progress is kept."
          >
            <Icon name="logout" />
            <span className="rp-visually-hidden">Sign out</span>
          </button>
        </div>
        <div className="rp-ob-bar__step">
          <b>
            Step {step + 1} of {STEPS.length}
          </b>
          <span aria-hidden="true">·</span>
          <span>{STEPS[step]}</span>
        </div>
        <div
          className="rp-onboarding__progress"
          role="progressbar"
          aria-label="Introduction progress"
          aria-valuemin={1}
          aria-valuemax={STEPS.length}
          aria-valuenow={step + 1}
          aria-valuetext={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}
        >
          <ol className="rp-onboarding__tracks" aria-hidden="true">
            {STEPS.map((label, i) => (
              <li key={label} data-filled={i <= step} data-current={i === step} />
            ))}
          </ol>
        </div>
      </header>
      <main id="onboarding-main" className="rp-onboarding__main" tabIndex={-1}>
        {!data ? (
          loadError ? (
            <ErrorState error={loadError} onRetry={() => setAttempt((n) => n + 1)} />
          ) : (
            <SkeletonCard lines={5} label="Loading your introduction" />
          )
        ) : (
          <section className="rp-onboarding__screen" key={step} aria-labelledby="onboarding-title">
            {step === LAST ? (
              <div className="rp-ob-done">
                <div className="rp-ob-done__burst" aria-hidden="true">
                  <span className="rp-ob-done__halo" />
                  <svg viewBox="0 0 112 112" fill="none">
                    <circle className="rp-ob-done__disc" cx="56" cy="56" r="48" />
                    <circle
                      className="rp-ob-done__ring"
                      cx="56"
                      cy="56"
                      r="48"
                      transform="rotate(-90 56 56)"
                    />
                    <path className="rp-ob-done__check" d="M36 58l15 15 26-30" />
                  </svg>
                </div>
                <h1 ref={heading} id="onboarding-title" tabIndex={-1}>
                  {title}
                </h1>
              </div>
            ) : (
              <>
                <h1 ref={heading} id="onboarding-title" tabIndex={-1}>
                  {title}
                </h1>
                <p className="rp-onboarding__lead">{sub}</p>
              </>
            )}
            <div className="rp-onboarding__content">
              {step === 0 ? (
                <>
                  <div className="rp-onboarding__welcome">
                    <span className="rp-onboarding__small-label">YOU’RE STAYING WITH</span>
                    <strong>{data.hostelName}</strong>
                    <p>
                      Your hostel has already added your details. There’s no need to register again.
                    </p>
                  </div>
                  <ul className="rp-onboarding__checklist">
                    {(
                      [
                        ['user', 'Review your profile and accommodation'],
                        ['receipt', 'See your recorded rent and deposit'],
                        ['home', 'Get to know your resident portal'],
                      ] as const
                    ).map(([icon, item]) => (
                      <li key={item}>
                        <span className="rp-ob-icon">
                          <Icon name={icon} />
                        </span>
                        {item}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              {step === 1 ? (
                <>
                  <div className="rp-onboarding__record">
                    <DefList
                      rows={[
                        {
                          label: 'Full name',
                          value: text(`${data.profile.firstName} ${data.profile.lastName}`),
                        },
                        { label: 'Sign-in mobile', value: text(data.profile.phone) },
                        { label: 'Email', value: text(data.profile.email) },
                        {
                          label: 'Date of birth',
                          value: data.profile.dateOfBirth
                            ? formatDate(data.profile.dateOfBirth)
                            : 'Not recorded',
                        },
                        { label: 'Gender', value: text(data.profile.gender) },
                        {
                          label: 'Emergency contact',
                          value: text(data.profile.emergencyContactName),
                        },
                        {
                          label: 'Emergency mobile',
                          value: text(data.profile.emergencyContactPhone),
                        },
                      ]}
                    />
                  </div>
                  <fieldset className="rp-onboarding__review">
                    <legend>Do these details look right?</legend>
                    <label>
                      <input
                        type="radio"
                        name="profile-review"
                        value="CONFIRMED"
                        checked={review === 'CONFIRMED'}
                        onChange={() => {
                          setReview('CONFIRMED');
                          setMessage(null);
                        }}
                        disabled={busy}
                      />
                      <span>These details are correct</span>
                    </label>
                    <label>
                      <input
                        type="radio"
                        name="profile-review"
                        value="REPORTED"
                        checked={review === 'REPORTED'}
                        onChange={() => {
                          setReview('REPORTED');
                          setMessage(null);
                        }}
                        disabled={busy}
                      />
                      <span>Something needs correcting</span>
                    </label>
                    {review === 'REPORTED' ? (
                      <div className="rp-ob-field" data-invalid={issueError ? true : undefined}>
                        <label htmlFor="profile-issue">
                          <span>
                            What should your hostel check?
                            <span className="rp-ob-field__star" aria-hidden="true">
                              *
                            </span>
                          </span>
                          <span className="rp-ob-field__opt">{issue.length}/1000</span>
                        </label>
                        <textarea
                          id="profile-issue"
                          ref={issueRef}
                          value={issue}
                          maxLength={1000}
                          rows={3}
                          onChange={(e) => {
                            setIssue(e.target.value);
                            setIssueError(null);
                          }}
                          aria-required="true"
                          aria-invalid={issueError ? true : undefined}
                          aria-describedby={issueError ? 'profile-issue-err' : 'profile-issue-help'}
                          disabled={busy}
                        />
                        {issueError ? (
                          <small id="profile-issue-err" className="rp-ob-field__err" role="alert">
                            <Icon name="alert" />
                            <span>{issueError}</span>
                          </small>
                        ) : (
                          <small id="profile-issue-help">
                            Your hostel can review this in your resident profile. Your records stay
                            unchanged, and you can continue.
                          </small>
                        )}
                      </div>
                    ) : null}
                  </fieldset>
                </>
              ) : null}
              {step === 2 ? (
                <InformationScreen
                  data={data}
                  busy={busy}
                  onBusy={setBusy}
                  onSaved={afterFormSave}
                  onRefresh={reloadInformation}
                  onSaveState={setSaveState}
                  onFailure={setMessage}
                />
              ) : null}
              {step === 3 ? (
                <ContactsScreen
                  data={data}
                  busy={busy}
                  onBusy={setBusy}
                  onSaved={afterFormSave}
                  onRefresh={reloadInformation}
                  onSaveState={setSaveState}
                  onFailure={setMessage}
                />
              ) : null}
              {step === 4 ? (
                <>
                  {data.accommodation ? (
                    <div className="rp-onboarding__card">
                      <div className="rp-onboarding__property">
                        <span className="rp-ob-icon">
                          <Icon name="building" />
                        </span>
                        <div>
                          <span className="rp-onboarding__small-label">YOUR PROPERTY</span>
                          <strong>{data.accommodation.property}</strong>
                        </div>
                      </div>
                      <div className="rp-onboarding__location">
                        {[
                          ['Floor', data.accommodation.floor],
                          ['Room', data.accommodation.room],
                          ['Bed', data.accommodation.bed],
                        ].map(([label, value]) => (
                          <div key={label}>
                            <span>{label}</span>
                            <strong>{text(value)}</strong>
                          </div>
                        ))}
                      </div>
                      <DefList
                        rows={[
                          {
                            label: 'Original joining date',
                            value: formatDate(data.accommodation.joiningDate),
                          },
                        ]}
                      />
                    </div>
                  ) : (
                    <Banner tone="info">
                      Your accommodation details are not ready yet. Ask your hostel to confirm your
                      stay. You can still finish this introduction.
                    </Banner>
                  )}
                  <p className="rp-onboarding__note">
                    <Icon name="lock" />
                    Accommodation is managed by your hostel. Contact them if anything needs
                    correcting.
                  </p>
                </>
              ) : null}
              {step === 5 ? (
                <>
                  <div className="rp-onboarding__card">
                    <div className="rp-onboarding__rent">
                      <span>Agreed monthly rent</span>
                      <strong>{amount(data.finances.monthlyRent)}</strong>
                      <p>
                        {data.finances.nextDueDate
                          ? `Recorded rent due date · ${formatDate(data.finances.nextDueDate)}`
                          : 'Rent due date · Not yet recorded'}
                      </p>
                    </div>
                    <DefList
                      rows={[
                        {
                          label: 'Required security deposit',
                          value: amount(data.finances.requiredDeposit),
                        },
                        {
                          label: 'Previously collected deposit',
                          value: amount(data.finances.previouslyCollectedDeposit),
                        },
                        {
                          label: 'Recorded outstanding rent',
                          value: amount(data.finances.outstandingRent),
                        },
                      ]}
                    />
                  </div>
                  {data.finances.depositUnderReview ? (
                    <Banner tone="warning">
                      Your deposit records need review by your hostel. The collected amount is
                      awaiting confirmation.
                    </Banner>
                  ) : null}
                  <Banner tone="info">
                    {data.finances.outstandingScope === 'ISSUED_INVOICES'
                      ? 'Outstanding rent reflects issued Nook invoices. Any earlier dues outside Nook still need confirmation from your hostel.'
                      : 'Your hostel has not recorded rent invoices yet. This does not mean there are no outstanding dues.'}
                  </Banner>
                  <p className="rp-onboarding__note">
                    Figures reflect your hostel’s records as of {formatDate(data.finances.asOf)}.
                    Missing amounts are not treated as zero. Your hostel can confirm or correct
                    these records.
                  </p>
                </>
              ) : null}
              {step === RULES ? (
                <>
                  {photoBlocksFinishing(data.information) ? (
                    <Banner tone="warning" role="status">
                      <span>Your hostel needs a photo of you before you can finish. </span>
                      <button
                        type="button"
                        className="rp-ob-link"
                        onClick={() => {
                          setReturnTo(STEP_RULES);
                          setStep(STEP_INFORMATION);
                          setMessage(BLOCKERS.photo.message);
                        }}
                      >
                        Add my photo
                      </button>
                    </Banner>
                  ) : null}
                  <div className="rp-ob-version">
                    <span className="rp-tag">
                      <Icon name="file" />
                      Version {RULES_VERSION}
                    </span>
                    <button type="button" className="rp-ob-link" onClick={toggleAll}>
                      {open.rules && open.priv ? 'Collapse all' : 'Expand all'}
                    </button>
                  </div>
                  <Accordion
                    id="onboarding-rules"
                    className="rp-onboarding__terms"
                    icon="file"
                    title="Hostel rules"
                    sub={`${ONBOARDING_HOSTEL_RULES.length} rules`}
                    open={open.rules}
                    onToggle={() => setOpen((o) => ({ ...o, rules: !o.rules }))}
                  >
                    <ol className="rp-ob-numbered">
                      {ONBOARDING_HOSTEL_RULES.map((rule, i) => (
                        <li key={rule}>
                          <span className="rp-ob-numbered__n" aria-hidden="true">
                            {i + 1}
                          </span>
                          <span>{rule}</span>
                        </li>
                      ))}
                    </ol>
                  </Accordion>
                  <Accordion
                    id="onboarding-privacy"
                    className="rp-onboarding__terms"
                    icon="shield"
                    title="Privacy notice"
                    sub={`${privacy.length} points`}
                    open={open.priv}
                    onToggle={() => setOpen((o) => ({ ...o, priv: !o.priv }))}
                  >
                    <ol className="rp-ob-numbered">
                      {privacy.map((notice, i) => (
                        <li key={notice}>
                          <span className="rp-ob-numbered__n" aria-hidden="true">
                            {i + 1}
                          </span>
                          <span>{notice}</span>
                        </li>
                      ))}
                    </ol>
                  </Accordion>
                  <label className="rp-onboarding__consent">
                    <input
                      id="onboarding-ack"
                      type="checkbox"
                      checked={accepted}
                      onChange={(e) => {
                        setAccepted(e.target.checked);
                        setMessage(null);
                      }}
                      disabled={busy}
                    />
                    <span>I have read and acknowledge the hostel rules and privacy notice.</span>
                  </label>
                  {data.information.minor ? (
                    <label className="rp-onboarding__consent">
                      <input
                        id="onboarding-guardian-ack"
                        type="checkbox"
                        checked={guardianOk}
                        onChange={(e) => {
                          setGuardianOk(e.target.checked);
                          setMessage(null);
                        }}
                        disabled={busy}
                      />
                      <span>
                        My parent or guardian has been told about these rules and this privacy
                        notice.
                      </span>
                    </label>
                  ) : null}
                  <p className="rp-onboarding__note">
                    This acknowledgement is recorded with the notice version and date. It is not a
                    hostel agreement or KYC verification.
                  </p>
                </>
              ) : null}
              {step === LAST ? (
                <>
                  <p className="rp-onboarding__lead rp-ob-done__lead">
                    Your introduction is complete. Find your stay details, rent invoices, deposit
                    records and payment history in one place.
                  </p>
                  <p className="rp-ob-done__chip">
                    <Icon name="building" />
                    <span>
                      {[
                        data.hostelName,
                        data.accommodation?.room ? `Room ${data.accommodation.room}` : null,
                        data.accommodation?.bed ? `Bed ${data.accommodation.bed}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </p>
                  {data.state.profileReview === 'REPORTED' ? (
                    <Banner tone="info" role="status">
                      Your correction request is saved for your hostel to review. Your recorded
                      details have not been changed.
                    </Banner>
                  ) : null}
                  {!install.installed ? (
                    <div className="rp-onboarding__install">
                      <span className="rp-ob-icon">
                        <Icon name="phone" />
                      </span>
                      <div>
                        <strong>Keep Nook close.</strong>
                        <p>Add your portal to your home screen for easy access.</p>
                        {install.available ? (
                          <Button
                            variant="secondary"
                            size="small"
                            loading={install.busy}
                            loadingLabel="Opening…"
                            onClick={() => void install.install().catch(() => setInstallHelp(true))}
                          >
                            Add to home screen
                          </Button>
                        ) : (
                          <details>
                            <summary>How to add Nook</summary>
                            <p>
                              Use your browser’s menu and choose “Install app” or “Add to Home
                              Screen”. In Safari on iPhone, use Share, then “Add to Home Screen”.
                            </p>
                          </details>
                        )}
                        {installHelp ? (
                          <p role="status">
                            Use your browser’s menu to add Nook to your home screen.
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : (
                    <p className="rp-onboarding__note">
                      <Icon name="check" />
                      Nook is already on your home screen.
                    </p>
                  )}
                  <p className="rp-onboarding__note">
                    Your hostel continues to manage verification and admissions.
                  </p>
                  <p className="rp-ob-forge">A product of FORGE Technologies</p>
                </>
              ) : null}
            </div>
          </section>
        )}
      </main>
      {data ? (
        <div className="rp-onboarding__dock" ref={dockRef}>
          {message || (step === RULES && noticeStale) ? (
            <div className="rp-onboarding__alerts">
              {step === RULES && noticeStale ? (
                <Banner tone="warning" role="alert">
                  <span>
                    The published notice has changed. Reload the portal to read the current version
                    before acknowledging it.{' '}
                  </span>
                  <button
                    type="button"
                    className="rp-ob-link"
                    onClick={() => window.location.reload()}
                  >
                    Reload
                  </button>
                </Banner>
              ) : null}
              {message ? (
                <Banner tone="warning" role="alert">
                  {message}
                </Banner>
              ) : null}
            </div>
          ) : null}
          <footer className="rp-onboarding__actions">
            {step > 0 && step < LAST ? (
              <Button
                variant="ghost"
                aria-label={`Back to ${STEPS[step - 1]}`}
                onClick={() => {
                  setStep(step - 1);
                  setMessage(null);
                }}
                disabled={busy}
              >
                <Icon name="back" />
              </Button>
            ) : null}
            <Button
              {...(step === 2 || step === 3
                ? { type: 'submit' as const, form: step === 2 ? INFO_FORM : CONTACTS_FORM }
                : { onClick: () => void next() })}
              loading={busy && !leaving}
              loadingLabel={step === LAST ? 'Opening dashboard…' : 'Saving…'}
              {...(primaryBlocked ? { 'aria-disabled': true as const } : {})}
            >
              {primaryLabel}
            </Button>
          </footer>
        </div>
      ) : null}
    </div>
  );
}
