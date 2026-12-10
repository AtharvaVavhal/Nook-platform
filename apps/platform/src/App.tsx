import { useCallback, useEffect, useState } from 'react';
import { ApiError, post } from './api';
import { AuthLayout } from './layout';
import { Card, loadMe, messageOf, PasswordForm, SecondFactor, SignIn, type Me } from './auth';
import {
  hostelFromHash,
  setupFromHash,
  navGroups,
  needsSignIn,
  organizationFromHash,
  sectionFromHash,
  type Section,
} from './logic';
import {
  HealthPage,
  OrganizationPage,
  OrganizationsPage,
  OverviewPage,
  PropertiesPage,
} from './insights';
import { AccountsPage, HostelPage, HostelsPage } from './manage';
import { SetupPage } from './setup';
import { AuditPage, SettingsPage } from './pages';

type State =
  | { at: 'loading' }
  | { at: 'unreachable'; message: string }
  | { at: 'password'; expired?: boolean }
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
      <AuthLayout>
        <p className="auth-checking" role="status">
          Checking your session…
        </p>
      </AuthLayout>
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
    return (
      <SignIn
        expired={state.expired ?? false}
        onPassword={(step) => setState({ at: 'second', step })}
      />
    );
  }
  if (state.at === 'second') {
    return (
      <SecondFactor
        step={state.step}
        onDone={refresh}
        onRestart={() => setState({ at: 'password' })}
        onExpired={() => setState({ at: 'password', expired: true })}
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
  return (
    <Shell
      me={state.me}
      onSignedOut={() => setState({ at: 'password' })}
      onExpired={() => setState({ at: 'password', expired: true })}
    />
  );
}

function Shell({
  me,
  onSignedOut,
  onExpired,
}: {
  me: Me;
  onSignedOut: () => void;
  onExpired: () => void;
}) {
  const management = me.management === true;
  const [hash, setHash] = useState(() => window.location.hash);
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const change = () => {
      setHash(window.location.hash);
      setMenuOpen(false);
      // A session that ended elsewhere sends the administrator back to sign-in on the next navigation.
      loadMe().catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.status === 401) onExpired();
      });
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, [onExpired]);
  const section = sectionFromHash(hash, management);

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
          {navGroups(management).map(([group, items]) => (
            <div key={group}>
              <p className="sidebar-label">{group}</p>
              <nav aria-label={group}>
                {items.map(([id, label]) => (
                  <a
                    key={id}
                    className="nav-item"
                    href={`#/${id}`}
                    aria-current={section === id ? 'page' : undefined}
                  >
                    {label}
                  </a>
                ))}
                {group === 'ACCOUNT' ? (
                  <button
                    type="button"
                    className="nav-item sidebar-signout"
                    onClick={() =>
                      void post('/auth/logout')
                        .then(onSignedOut)
                        .catch((failure: unknown) => setError(messageOf(failure)))
                    }
                  >
                    Sign out
                  </button>
                ) : null}
              </nav>
            </div>
          ))}
        </div>
        <div className="sidebar-credit">
          <img src={`${base}brand/forge-horizontal-white-on-ink.svg`} alt="FORGE" />
          <span>Operated by FORGE</span>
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
          </div>
        </div>
        {error ? (
          <p className="auth-form-error" role="alert">
            {error}
          </p>
        ) : null}
        <Page section={section} hash={hash} />
      </main>
    </div>
  );
}

function Page({ section, hash }: { section: Section; hash: string }) {
  const organizationId = organizationFromHash(hash);
  const hostelId = hostelFromHash(hash);
  const setupId = setupFromHash(hash);
  switch (section) {
    case 'overview':
      return <OverviewPage />;
    case 'organizations':
      return organizationId ? (
        <OrganizationPage key={organizationId} id={organizationId} />
      ) : (
        <OrganizationsPage />
      );
    case 'properties':
      return <PropertiesPage />;
    case 'health':
      return <HealthPage />;
    case 'hostels':
      if (setupId) return <SetupPage key={setupId} id={setupId} />;
      return hostelId ? <HostelPage key={hostelId} id={hostelId} /> : <HostelsPage />;
    case 'accounts':
      return <AccountsPage />;
    case 'audit':
      return <AuditPage />;
    case 'settings':
      return <SettingsPage />;
  }
}
