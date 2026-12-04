import { useCallback, useEffect, useState } from 'react';
import { ApiError, post } from './api';
import { Card, loadMe, messageOf, PasswordForm, SecondFactor, SignIn, type Me } from './auth';
import { needsSignIn, SECTIONS, sectionFromHash, type Section } from './logic';
import { AuditPage, Heading, NotBuilt, SettingsPage } from './pages';

type State =
  | { at: 'loading' }
  | { at: 'unreachable'; message: string }
  | { at: 'password' }
  | { at: 'second'; step: 'enroll' | 'verify' }
  | { at: 'in'; me: Me };

export function App() {
  const [state, setState] = useState<State>({ at: 'loading' });
  const refresh = useCallback(() => {
    loadMe()
      .then((me) => setState({ at: 'in', me }))
      .catch((error: unknown) => {
        if (needsSignIn(error)) {
          setState({ at: 'password' });
        } else setState({ at: 'unreachable', message: messageOf(error) });
      });
  }, []);
  useEffect(refresh, [refresh]);

  if (state.at === 'loading') {
    return (
      <div className="auth-screen" role="status">
        <p className="auth-loading">Checking your session…</p>
      </div>
    );
  }
  if (state.at === 'unreachable') {
    return (
      <Card title="Not available" lede={state.message}>
        <button type="button" className="primary-button auth-submit" onClick={refresh}>
          Try again
        </button>
      </Card>
    );
  }
  if (state.at === 'password') {
    return <SignIn onPassword={(step) => setState({ at: 'second', step })} />;
  }
  if (state.at === 'second') {
    return (
      <SecondFactor
        step={state.step}
        onDone={refresh}
        onRestart={() => setState({ at: 'password' })}
      />
    );
  }
  if (state.me.passwordChangeRequired) {
    return (
      <Card title="Choose your own password" lede="Your temporary password cannot be used again.">
        <PasswordForm label="Save password" onDone={refresh} />
      </Card>
    );
  }
  return <Shell me={state.me} onSignedOut={() => setState({ at: 'password' })} />;
}

function Shell({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [section, setSection] = useState<Section>(() => sectionFromHash(window.location.hash));
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const change = () => {
      setSection(sectionFromHash(window.location.hash));
      setMenuOpen(false);
      // A session that ended elsewhere sends the administrator back to sign-in on the next navigation.
      loadMe().catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 401) onSignedOut();
      });
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, [onSignedOut]);

  const base = import.meta.env?.BASE_URL ?? '/';
  return (
    <div className="app-shell">
      <a className="skip-link" href="#content">
        Skip to content
      </a>
      <aside className="sidebar">
        <div className="brand-lockup">
          <img src={`${base}brand/nook-logo-white.svg`} alt="Nook" width="110" />
        </div>
        <button
          type="button"
          className="mobile-menu outline-button"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          Menu
        </button>
        <div className={`workspace-navigation${menuOpen ? ' is-open' : ''}`}>
          <p className="sidebar-label">PLATFORM ADMIN</p>
          <nav aria-label="Sections">
            {SECTIONS.map(([id, label]) => (
              <a
                key={id}
                className="nav-item"
                href={`#/${id}`}
                aria-current={section === id ? 'page' : undefined}
              >
                {label}
              </a>
            ))}
          </nav>
        </div>
      </aside>
      <main className="main-content" id="content">
        <div className="topbar">
          <span className="environment-badge">RESTRICTED</span>
          <div className="user-menu">
            <span className="user-menu-who">
              <strong>{me.displayName}</strong>
              <small>{me.email}</small>
            </span>
            <button
              type="button"
              className="user-menu-signout"
              onClick={() =>
                void post('/auth/logout')
                  .then(onSignedOut)
                  .catch((failure: unknown) => setError(messageOf(failure)))
              }
            >
              Sign out
            </button>
          </div>
        </div>
        {error ? (
          <p className="auth-form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Page section={section} />
      </main>
    </div>
  );
}

function Page({ section }: { section: Section }) {
  switch (section) {
    case 'overview':
      return (
        <>
          <Heading
            title="Overview"
            text="You are signed in with two-step verification. Platform figures arrive with later phases."
          />
          <NotBuiltBody />
        </>
      );
    case 'hostels':
      return (
        <NotBuilt
          title="Hostels"
          phase={2}
          items={['Create a hostel and its owner', 'View a hostel', 'Suspend and reactivate']}
        />
      );
    case 'accounts':
      return (
        <NotBuilt
          title="Accounts"
          phase={2}
          items={['Reset a temporary password', 'Disable and reactivate access', 'End sessions']}
        />
      );
    case 'subscriptions':
      return (
        <NotBuilt
          title="Subscriptions"
          phase={3}
          items={['Price per bed and billed beds', 'Pilot or trial status', 'Renewal and payment']}
        />
      );
    case 'audit':
      return <AuditPage />;
    case 'settings':
      return <SettingsPage />;
  }
}

function NotBuiltBody() {
  return (
    <div className="empty-state">
      <p className="environment-badge">NOT BUILT YET · PHASES 2 AND 3</p>
      <h2>No platform figures yet</h2>
      <p>Hostel, bed and subscription totals will appear here once they come from the database.</p>
    </div>
  );
}
