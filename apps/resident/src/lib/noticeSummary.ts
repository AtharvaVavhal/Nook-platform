import type { NoticeStatus, VacatingNotice } from '../api/types.js';

/** A notice is still open until it is withdrawn or completed. Every other status is something the resident may still act on or wait for. */
export const isOpenNotice = (n: Pick<VacatingNotice, 'status'>): boolean =>
  n.status !== 'WITHDRAWN' && n.status !== 'COMPLETED';

/**
 * The Home shortcut's one line about vacating notices. It never singles out one notice when several are open: it says how many,
 * and the Vacating Notice page lists them all. A count is the only thing computed, and only from the list the server sent.
 */
export function noticeShortcutHint(
  items: ReadonlyArray<Pick<VacatingNotice, 'status'>>,
  label: (status: NoticeStatus) => string,
): string {
  const open = items.filter(isOpenNotice);
  if (open.length > 1) return `${open.length} open notices`;
  const [only] = open;
  if (only) return label(only.status);
  return items.length === 0 ? 'None submitted' : 'No open notices';
}
