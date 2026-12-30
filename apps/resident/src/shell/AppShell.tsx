import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useProfile } from '../auth/AuthContext.js';
import { Banner } from '../ui/Feedback.js';
import { sectionOf, titleOf, type Route } from '../lib/route.js';
import { Icon } from '../ui/Icon.js';
import { Logo } from '../ui/Logo.js';
import { isOverdue } from '../lib/homeStatus.js';
import { NAV } from './nav.js';
import { ProfileMenu } from './ProfileMenu.js';
import { RentSummaryProvider, useRentSummary } from './RentSummaryContext.js';

export function AppShell({ route, children }: { route: Route; children: ReactNode }) {
  return (
    <RentSummaryProvider screen={route.name}>
      <Shell route={route}>{children}</Shell>
    </RentSummaryProvider>
  );
}

function Shell({ route, children }: { route: Route; children: ReactNode }) {
  const profile = useProfile();
  const overdue = isOverdue(useRentSummary().state);
  const section = sectionOf(route);
  const first = useRef(true);
  const bottomNav = useRef<HTMLElement>(null);
  useBottomNavSpace(bottomNav);

  // On every screen change: update the tab title, and move focus to the new page heading (not on the first load).
  useEffect(() => {
    document.title = `${titleOf(route)} · Nook`;
    if (first.current) {
      first.current = false;
      return;
    }
    document.getElementById('page-title')?.focus({ preventScroll: false });
    window.scrollTo({ top: 0 });
  }, [route]);

  return (
    <div className="rp-shell">
      <a
        className="rp-skip"
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        Skip to content
      </a>

      <aside className="rp-sidebar">
        <a className="rp-sidebar__logo" href="#/" aria-label="Nook home">
          <Logo height={28} label="Nook" />
        </a>
        <nav className="rp-nav" aria-label="Primary">
          {NAV.map((item) => (
            <a
              key={item.section}
              className="rp-nav__link"
              href={item.href}
              {...(item.section === section ? { 'aria-current': 'page' as const } : {})}
            >
              <Icon name={item.icon} />
              {item.label}
              {item.section === 'rent' && overdue ? <OverdueMark /> : null}
            </a>
          ))}
        </nav>
        <div className="rp-sidebar__foot rp-wrap">{profile.organizationName}</div>
      </aside>

      <div className="rp-frame">
        <header className="rp-topbar">
          <a className="rp-topbar__logo" href="#/" aria-label="Nook home">
            <Logo height={24} label="Nook" />
          </a>
          <ProfileMenu />
        </header>
        <main id="main" className="rp-main" tabIndex={-1}>
          <div className="rp-content">
            {profile.serviceRestricted ? (
              <Banner tone="warning" role="status">
                Nook service for {profile.organizationName} is currently restricted. You can still
                see your records, but nothing new can be submitted. Please contact your hostel.
              </Banner>
            ) : null}
            {children}
          </div>
        </main>
      </div>

      <nav ref={bottomNav} className="rp-bottomnav" aria-label="Primary">
        {NAV.map((item) => (
          <a
            key={item.section}
            className="rp-bottomnav__link"
            href={item.href}
            aria-label={item.section === 'rent' && overdue ? 'Rent, payment overdue' : item.label}
            {...(item.section === section ? { 'aria-current': 'page' as const } : {})}
          >
            <span className="rp-bottomnav__icon">
              <Icon name={item.icon} />
              {item.section === 'rent' && overdue ? (
                <span className="rp-dot" aria-hidden="true" />
              ) : null}
            </span>
            <span aria-hidden="true">{item.short}</span>
          </a>
        ))}
      </nav>
    </div>
  );
}

/**
 * Keeps `--bottom-nav-space` equal to the navigation's rendered height, so that scroll padding and the end of the page stay
 * clear of it when large text makes it taller. It measures 0 on desktop, where the navigation is not shown.
 */
function useBottomNavSpace(nav: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement.style;
    const publish = () =>
      root.setProperty('--bottom-nav-space', `${Math.ceil(el.getBoundingClientRect().height)}px`);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el, { box: 'border-box' });
    return () => {
      observer.disconnect();
      root.removeProperty('--bottom-nav-space');
    };
  }, [nav]);
}

/** Sidebar overdue indicator: a dot for sighted users and the words for everyone else, so colour is never the only signal. */
function OverdueMark() {
  return (
    <>
      <span className="rp-dot rp-dot--inline" aria-hidden="true" />
      <span className="rp-visually-hidden"> (payment overdue)</span>
    </>
  );
}
