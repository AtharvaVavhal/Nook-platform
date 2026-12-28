import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { api } from '../api/index.js';
import type { RentSummary } from '../api/types.js';
import { shouldRefresh } from '../lib/refreshPolicy.js';
import { useResource, type Resource } from '../lib/useResource.js';

/** How often a screen that stays open is checked for a stale figure. */
const REFRESH_CHECK_MS = 5 * 60_000;

interface RentSummaryValue {
  state: Resource<RentSummary>;
  reload: () => void;
}
const Ctx = createContext<RentSummaryValue | null>(null);

/**
 * One load of the rent summary, shared by the navigation's overdue indicator and the Home dashboard, so they can never disagree.
 *
 * It loads when the app opens and is then refreshed whenever the last answer has gone stale (30 seconds) at one of three moments:
 * the resident moves to another screen, the tab becomes visible again, or five minutes pass on one screen. So a figure can never
 * stay on screen indefinitely, while quick movement between screens makes no extra requests. A newer request aborts an older one,
 * so a slow reply cannot overwrite a fresher one; the last answer stays visible during a refresh so the indicator does not flicker,
 * and a failed refresh shows as unavailable, never as the old figure. Nothing is stored in the browser, and the figures are the
 * server's own; nothing is calculated here.
 */
export function RentSummaryProvider({ screen, children }: { screen: string; children: ReactNode }) {
  const { state, reload } = useResource((s) => api.rentSummary(s), []);
  const last = useRef<Resource<RentSummary> | null>(null);
  const loadedAt = useRef<number | null>(null);
  if (state.status === 'ready' && last.current !== state) {
    last.current = state;
    loadedAt.current = Date.now();
  }
  const refreshIfStale = () => {
    if (shouldRefresh(Date.now(), loadedAt.current)) reload();
  };
  const refresh = useRef(refreshIfStale);
  refresh.current = refreshIfStale;

  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    refresh.current();
  }, [screen]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh.current();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh.current();
    }, REFRESH_CHECK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, []);
  const shown = state.status === 'loading' && last.current ? last.current : state;
  return <Ctx.Provider value={{ state: shown, reload }}>{children}</Ctx.Provider>;
}

export function useRentSummary(): RentSummaryValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useRentSummary must be used inside the app shell');
  return value;
}
