import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { qrModules } from '../../web/src/admin/portalQr';
import { api, ApiError, post } from './api';
import { AuthLayout } from './layout';
import { withStepUp } from './logic';

export interface Me {
  email: string;
  displayName: string;
  passwordChangeRequired: boolean;
  /** Whether the API has customer management switched on (V2.5b). */
  management: boolean;
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong.';

/** Runs one form action at a time and keeps its error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setLimited(false);
    try {
      await action();
    } catch (failure) {
      setError(messageOf(failure));
      setLimited(failure instanceof ApiError && failure.code === 'RATE_LIMITED');
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    error,
    limited,
    submit: (action: () => Promise<void>) => (event: FormEvent) => {
      event.preventDefault();
      void run(action);
    },
    run,
  };
}

export function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  autoComplete?: string;
  inputMode?: 'numeric' | 'email' | undefined;
}) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const secret = props.type === 'password';
  const input = (
    <input
      id={id}
      required
      type={secret && shown ? 'text' : (props.type ?? 'text')}
      autoComplete={props.autoComplete}
      autoCapitalize="none"
      spellCheck={false}
      inputMode={props.inputMode}
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
  return (
    <div className="auth-field">
      <label htmlFor={id}>{props.label}</label>
      {secret ? (
        <span className="auth-password">
          {input}
          <button
            type="button"
            className="auth-toggle"
            aria-controls={id}
            aria-label={`${shown ? 'Hide' : 'Show'} ${props.label.toLowerCase()}`}
            onClick={() => setShown((v) => !v)}
          >
            {shown ? 'Hide' : 'Show'}
          </button>
        </span>
      ) : (
        input
      )}
    </div>
  );
}

export function FormError({ error, limited }: { error: string | null; limited?: boolean }) {
  if (!error) return null;
  return limited ? (
    <div className="auth-notice" role="alert">
      <strong>Sign-in paused</strong>
      <span>{error}</span>
    </div>
  ) : (
    <p className="auth-form-error" role="alert">
      {error}
    </p>
  );
}

export function Card({
  title,
  lede,
  error,
  limited,
  notice,
  children,
}: {
  title: string;
  lede: string;
  error?: string | null;
  limited?: boolean;
  notice?: string | null;
  children?: ReactNode;
}) {
  return (
    <AuthLayout>
      <h1>{title}</h1>
      <p className="auth-lede">{lede}</p>
      {notice && !error ? (
        <p className="auth-notice" role="status">
          {notice}
        </p>
      ) : null}
      <FormError error={error ?? null} limited={limited ?? false} />
      {children}
    </AuthLayout>
  );
}

function Submit({ busy, children }: { busy: boolean; children: string }) {
  return (
    <button type="submit" className="primary-button auth-submit" disabled={busy} aria-busy={busy}>
      {busy ? 'Please wait…' : children}
    </button>
  );
}

const SESSION_ENDED = 'Your session ended. Sign in again.';

export function SignIn({
  onPassword,
  expired = false,
}: {
  onPassword: (next: 'enroll' | 'verify') => void;
  expired?: boolean;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const action = useAction();
  return (
    <Card
      title="Sign in"
      lede="For Nook administrators only."
      notice={expired ? SESSION_ENDED : null}
      error={action.error}
      limited={action.limited}
    >
      <form
        onSubmit={action.submit(async () => {
          const result = await post<{ next: 'enroll' | 'verify' }>('/auth/login', {
            email,
            password,
          });
          onPassword(result.next);
        })}
      >
        <Field
          label="Email address"
          type="email"
          autoComplete="username"
          value={email}
          onChange={setEmail}
        />
        <Field
          label="Password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={setPassword}
        />
        <Submit busy={action.busy}>Continue</Submit>
      </form>
    </Card>
  );
}

export function Qr({ text }: { text: string }) {
  const modules = qrModules(text);
  const side = modules.length + 8;
  return (
    <svg
      className="admin-qr"
      viewBox={`0 0 ${side} ${side}`}
      role="img"
      aria-label="Authenticator setup QR code"
      shapeRendering="crispEdges"
    >
      <rect width={side} height={side} fill="#ffffff" />
      {modules.map((row, y) =>
        row.map((dark, x) =>
          dark ? (
            <rect key={`${x}-${y}`} x={x + 4} y={y + 4} width="1" height="1" fill="#171338" />
          ) : null,
        ),
      )}
    </svg>
  );
}

export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <>
      <ul className="admin-codes">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <label className="admin-check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />I have
        saved these codes somewhere safe
      </label>
      <button type="button" className="primary-button" disabled={!saved} onClick={onDone}>
        Continue
      </button>
    </>
  );
}

export function SecondFactor({
  step,
  onDone,
  onRestart,
  onExpired = onRestart,
}: {
  step: 'enroll' | 'verify';
  onDone: () => void;
  onRestart: () => void;
  onExpired?: () => void;
}) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [value, setValue] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const action = useAction();

  if (codes) {
    return (
      <Card
        title="Save your recovery codes"
        lede="Each works once if you lose your phone. They are shown only now."
      >
        <RecoveryCodes codes={codes} onDone={onDone} />
      </Card>
    );
  }

  if (step === 'enroll' && !setup) {
    return (
      <Card
        title="Set up two-step sign-in"
        lede="You need an authenticator app on your phone. This is required."
        error={action.error}
        limited={action.limited}
      >
        <button
          type="button"
          className="primary-button auth-submit"
          disabled={action.busy}
          onClick={() => void action.run(async () => setSetup(await post('/auth/mfa/enroll')))}
        >
          Show setup code
        </button>
      </Card>
    );
  }

  return (
    <Card
      title={step === 'enroll' ? 'Scan, then enter the code' : 'Enter your code'}
      lede={
        useRecovery
          ? 'Enter one of your saved recovery codes.'
          : 'Enter the 6-digit code from your authenticator app.'
      }
      error={action.error}
      limited={action.limited}
    >
      {setup ? (
        <>
          <Qr text={setup.otpauthUri} />
          <p className="admin-secret">
            Cannot scan? Type this key: <code>{setup.secret}</code>
          </p>
        </>
      ) : null}
      <form
        onSubmit={action.submit(async () => {
          try {
            const result = await post<{ recoveryCodes: string[] | null }>(
              '/auth/mfa/verify',
              useRecovery ? { recoveryCode: value } : { code: value.replaceAll(' ', '') },
            );
            if (result.recoveryCodes) setCodes(result.recoveryCodes);
            else onDone();
          } catch (error) {
            // The password step lasts five minutes.
            if (error instanceof ApiError && error.code === 'UNAUTHENTICATED') onExpired();
            throw error;
          }
        })}
      >
        <Field
          label={useRecovery ? 'Recovery code' : '6-digit code'}
          autoComplete="one-time-code"
          inputMode={useRecovery ? undefined : 'numeric'}
          value={value}
          onChange={setValue}
        />
        <Submit busy={action.busy}>Verify</Submit>
      </form>
      <p className="auth-aside">
        {step === 'verify' ? (
          <button
            type="button"
            className="auth-link"
            onClick={() => {
              setUseRecovery((v) => !v);
              setValue('');
            }}
          >
            {useRecovery ? 'Use authenticator code' : 'Use a recovery code'}
          </button>
        ) : null}
        <button type="button" className="auth-link" onClick={onRestart}>
          Start again
        </button>
      </p>
    </Card>
  );
}

export function PasswordForm({
  onDone,
  label = 'Change password',
}: {
  onDone: () => void;
  label?: string;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [code, setCode] = useState('');
  const action = useAction();
  return (
    <form
      onSubmit={action.submit(async () => {
        if (next !== again) throw new Error('The two new passwords do not match.');
        await withStepUp(
          () => post('/auth/password', { currentPassword: current, newPassword: next }),
          (value) => post('/auth/step-up', { code: value }),
          code,
        );
        setCurrent('');
        setNext('');
        setAgain('');
        setCode('');
        onDone();
      })}
    >
      <FormError error={action.error} limited={action.limited} />
      <Field
        label="Current password"
        type="password"
        autoComplete="current-password"
        value={current}
        onChange={setCurrent}
      />
      <Field
        label="New password (12 characters or more)"
        type="password"
        autoComplete="new-password"
        value={next}
        onChange={setNext}
      />
      <Field
        label="New password again"
        type="password"
        autoComplete="new-password"
        value={again}
        onChange={setAgain}
      />
      <div className="auth-field">
        <label>
          Authenticator code (if you signed in more than 5 minutes ago)
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </label>
      </div>
      <Submit busy={action.busy}>{label}</Submit>
    </form>
  );
}

export const loadMe = () => api<Me>('/auth/me');
