import type { ReactNode } from 'react';

/** The frame of every signed-out screen: the Nook mark, one card and the FORGE credit, the same at every width. */
export function AuthLayout({ children }: { children: ReactNode }) {
  const base = import.meta.env?.BASE_URL ?? '/';
  return (
    <div className="auth-page">
      <header className="auth-brand">
        <img src={`${base}brand/nook-logo-white.svg`} alt="Nook" />
        <span>Platform Admin</span>
      </header>
      <main className="auth-column">{children}</main>
      <footer className="auth-credit">
        <span>A product of</span>
        <img src={`${base}brand/forge-logo-white.svg`} alt="FORGE" />
      </footer>
    </div>
  );
}
