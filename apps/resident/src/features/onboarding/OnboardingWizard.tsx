import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/index.js';
import { asApiError, type ApiError } from '../../api/errors.js';
import type { Onboarding, OnboardingCommand } from '../../api/types.js';
import { useAuth, useProfile } from '../../auth/AuthContext.js';
import { formatDate, formatInr } from '../../lib/format.js';
import { Button } from '../../ui/Button.js';
import { Banner, ErrorState, SkeletonCard } from '../../ui/Feedback.js';
import { Icon, type IconName } from '../../ui/Icon.js';
import { DefList } from '../../ui/Layout.js';
import { Logo } from '../../ui/Logo.js';
import {
  ONBOARDING_HOSTEL_RULES,
  ONBOARDING_NOTICE_VERSION as RULES_VERSION,
  ONBOARDING_PRIVACY_NOTICE,
  ONBOARDING_PRIVACY_NOTICE_REQUIRED,
} from '../registration/content.js';
import { CONTACTS_FORM, ContactsScreen } from './ContactsScreen.js';
import { INFO_FORM, InformationScreen } from './InformationScreen.js';
import {
  BLOCKERS,
  knownBlockers,
  describeSaveFailure,
  photoBlocksFinishing,
  STEP_INFORMATION,
  STEP_RULES,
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
const ICONS: IconName[] = [
  'home',
  'user',
  'building',
  'phone',
  'bed',
  'receipt',
  'shield',
  'check',
];
const LAST = STEPS.length - 1;
const RULES = 6;
const text = (value: string | null | undefined) => value?.trim() || 'Not recorded';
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
      setData({ ...data, state });
      setStep(state.step);
    } catch (failure) {
      const outcome = describeSaveFailure(asApiError(failure));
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
        return;
      }
      if (review === 'REPORTED' && (issue.trim().length < 3 || issue.trim().length > 1000)) {
        setMessage('Tell your hostel what needs correcting in 3–1,000 characters.');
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
      if (!accepted) {
        setMessage('Please acknowledge the hostel rules and privacy notice to continue.');
        return;
      }
      if (data.information.minor && !guardianOk) {
        setMessage('A parent or guardian needs to be aware of these rules. Please tick the box.');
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
    if (!(await signOut()))
      setMessage('We couldn’t sign you out. Please try again when you’re connected.');
    setBusy(false);
  }

  const TITLES = [
    'Welcome to Nook.',
    'Review your profile.',
    'Complete your information.',
    'Parent, guardian and emergency contacts.',
    'Your accommodation.',
    'Financial information.',
    'Hostel rules and privacy notice.',
    'Welcome home.',
  ];
  const title = TITLES[step] ?? `${STEPS[step]}.`;
  const sub = [
    `Hi ${profile.firstName || 'there'}. Let’s get you settled into your resident portal.`,
    'A quick check of the details your hostel has on file.',
    'Where you live and what you do, so your hostel knows you well.',
    'People your hostel can reach if it ever needs to.',
    'Your place, just as your hostel has recorded it.',
    'A clear view of your rent and deposit records.',
    'A moment for the things that keep everyone informed.',
    'You’re all set. Your stay is now a little easier to keep track of.',
  ][step];

  return (
    <div className="rp-onboarding">
      <a className="rp-skip" href="#onboarding-main">
        Skip to introduction
      </a>
      <aside className="rp-onboarding__brand">
        <Logo height={32} />
        <div className="rp-onboarding__brand-story">
          <span className="rp-onboarding__eyebrow">YOUR SPACE. YOUR NOOK.</span>
          <h2>
            A little closer
            <br />
            to home.
          </h2>
          <p>
            Your stay, made simple.
            <br />A few details, then you’re in.
          </p>
          <div className="rp-onboarding__door" aria-hidden="true">
            <span />
            <Icon name="home" />
          </div>
        </div>
        <div className="rp-onboarding__hostel">
          <Icon name="building" />
          <span>{data?.hostelName ?? profile.organizationName}</span>
        </div>
      </aside>
      <div className="rp-onboarding__body">
        <header className="rp-onboarding__top">
          <span>Resident welcome</span>
          <Button variant="ghost" size="small" onClick={() => void leave()} disabled={busy}>
            Sign out
          </Button>
        </header>
        <main id="onboarding-main" className="rp-onboarding__main" tabIndex={-1}>
          {!data ? (
            loadError ? (
              <ErrorState error={loadError} onRetry={() => setAttempt((n) => n + 1)} />
            ) : (
              <SkeletonCard lines={5} label="Loading your introduction" />
            )
          ) : (
            <>
              <div
                className="rp-onboarding__progress"
                role="progressbar"
                aria-label="Introduction progress"
                aria-valuemin={1}
                aria-valuemax={8}
                aria-valuenow={step + 1}
                aria-valuetext={`Step ${step + 1} of 8: ${STEPS[step]}`}
              >
                <div className="rp-onboarding__tracks" aria-hidden="true">
                  {STEPS.map((label, i) => (
                    <span key={label} data-filled={i <= step} />
                  ))}
                </div>
                <span>
                  {String(step + 1).padStart(2, '0')} / 08
                  <span className="rp-onboarding__saved">
                    <Icon name="lock" />
                    Progress saved securely
                  </span>
                </span>
              </div>
              <section
                className="rp-onboarding__screen"
                key={step}
                aria-labelledby="onboarding-title"
              >
                <div className="rp-onboarding__symbol" aria-hidden="true">
                  <Icon name={ICONS[step]!} />
                </div>
                <h1 ref={heading} id="onboarding-title" tabIndex={-1}>
                  {title}
                </h1>
                <p className="rp-onboarding__lead">{sub}</p>
                <div className="rp-onboarding__content">
                  {step === 0 ? (
                    <>
                      <div className="rp-onboarding__welcome">
                        <span className="rp-onboarding__small-label">YOU’RE STAYING WITH</span>
                        <strong>{data.hostelName}</strong>
                        <p>
                          Your hostel has already added your details. There’s no need to register
                          again.
                        </p>
                      </div>
                      <ul className="rp-onboarding__checklist">
                        {[
                          'Review your profile and accommodation',
                          'See your recorded rent and deposit',
                          'Get to know your resident portal',
                        ].map((item) => (
                          <li key={item}>
                            <Icon name="check" />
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
                            onChange={() => setReview('CONFIRMED')}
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
                            onChange={() => setReview('REPORTED')}
                            disabled={busy}
                          />
                          <span>Something needs correcting</span>
                        </label>
                        {review === 'REPORTED' ? (
                          <div className="rp-field">
                            <label className="rp-field__label" htmlFor="profile-issue">
                              What should your hostel check?
                            </label>
                            <textarea
                              id="profile-issue"
                              ref={issueRef}
                              value={issue}
                              maxLength={1000}
                              rows={3}
                              onChange={(e) => setIssue(e.target.value)}
                              aria-describedby="profile-issue-help"
                              disabled={busy}
                            />
                            <p id="profile-issue-help" className="rp-field__hint">
                              Your hostel can review this in your resident profile. Your records
                              stay unchanged, and you can continue.
                            </p>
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
                    />
                  ) : null}
                  {step === 3 ? (
                    <ContactsScreen
                      data={data}
                      busy={busy}
                      onBusy={setBusy}
                      onSaved={afterFormSave}
                      onRefresh={reloadInformation}
                    />
                  ) : null}
                  {step === 4 ? (
                    <>
                      {data.accommodation ? (
                        <>
                          <div className="rp-onboarding__property">
                            <Icon name="building" />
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
                          <div className="rp-onboarding__record">
                            <DefList
                              rows={[
                                {
                                  label: 'Original joining date',
                                  value: formatDate(data.accommodation.joiningDate),
                                },
                              ]}
                            />
                          </div>
                        </>
                      ) : (
                        <Banner tone="info">
                          Your accommodation details are not ready yet. Ask your hostel to confirm
                          your stay. You can still finish this introduction.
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
                      <div className="rp-onboarding__rent">
                        <span>Agreed monthly rent</span>
                        <strong>{amount(data.finances.monthlyRent)}</strong>
                        <p>
                          {data.finances.nextDueDate
                            ? `Recorded rent due date · ${formatDate(data.finances.nextDueDate)}`
                            : 'Rent due date · Not yet recorded'}
                        </p>
                      </div>
                      <div className="rp-onboarding__record">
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
                        Figures reflect your hostel’s records as of {formatDate(data.finances.asOf)}
                        . Missing amounts are not treated as zero. Your hostel can confirm or
                        correct these records.
                      </p>
                    </>
                  ) : null}
                  {step === RULES ? (
                    <>
                      {data.state.noticeVersion !== RULES_VERSION ? (
                        <Banner tone="warning" role="alert">
                          The published notice has changed. Reload the portal to read the current
                          version before acknowledging it.
                        </Banner>
                      ) : null}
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
                      <p className="rp-onboarding__note">
                        Your hostel’s published rules and privacy notice · Version {RULES_VERSION}
                      </p>
                      <details className="rp-onboarding__terms" open>
                        <summary>Hostel rules</summary>
                        <ol>
                          {ONBOARDING_HOSTEL_RULES.map((rule) => (
                            <li key={rule}>{rule}</li>
                          ))}
                        </ol>
                      </details>
                      <details className="rp-onboarding__terms" open>
                        <summary>Privacy notice</summary>
                        <div>
                          {(data.information.photo.policy === 'REQUIRED'
                            ? ONBOARDING_PRIVACY_NOTICE_REQUIRED
                            : ONBOARDING_PRIVACY_NOTICE
                          ).map((notice) => (
                            <p key={notice}>{notice}</p>
                          ))}
                        </div>
                      </details>
                      <label className="rp-onboarding__consent">
                        <input
                          type="checkbox"
                          checked={accepted}
                          onChange={(e) => setAccepted(e.target.checked)}
                          disabled={busy}
                        />
                        <span>
                          I have read and acknowledge the hostel rules and privacy notice.
                        </span>
                      </label>
                      {data.information.minor ? (
                        <label className="rp-onboarding__consent">
                          <input
                            type="checkbox"
                            checked={guardianOk}
                            onChange={(e) => setGuardianOk(e.target.checked)}
                            disabled={busy}
                          />
                          <span>
                            My parent or guardian has been told about these rules and this privacy
                            notice.
                          </span>
                        </label>
                      ) : null}
                      <p className="rp-onboarding__note">
                        This acknowledgement is recorded with the notice version and date. It is not
                        a hostel agreement or KYC verification.
                      </p>
                    </>
                  ) : null}
                  {step === LAST ? (
                    <>
                      <div className="rp-onboarding__welcome">
                        <span className="rp-onboarding__small-label">
                          YOUR INTRODUCTION IS COMPLETE
                        </span>
                        <strong>{data.hostelName}</strong>
                        <p>
                          Find your stay details, rent invoices, deposit records and payment history
                          in one place.
                        </p>
                      </div>
                      {data.state.profileReview === 'REPORTED' ? (
                        <Banner tone="info" role="status">
                          Your correction request is saved for your hostel to review. Your recorded
                          details have not been changed.
                        </Banner>
                      ) : null}
                      {!install.installed ? (
                        <div className="rp-onboarding__install">
                          <Icon name="phone" />
                          <div>
                            <strong>Keep Nook close.</strong>
                            <p>Add your portal to your home screen for easy access.</p>
                            {install.available ? (
                              <Button
                                variant="secondary"
                                size="small"
                                loading={install.busy}
                                loadingLabel="Opening…"
                                onClick={() =>
                                  void install.install().catch(() => setInstallHelp(true))
                                }
                              >
                                Add to home screen
                              </Button>
                            ) : (
                              <details>
                                <summary>How to add Nook</summary>
                                <p>
                                  Use your browser’s menu and choose “Install app” or “Add to Home
                                  Screen”. In Safari on iPhone, use Share, then “Add to Home
                                  Screen”.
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
                    </>
                  ) : null}
                </div>
              </section>
              {message ? (
                <Banner tone="warning" role="alert">
                  {message}
                </Banner>
              ) : null}
              <footer className="rp-onboarding__actions">
                {step > 0 && step < LAST ? (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setStep(step - 1);
                      setMessage(null);
                    }}
                    disabled={busy}
                  >
                    <Icon name="back" />
                    Back
                  </Button>
                ) : (
                  <span />
                )}
                <Button
                  {...(step === 2 || step === 3
                    ? { type: 'submit' as const, form: step === 2 ? INFO_FORM : CONTACTS_FORM }
                    : { onClick: () => void next() })}
                  loading={busy}
                  loadingLabel={step === LAST ? 'Opening dashboard…' : 'Saving…'}
                  disabled={
                    step === RULES &&
                    (!accepted ||
                      (data.information.minor && !guardianOk) ||
                      data.state.noticeVersion !== RULES_VERSION)
                  }
                >
                  {step === 0
                    ? 'Let’s get started'
                    : step === RULES
                      ? 'Acknowledge & finish'
                      : step === LAST
                        ? 'Go to my dashboard'
                        : 'Continue'}
                  <Icon name="chevron" />
                </Button>
              </footer>
              <p className="rp-onboarding__footnote">
                {step === LAST
                  ? 'Your portal is ready. Your hostel continues to manage verification and admissions.'
                  : 'You can sign out and pick up from your saved step.'}
              </p>
              <footer className="rp-onboarding__powered">
                <strong>Powered by Nook</strong>
                <span>Your hostel, simplified.</span>
                <span>A product of FORGE Technologies</span>
              </footer>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
