import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';
import { api } from '../api/index.js';
import type { RentSummary } from '../api/types.js';
import { shouldRefresh } from '../lib/refreshPolicy.js';
import { useResource, type Resource } from '../lib/useResource.js';

interface RentSummaryValue {
  state: Resource<RentSummary>;
  reload: () => void;
}
const Ctx = createContext<RentSummaryValue | null>(null);

/**
 * One load of the rent summary, shared by the navigation's overdue indicator and the Home dashboard, so they can never disagree.
 *
 * It loads once when the app opens, and again only when the resident returns to Home after the last answer has gone stale
 * (30 seconds), so moving between screens makes no extra requests. A newer request aborts an older one, so a slow answer can
 * never overwrite a fresher one, and while a refresh runs the last answer stays on screen so the indicator does not flicker.
 * Nothing is stored in the browser, and the figures are the server's own; nothing is calculated here.
 */
export function RentSummaryProvider({ screen, children }: { screen: string; children: ReactNode }) {
  const { state, reload } = useResource((s) => api.rentSummary(s), []);
  const last = useRef<Resource<RentSummary> | null>(null);
  const loadedAt = useRef<number | null>(null);
  if (state.status === 'ready' && last.current !== state) {
    last.current = state;
    loadedAt.current = Date.now();
  }
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (screen === 'home' && shouldRefresh(Date.now(), loadedAt.current)) reload();
  }, [screen, reload]);
  const shown = state.status === 'loading' && last.current ? last.current : state;
  return <Ctx.Provider value={{ state: shown, reload }}>{children}</Ctx.Provider>;
}

export function useRentSummary(): RentSummaryValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useRentSummary must be used inside the app shell');
  return value;
}
