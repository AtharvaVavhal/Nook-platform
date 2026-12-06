// The one layout model both views read and write. All lengths are metres; rotation is degrees clockwise.
// x and y are the centre of an object on the floor; y runs "down" the plan (and is the 3D z axis).

export const KINDS = {
  wall: { label: 'Wall', w: 3, d: 0.15, h: 3 },
  room: { label: 'Room', w: 3.6, d: 3, h: 0 },
  door: { label: 'Door', w: 0.9, d: 0.15, h: 2.1 },
  window: { label: 'Window', w: 1.2, d: 0.15, h: 1.2 },
  singleBed: { label: 'Single bed', w: 0.9, d: 1.9, h: 0.55 },
  doubleBed: { label: 'Double bed', w: 1.4, d: 1.9, h: 0.55 },
  bunkBed: { label: 'Bunk bed', w: 0.9, d: 1.9, h: 1.7 },
  bathroom: { label: 'Bathroom', w: 1.5, d: 2, h: 0 },
  stairs: { label: 'Staircase', w: 1.2, d: 3, h: 3 },
  table: { label: 'Study table', w: 1, d: 0.6, h: 0.75 },
  wardrobe: { label: 'Wardrobe', w: 1, d: 0.6, h: 2 },
} as const;
export type Kind = keyof typeof KINDS;
export const BED_KINDS: Kind[] = ['singleBed', 'doubleBed', 'bunkBed'];

export interface Item {
  id: string;
  kind: Kind;
  name: string;
  x: number;
  y: number;
  w: number;
  d: number;
  h: number;
  rotation: number;
  color?: string;
  /** Existing Nook records this object stands for. */
  roomId?: string;
  bedId?: string;
  /** The second place of a bunk bed. */
  upperBedId?: string;
}

export interface Layout {
  schemaVersion: 1;
  width: number;
  depth: number;
  wallHeight: number;
  items: Item[];
}

export const emptyLayout = (): Layout => ({
  schemaVersion: 1,
  width: 20,
  depth: 14,
  wallHeight: 3,
  items: [],
});

export const GRID = 0.1;
export const snap = (value: number, step = GRID) =>
  Math.round(Math.round(value / step) * step * 1000) / 1000;
export const newId = () => crypto.randomUUID();

export function createItem(kind: Kind, x: number, y: number, layout: Layout): Item {
  const base = KINDS[kind];
  const count = layout.items.filter((i) => i.kind === kind).length + 1;
  return {
    id: newId(),
    kind,
    name: `${base.label} ${count}`,
    x: snap(x),
    y: snap(y),
    w: base.w,
    d: base.d,
    h: kind === 'wall' || kind === 'stairs' ? layout.wallHeight : base.h,
    rotation: 0,
  };
}

/** A wall between two floor points. */
export function wallBetween(
  a: { x: number; y: number },
  b: { x: number; y: number },
  layout: Layout,
): Item | null {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 0.2) return null;
  return {
    ...createItem('wall', 0, 0, layout),
    x: (a.x + b.x) / 2,
    y: (a.y + b.y) / 2,
    w: Math.round(length * 1000) / 1000,
    rotation: Math.round(((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI) * 100) / 100,
  };
}

export function wallEnds(wall: Item) {
  const r = (wall.rotation * Math.PI) / 180;
  const dx = (Math.cos(r) * wall.w) / 2;
  const dy = (Math.sin(r) * wall.w) / 2;
  return [
    { x: wall.x - dx, y: wall.y - dy },
    { x: wall.x + dx, y: wall.y + dy },
  ] as const;
}

/** Position of a point along a wall (from its centre) and its distance from the wall line. */
export function alongWall(wall: Item, x: number, y: number) {
  const r = (wall.rotation * Math.PI) / 180;
  const dx = x - wall.x;
  const dy = y - wall.y;
  return {
    along: dx * Math.cos(r) + dy * Math.sin(r),
    off: Math.abs(-dx * Math.sin(r) + dy * Math.cos(r)),
  };
}

/** Doors and windows sit in a wall: move one onto the nearest wall within reach. */
export function attachToWall(item: Item, items: Item[], reach = 0.6): Item {
  if (item.kind !== 'door' && item.kind !== 'window') return item;
  let best: { wall: Item; along: number; off: number } | null = null;
  for (const wall of items) {
    if (wall.kind !== 'wall' || wall.w < item.w) continue;
    const at = alongWall(wall, item.x, item.y);
    if (at.off <= reach && Math.abs(at.along) <= wall.w / 2 && (!best || at.off < best.off))
      best = { wall, ...at };
  }
  if (!best) return item;
  const { wall } = best;
  const limit = (wall.w - item.w) / 2;
  const along = Math.max(-limit, Math.min(limit, best.along));
  const r = (wall.rotation * Math.PI) / 180;
  return {
    ...item,
    x: wall.x + Math.cos(r) * along,
    y: wall.y + Math.sin(r) * along,
    rotation: wall.rotation,
    d: wall.d,
  };
}

/** Walls drawn corner to corner are lengthened by half a thickness at each shared end, so corners close. */
export function joinedWall(wall: Item, items: Item[]): Item {
  const others = items.filter((i) => i.kind === 'wall' && i.id !== wall.id);
  const grow = wallEnds(wall).map((end) =>
    others.some((o) => {
      const at = alongWall(o, end.x, end.y);
      return at.off < 0.1 && Math.abs(at.along) <= o.w / 2 + 0.1;
    })
      ? wall.d / 2
      : 0,
  );
  const [before, after] = grow as [number, number];
  const r = (wall.rotation * Math.PI) / 180;
  const shift = (after - before) / 2;
  return {
    ...wall,
    w: wall.w + before + after,
    x: wall.x + Math.cos(r) * shift,
    y: wall.y + Math.sin(r) * shift,
  };
}

/** Axis-aligned extent of a rotated object. */
export function extent(item: Item) {
  const r = (item.rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(r));
  const s = Math.abs(Math.sin(r));
  const w = item.w * c + item.d * s;
  const d = item.w * s + item.d * c;
  return {
    left: item.x - w / 2,
    right: item.x + w / 2,
    top: item.y - d / 2,
    bottom: item.y + d / 2,
  };
}

/** Snaps a moved object's edges or centre to others, returning the shift and the guide lines to draw. */
export function align(moved: Item, others: Item[], tolerance = 0.08) {
  const mine = extent(moved);
  const find = (own: number[], theirs: number[]) => {
    let best: { shift: number; at: number } | null = null;
    for (const a of own)
      for (const b of theirs)
        if (Math.abs(b - a) <= tolerance && (!best || Math.abs(b - a) < Math.abs(best.shift)))
          best = { shift: b - a, at: b };
    return best;
  };
  const boxes = others.map((o) => ({ ...extent(o), x: o.x, y: o.y }));
  const x = find(
    [mine.left, moved.x, mine.right],
    boxes.flatMap((b) => [b.left, b.x, b.right]),
  );
  const y = find(
    [mine.top, moved.y, mine.bottom],
    boxes.flatMap((b) => [b.top, b.y, b.bottom]),
  );
  return { dx: x?.shift ?? 0, dy: y?.shift ?? 0, guideX: x?.at ?? null, guideY: y?.at ?? null };
}

/** The box around everything drawn (the whole plan when empty): where the 3D camera looks. */
export function contentBounds(layout: Layout) {
  if (!layout.items.length)
    return { x: layout.width / 2, y: layout.depth / 2, span: Math.max(layout.width, layout.depth) };
  const boxes = layout.items.map(extent);
  const left = Math.min(...boxes.map((b) => b.left));
  const right = Math.max(...boxes.map((b) => b.right));
  const top = Math.min(...boxes.map((b) => b.top));
  const bottom = Math.max(...boxes.map((b) => b.bottom));
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    span: Math.max(4, right - left, bottom - top),
  };
}

export const floorArea = (layout: Layout) =>
  layout.items
    .filter((i) => i.kind === 'room' || i.kind === 'bathroom')
    .reduce((sum, i) => sum + i.w * i.d, 0);

export type Unit = 'm' | 'ft';
const FEET = 3.28084;
export const toUnit = (metres: number, unit: Unit) =>
  Math.round(metres * (unit === 'ft' ? FEET : 1) * 100) / 100;
export const fromUnit = (value: number, unit: Unit) => (unit === 'ft' ? value / FEET : value);

// ---------------------------------------------------------------- undo history

export interface History {
  past: Layout[];
  present: Layout;
  future: Layout[];
}
export const startHistory = (present: Layout): History => ({ past: [], present, future: [] });
export function commit(history: History, next: Layout): History {
  if (next === history.present) return history;
  return { past: [...history.past.slice(-99), history.present], present: next, future: [] };
}
export function undo(history: History): History {
  const previous = history.past.at(-1);
  return previous
    ? {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future],
      }
    : history;
}
export function redo(history: History): History {
  const [next, ...future] = history.future;
  return next ? { past: [...history.past, history.present], present: next, future } : history;
}

export const updateItems = (
  layout: Layout,
  ids: ReadonlySet<string>,
  change: (item: Item) => Item,
): Layout => ({ ...layout, items: layout.items.map((i) => (ids.has(i.id) ? change(i) : i)) });

export const removeItems = (layout: Layout, ids: ReadonlySet<string>): Layout => ({
  ...layout,
  items: layout.items.filter((i) => !ids.has(i.id)),
});

/** Copies get new identities and no record links: one bed record can be drawn only once. */
export function duplicateItems(layout: Layout, ids: ReadonlySet<string>) {
  const copies = layout.items
    .filter((i) => ids.has(i.id))
    .map((original): Item => {
      const item = { ...original, id: newId(), x: original.x + 0.4, y: original.y + 0.4 };
      delete item.roomId;
      delete item.bedId;
      delete item.upperBedId;
      return item;
    });
  return {
    layout: { ...layout, items: [...layout.items, ...copies] },
    ids: new Set(copies.map((c) => c.id)),
  };
}

// ---------------------------------------------------------------- occupancy

export type BedState = 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'UNAVAILABLE' | 'UNLINKED';
export const STATE_STYLE: Record<BedState, { label: string; color: string }> = {
  AVAILABLE: { label: 'Available', color: '#2e9e6b' },
  OCCUPIED: { label: 'Occupied', color: '#7657f6' },
  RESERVED: { label: 'Reserved', color: '#d98a1f' },
  UNAVAILABLE: { label: 'Unavailable', color: '#c9443f' },
  UNLINKED: { label: 'Not linked', color: '#9a97a8' },
};

export interface BedRecord {
  id: string;
  label: string;
  roomId: string;
  state: Exclude<BedState, 'UNLINKED'>;
  person: { id: string; name: string; hasPhoto?: boolean; photoVersion?: number | null } | null;
}

export const bedState = (bedId: string | undefined, beds: Map<string, BedRecord>): BedState =>
  (bedId && beds.get(bedId)?.state) || 'UNLINKED';
