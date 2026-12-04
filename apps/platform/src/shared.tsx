import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, post } from './api';
import { messageOf } from './auth';
import { needsStepUp } from './logic';

export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

export function useLoad<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api<T>(path)
      .then(setData)
      .catch((failure: unknown) => setError(messageOf(failure)));
  }, [path]);
  useEffect(load, [load]);
  return { data, error, load };
}

export function Loaded<T>({
  state,
  children,
}: {
  state: { data: T | null; error: string | null; load: () => void };
  children: (data: T) => ReactNode;
}) {
  if (state.error) {
    return (
      <p className="auth-form-error" role="alert">
        {state.error}{' '}
        <button type="button" className="auth-link" onClick={state.load}>
          Try again
        </button>
      </p>
    );
  }
  if (!state.data) return <p role="status">Loading…</p>;
  return <>{children(state.data)}</>;
}

/**
 * Runs sensitive actions. When the API asks for a fresh second factor, asks for the code and runs the action again.
 * `panels` holds the success notice, the error and the code prompt; render it near the top of the page.
 */
export function useSensitive() {
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<(() => Promise<void>) | null>(null);
  const [code, setCode] = useState('');

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (failure) {
      if (needsStepUp(failure)) {
        setPending(() => action);
      } else setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  const panels = (
    <>
      {notice ? (
        <p className="admin-ok" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="auth-form-error" role="alert">
          {error}
        </p>
      ) : null}
      {pending ? (
        <form
          className="admin-panel"
          onSubmit={(event) => {
            event.preventDefault();
            const action = pending;
            void run(async () => {
              await post('/auth/step-up', { code });
              setPending(null);
              setCode('');
              await action();
            });
          }}
        >
          <h2>Confirm it is you</h2>
          <div className="auth-field">
            <label>
              Authenticator code
              <input
                required
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
          </div>
          <div className="auth-actions">
            <button type="button" className="outline-button" onClick={() => setPending(null)}>
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={busy}>
              Confirm
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
  return { run, busy, setNotice, panels };
}
