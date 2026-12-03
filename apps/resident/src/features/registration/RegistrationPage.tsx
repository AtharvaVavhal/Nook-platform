import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import './registration.css';
import { api } from '../../api/index.js';
import type { Application } from '../../api/endpoints.js';
import { asApiError, type ApiError } from '../../api/errors.js';
import { useAuth } from '../../auth/AuthContext.js';
import {
  formatNational,
  isValidIndianMobile,
  sanitizeOtp,
  sanitizePhoneInput,
  toE164,
} from '../../lib/phone.js';
import { Banner } from '../../ui/Feedback.js';
import { Button } from '../../ui/Button.js';
import { Logo } from '../../ui/Logo.js';
import { HOSTEL_RULES, PRIVACY_NOTICE, RULES_VERSION } from './content.js';

interface FieldSpec {
  key: string;
  label: string;
  type?: 'text' | 'email' | 'date' | 'tel';
  optional?: boolean;
  options?: Array<[string, string]>;
  hint?: string;
}

const STEPS: Array<{ title: string; fields: FieldSpec[] }> = [
  {
    title: 'About you',
    fields: [
      { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' },
      { key: 'email', label: 'Email', type: 'email', optional: true },
      {
        key: 'dateOfBirth',
        label: 'Date of birth',
        type: 'date',
        hint: 'You must be 18 or older.',
      },
    ],
  },
  {
    title: 'Guardian and address',
    fields: [
      { key: 'guardianName', label: 'Guardian name' },
      { key: 'guardianRelation', label: 'Relation to you' },
      { key: 'guardianPhone', label: 'Guardian mobile', type: 'tel' },
      { key: 'emergencyPhone', label: 'Emergency mobile', type: 'tel' },
      { key: 'address', label: 'Permanent address' },
    ],
  },
  {
    title: 'Study or work',
    fields: [
      {
        key: 'occupation',
        label: 'You are a',
        options: [
          ['STUDENT', 'Student'],
          ['WORKING', 'Working professional'],
        ],
      },
      { key: 'institution', label: 'College or company' },
      { key: 'course', label: 'Course', optional: true },
      { key: 'year', label: 'Year', optional: true },
    ],
  },
  {
    title: 'Your stay',
    fields: [
      {
        key: 'existingRoom',
        label: 'Room you already live in',
        optional: true,
        hint: 'Only if you already stay here. The hostel confirms your room.',
      },
      { key: 'joiningDate', label: 'Joining date', type: 'date' },
    ],
  },
];
const TOTAL = STEPS.length + 1;

const CODES: Record<string, string> = {
  INVALID_OR_EXPIRED_CODE: 'That code is wrong or has expired. Request a new one if needed.',
  OTP_RATE_LIMITED: 'Too many attempts. Wait a little and try again.',
  REGISTRATION_BUSY: 'The hostel cannot send more codes today. Try again tomorrow.',
  INVALID_FIELD: 'Check the highlighted details. A value is not valid.',
  INCOMPLETE: 'Some required details are missing. Go back and fill them in.',
  STALE_VERSION: 'Your application changed elsewhere. Close and open it again.',
  NOT_EDITABLE: 'This application can no longer be changed.',
};
const describe = (error: ApiError) =>
  CODES[error.code ?? ''] ?? 'Something went wrong. Please try again.';

const STATE_TEXT = {
  INACTIVE: ['Your account is inactive', 'Please contact your hostel.'],
  OTHER_HOSTEL: ['This number belongs to another hostel', 'Please contact your hostel.'],
  CLOSED: ['Registration is closed', 'This hostel is not taking new registrations right now.'],
} as const;

type Screen =
  | { name: 'loading' }
  | { name: 'phone' }
  | { name: 'code' }
  | { name: 'message'; title: string; text: string }
  | { name: 'application'; application: Application };

export function RegistrationPage({
  hostelId,
  hostelName,
  onExit,
}: {
  hostelId: string;
  hostelName: string | null;
  onExit: () => void;
}) {
  const { refresh } = useAuth();
  const [screen, setScreen] = useState<Screen>({ name: 'loading' });
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const digits = sanitizePhoneInput(phone);

  // An application opened earlier in this browser is resumed without a new code.
  useEffect(() => {
    api
      .application()
      .then((application) => setScreen({ name: 'application', application }))
      .catch(() => setScreen({ name: 'phone' }));
  }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(describe(asApiError(failure)));
    } finally {
      setBusy(false);
    }
  }

  const sendCode = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      await api.joinCode(hostelId, toE164(digits));
      setCode('');
      setScreen({ name: 'code' });
    });
  };

  const checkCode = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { state } = await api.joinVerify(hostelId, toE164(digits), code);
      if (state === 'SIGNED_IN') {
        await refresh({ signIn: { phone: formatNational(digits) } });
      } else if (state === 'APPLICATION') {
        setScreen({ name: 'application', application: await api.application() });
      } else {
        const [title, text] = STATE_TEXT[state];
        setScreen({ name: 'message', title, text });
      }
    });
  };

  const leave = () => {
    if (screen.name === 'application') void api.endApplication().catch(() => undefined);
    onExit();
  };

  return (
    <div className="rp-join">
      <header className="rp-join__head">
        <Logo height={28} />
        {hostelName ? <p>{hostelName}</p> : null}
      </header>
      <main className="rp-join__card">
        {screen.name === 'loading' ? <p role="status">Loading…</p> : null}
        {error ? (
          <Banner tone="error" role="alert">
            {error}
          </Banner>
        ) : null}

        {screen.name === 'phone' ? (
          <form className="rp-form" onSubmit={sendCode} noValidate>
            <h1>Register</h1>
            <p>We will send a code to your WhatsApp number.</p>
            <label className="rp-join__field">
              <span>Mobile number (+91)</span>
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <Button
              type="submit"
              block
              loading={busy}
              loadingLabel="Requesting code…"
              disabled={!isValidIndianMobile(digits)}
            >
              Request code
            </Button>
          </form>
        ) : null}

        {screen.name === 'code' ? (
          <form className="rp-form" onSubmit={checkCode} noValidate>
            <h1>Enter your code</h1>
            <p>If a code arrives on +91 {formatNational(digits)}, enter it here.</p>
            <label className="rp-join__field">
              <span>6-digit code</span>
              <input
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(sanitizeOtp(e.target.value))}
              />
            </label>
            <Button
              type="submit"
              block
              loading={busy}
              loadingLabel="Checking…"
              disabled={code.length !== 6}
            >
              Verify
            </Button>
            <Button variant="ghost" size="small" onClick={() => setScreen({ name: 'phone' })}>
              Change phone number
            </Button>
          </form>
        ) : null}

        {screen.name === 'message' ? <Status title={screen.title}>{screen.text}</Status> : null}

        {screen.name === 'application' ? (
          <ApplicationView
            application={screen.application}
            busy={busy}
            run={run}
            onChange={(application) => setScreen({ name: 'application', application })}
          />
        ) : null}

        <Button variant="ghost" size="small" onClick={leave}>
          Back to sign in
        </Button>
      </main>
    </div>
  );
}

function Status({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status">
      <h1>{title}</h1>
      <p>{children}</p>
    </div>
  );
}

function ApplicationView({
  application,
  busy,
  run,
  onChange,
}: {
  application: Application;
  busy: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  onChange: (application: Application) => void;
}) {
  const [step, setStep] = useState(0);
  const [values, setValues] = useState<Record<string, string>>(application.details);
  const { status, note, hostelName } = application;

  if (status === 'APPROVED')
    return <Status title="You are approved">Go back and sign in with your mobile number.</Status>;
  if (status === 'REJECTED')
    return (
      <Status title="Application not accepted">
        {note} Please contact {hostelName}.
      </Status>
    );
  if (status === 'SUBMITTED' || status === 'UNDER_REVIEW')
    return application.inRecords ? (
      <Status title="Waiting for your hostel">
        You are already in the records of {hostelName}. They have been asked to give you access.
      </Status>
    ) : (
      <Status title={status === 'SUBMITTED' ? 'Application sent' : 'Under review'}>
        {hostelName} will review your details. Check back here later.
      </Status>
    );

  const set = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));
  const current = STEPS[step];
  const accepted = values.acceptedRules === RULES_VERSION;

  const next = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const keys = current ? current.fields.map((f) => f.key) : ['acceptedRules'];
      const details = Object.fromEntries(keys.map((k) => [k, values[k] ?? '']));
      const saved = await api.saveApplication(details, application.version);
      onChange(saved);
      if (current) setStep(step + 1);
      else onChange(await api.submitApplication(saved.version));
    });
  };

  const missing = current
    ? current.fields.some((f) => !f.optional && !values[f.key]?.trim())
    : !accepted;

  return (
    <form className="rp-form" onSubmit={next} noValidate>
      <p className="rp-join__step">
        Step {step + 1} of {TOTAL}
      </p>
      <progress max={TOTAL} value={step + 1} aria-hidden="true" />
      {status === 'CORRECTION_REQUIRED' && note ? (
        <Banner tone="warning" role="status">
          <strong>Please correct:</strong> {note}
        </Banner>
      ) : null}
      <h1>{current ? current.title : 'Review and submit'}</h1>

      {current ? (
        current.fields.map((f) => (
          <label key={f.key} className="rp-join__field">
            <span>
              {f.label}
              {f.optional ? ' (optional)' : ''}
            </span>
            {f.options ? (
              <select value={values[f.key] ?? ''} onChange={(e) => set(f.key, e.target.value)}>
                <option value="">Choose…</option>
                {f.options.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type={f.type ?? 'text'}
                value={values[f.key] ?? ''}
                onChange={(e) => set(f.key, e.target.value)}
              />
            )}
            {f.hint ? <small>{f.hint}</small> : null}
          </label>
        ))
      ) : (
        <>
          <dl className="rp-join__review">
            <dt>Mobile</dt>
            <dd>{application.phone}</dd>
            {STEPS.flatMap((s) => s.fields)
              .filter((f) => values[f.key])
              .map((f) => (
                <div key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>{f.options?.find(([v]) => v === values[f.key])?.[1] ?? values[f.key]}</dd>
                </div>
              ))}
          </dl>
          <details>
            <summary>Hostel rules</summary>
            <ul>
              {HOSTEL_RULES.map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
          </details>
          <details>
            <summary>Privacy notice</summary>
            {PRIVACY_NOTICE.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </details>
          <label className="rp-join__check">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => set('acceptedRules', e.target.checked ? RULES_VERSION : '')}
            />
            <span>I have read and accept the hostel rules and privacy notice.</span>
          </label>
        </>
      )}

      <Button type="submit" block loading={busy} loadingLabel="Saving…" disabled={missing}>
        {current ? 'Save and continue' : 'Submit application'}
      </Button>
      {step > 0 ? (
        <Button variant="ghost" size="small" onClick={() => setStep(step - 1)} disabled={busy}>
          Previous step
        </Button>
      ) : null}
    </form>
  );
}
