import { createContext, useContext, useRef, type ReactNode } from 'react';
import { api } from '../api/index.js';
import type { RentSummary } from '../api/types.js';
import { useResource, type Resource } from '../lib/useResource.js';

interface RentSummaryValue {
  state: Resource<RentSummary>;
  reload: () => void;
}
const Ctx = createContext<RentSummaryValue | null>(null);

/**
 * One load of the rent summary, shared by the navigation's overdue indicator and the Home dashboard, so they can never disagree.
 * It reloads when the resident moves to another screen, and keeps showing the last answer while it does, so the indicator does
 * not flicker. The figures are the server's own; nothing is calculated here.
 */
export function RentSummaryProvider({ screen, children }: { screen: string; children: ReactNode }) {
  const { state, reload } = useResource((s) => api.rentSummary(s), [screen]);
  const last = useRef<Resource<RentSummary> | null>(null);
  if (state.status === 'ready') last.current = state;
  const shown = state.status === 'loading' && last.current ? last.current : state;
  return <Ctx.Provider value={{ state: shown, reload }}>{children}</Ctx.Provider>;
}

export function useRentSummary(): RentSummaryValue {
  const value = useContext(Ctx);
  if (!value) throw new Error('useRentSummary must be used inside the app shell');
  return value;
}
