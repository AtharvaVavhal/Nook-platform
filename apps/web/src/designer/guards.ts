// Safety rules of the editor, kept apart so they can be tested without a browser.
import type { BedRecord, Item, Layout } from './model';

/** Phones and touch screens only view: touch editing has not been proven reliable. */
export const VIEW_ONLY_QUERY = '(max-width: 900px), (pointer: coarse)';

/** Drawn objects about to be removed whose bed someone is living in or has reserved. */
export function lived(
  layout: Layout,
  ids: ReadonlySet<string>,
  beds: Map<string, BedRecord>,
): Item[] {
  return layout.items.filter(
    (item) =>
      ids.has(item.id) &&
      [item.bedId, item.upperBedId].some((id) => {
        const state = id ? beds.get(id)?.state : undefined;
        return state === 'OCCUPIED' || state === 'RESERVED';
      }),
  );
}

/** Room records already drawn by another object. */
export const usedRooms = (layout: Layout, except: string): Set<string> =>
  new Set(layout.items.flatMap((i) => (i.id !== except && i.roomId ? [i.roomId] : [])));
