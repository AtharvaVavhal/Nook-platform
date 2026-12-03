// Turns the layout into plain parts for 3D. Pure: no Three.js and no GPU, so shapes and collisions are testable.
import { BED_KINDS, joinedWall, alongWall, type Item, type Layout } from './model';

export type Surface =
  | 'wall'
  | 'ground'
  | 'floor'
  | 'tile'
  | 'wood'
  | 'darkWood'
  | 'linen'
  | 'blanket'
  | 'metal'
  | 'glass'
  | 'ceramic'
  | 'stone';

export interface Part {
  itemId: string;
  shape: 'box' | 'soft' | 'cylinder';
  /** Centre, size and rotation in 3D: x and z are the plan, y is height. */
  x: number;
  y: number;
  z: number;
  w: number;
  h: number;
  d: number;
  rotation: number;
  surface: Surface;
  /** A colour the user chose for the object. */
  color?: string;
  /** Which bed record this part shows, for the occupancy overlay. */
  bedId?: string | null;
  roomId?: string | null;
}

export const SILL = 0.9;
const CUT_HEIGHT = 1.15;
export const EYE_HEIGHT = 1.6;

/** A part given in the object's own frame: dx along its width, dz along its depth, y0 its underside. */
function local(
  item: Item,
  surface: Surface,
  dx: number,
  y0: number,
  dz: number,
  w: number,
  h: number,
  d: number,
  extra: Partial<Part> = {},
): Part {
  const r = (item.rotation * Math.PI) / 180;
  return {
    itemId: item.id,
    shape: 'box',
    x: item.x + dx * Math.cos(r) - dz * Math.sin(r),
    z: item.y + dx * Math.sin(r) + dz * Math.cos(r),
    y: y0 + h / 2,
    w,
    h,
    d,
    rotation: item.rotation,
    surface,
    ...extra,
  };
}

const tint = (item: Item): Partial<Part> => (item.color ? { color: item.color } : {});
const four = (w: number, d: number, inset: number) =>
  [-1, 1].flatMap((sx) =>
    [-1, 1].map((sz) => [sx * (w / 2 - inset), sz * (d / 2 - inset)] as const),
  );

/** Wall pieces around its doors and windows, with frames, a door leaf and window glass. */
export function wallParts(wall: Item, items: Item[], height: number): Part[] {
  const joined = joinedWall(wall, items);
  const shift = alongWall(wall, joined.x, joined.y).along;
  const openings = items
    .filter((i) => i.kind === 'door' || i.kind === 'window')
    .map((i) => ({ item: i, ...alongWall(wall, i.x, i.y) }))
    .filter((o) => o.off < 0.05 && Math.abs(o.along) <= wall.w / 2)
    .sort((a, b) => a.along - b.along);
  const parts: Part[] = [];
  const piece = (from: number, to: number, y0: number, y1: number) => {
    if (to - from > 0.01 && y1 - y0 > 0.01)
      parts.push(
        local(
          joined,
          'wall',
          (from + to) / 2 - shift,
          y0,
          0,
          to - from,
          y1 - y0,
          wall.d,
          tint(wall),
        ),
      );
  };
  let cursor = shift - joined.w / 2;
  const end = shift + joined.w / 2;
  for (const { item, along } of openings) {
    const from = Math.max(cursor, along - item.w / 2);
    const to = Math.min(end, along + item.w / 2);
    piece(cursor, from, 0, height);
    const door = item.kind === 'door';
    const bottom = door ? 0 : Math.min(SILL, height);
    const top = Math.min(height, bottom + item.h);
    piece(from, to, 0, bottom);
    piece(from, to, top, height);
    cursor = Math.max(cursor, to);
    if (top <= bottom) continue;
    const width = to - from;
    const full = height >= bottom + item.h;
    const frame = (dx: number, y0: number, w: number, h: number) =>
      parts.push(local(item, 'darkWood', dx, y0, 0, w, h, wall.d + 0.04));
    frame(-width / 2 + 0.025, bottom, 0.05, top - bottom);
    frame(width / 2 - 0.025, bottom, 0.05, top - bottom);
    if (full) frame(0, top - 0.05, width, 0.05);
    if (door) {
      // The leaf stands open along the hinge side, so the doorway stays clear.
      const leaf = width - 0.1;
      parts.push(
        local(item, 'wood', -width / 2 + 0.07, 0, leaf / 2, 0.04, top - 0.06, leaf, tint(item)),
        local(
          item,
          'metal',
          -width / 2 + 0.11,
          Math.min(1, top - 0.2),
          leaf - 0.1,
          0.05,
          0.04,
          0.12,
        ),
      );
    } else {
      frame(0, bottom, width, 0.05);
      parts.push(
        local(item, 'glass', 0, bottom + 0.05, 0, width - 0.1, top - bottom - 0.1, 0.02),
        local(item, 'darkWood', 0, bottom, 0, 0.04, top - bottom, 0.05),
      );
    }
  }
  piece(cursor, end, 0, height);
  return parts;
}

function bed(item: Item, y0: number, bedId: string | null): Part[] {
  const { w, d } = item;
  const soft: Partial<Part> = { shape: 'soft' };
  const pillows = item.kind === 'doubleBed' ? [-w / 4, w / 4] : [0];
  const parts = [
    // frame, rails and headboard
    local(item, 'wood', 0, y0 + 0.18, 0, w, 0.12, d, tint(item)),
    local(item, 'darkWood', 0, y0 + 0.18, -d / 2 + 0.03, w + 0.02, 0.68, 0.06),
    local(item, 'darkWood', 0, y0 + 0.18, d / 2 - 0.02, w + 0.02, 0.24, 0.04),
    local(item, 'linen', 0, y0 + 0.3, 0.01, w - 0.07, 0.18, d - 0.1, soft),
    local(item, 'blanket', 0, y0 + 0.42, d * 0.17, w - 0.04, 0.09, d * 0.62, { ...soft, bedId }),
    local(item, 'linen', 0, y0 + 0.47, -d * 0.145, w - 0.05, 0.05, 0.14, soft),
    ...pillows.map((dx) =>
      local(
        item,
        'linen',
        dx,
        y0 + 0.46,
        -d / 2 + 0.27,
        Math.min(0.62, w * 0.72),
        0.11,
        0.32,
        soft,
      ),
    ),
  ];
  if (y0 === 0)
    parts.push(
      ...four(w, d, 0.05).map(([x, z]) =>
        local(item, 'darkWood', x, 0, z, 0.07, 0.18, 0.07, { shape: 'cylinder' }),
      ),
    );
  return parts;
}

function furniture(item: Item): Part[] {
  const { w, d, h } = item;
  switch (item.kind) {
    case 'singleBed':
    case 'doubleBed':
      return bed(item, 0, item.bedId ?? null);
    case 'bunkBed': {
      const upper = 1.1;
      const ladderX = w / 2 + 0.03;
      return [
        ...bed(item, 0, item.bedId ?? null),
        ...bed(item, upper, item.upperBedId ?? null),
        ...four(w, d, 0.03).map(([x, z]) => local(item, 'darkWood', x, 0, z, 0.07, h, 0.07)),
        // guard rail
        local(item, 'wood', w / 2 - 0.02, upper + 0.62, -d * 0.18, 0.03, 0.08, d * 0.6),
        local(item, 'wood', -w / 2 + 0.02, upper + 0.62, 0, 0.03, 0.08, d * 0.95),
        // ladder
        ...[0.2, 0.55].map((z) =>
          local(item, 'metal', ladderX, 0, z, 0.035, upper + 0.55, 0.035, { shape: 'cylinder' }),
        ),
        ...Array.from({ length: 4 }, (_, i) =>
          local(item, 'metal', ladderX, 0.25 + i * 0.28, 0.375, 0.04, 0.025, 0.38),
        ),
      ];
    }
    case 'table':
      return [
        local(item, 'wood', 0, h - 0.04, 0, w, 0.04, d, tint(item)),
        local(item, 'wood', w / 2 - 0.2, h - 0.2, 0, 0.36, 0.16, d - 0.06, tint(item)),
        local(item, 'metal', w / 2 - 0.2, h - 0.12, d / 2 - 0.02, 0.1, 0.02, 0.02),
        ...four(w, d, 0.05).map(([x, z]) =>
          local(item, 'metal', x, 0, z, 0.045, h - 0.04, 0.045, { shape: 'cylinder' }),
        ),
      ];
    case 'wardrobe':
      return [
        local(item, 'darkWood', 0, 0, 0, w, 0.08, d - 0.04),
        local(item, 'wood', 0, 0.08, 0, w, h - 0.11, d, tint(item)),
        local(item, 'darkWood', 0, h - 0.03, 0, w + 0.03, 0.03, d + 0.03),
        local(item, 'darkWood', 0, 0.1, d / 2 + 0.002, 0.012, h - 0.16, 0.006),
        ...[-0.06, 0.06].map((dx) =>
          local(item, 'metal', dx, h * 0.45, d / 2 + 0.02, 0.018, 0.22, 0.025),
        ),
      ];
    case 'stairs': {
      const steps = Math.max(8, Math.round(h / 0.19));
      const run = d / steps;
      const rise = h / steps;
      return Array.from({ length: steps }, (_, i) => {
        const z = d / 2 - (i + 0.5) * run;
        return [
          local(item, 'stone', 0, 0, z, w - 0.08, rise * (i + 1) - 0.03, run, tint(item)),
          local(item, 'wood', 0, rise * (i + 1) - 0.03, z + 0.01, w - 0.06, 0.03, run + 0.02),
          local(item, 'metal', w / 2 - 0.02, rise * (i + 1), z, 0.025, 0.9, 0.025, {
            shape: 'cylinder',
          }),
          local(item, 'darkWood', w / 2 - 0.02, rise * (i + 1) + 0.9, z, 0.05, 0.05, run + 0.03),
        ];
      }).flat();
    }
    case 'bathroom': {
      // Fixtures are placed to fit: basin and toilet along the back, a shower tray in the far corner.
      const back = -d / 2;
      return [
        local(item, 'tile', 0, 0.002, 0, w, 0.012, d, tint(item)),
        local(item, 'ceramic', -w / 2 + 0.35, 0.72, back + 0.24, 0.5, 0.12, 0.38, {
          shape: 'soft',
        }),
        local(item, 'ceramic', -w / 2 + 0.35, 0, back + 0.2, 0.14, 0.72, 0.14, {
          shape: 'cylinder',
        }),
        local(item, 'metal', -w / 2 + 0.35, 0.84, back + 0.1, 0.03, 0.14, 0.03, {
          shape: 'cylinder',
        }),
        local(item, 'ceramic', w / 2 - 0.32, 0, back + 0.42, 0.36, 0.4, 0.46, {
          shape: 'cylinder',
        }),
        local(item, 'ceramic', w / 2 - 0.32, 0.32, back + 0.11, 0.42, 0.46, 0.18, {
          shape: 'soft',
        }),
        local(item, 'ceramic', -w / 2 + 0.46, 0.012, d / 2 - 0.46, 0.86, 0.06, 0.86),
        local(item, 'glass', -w / 2 + 0.9, 0.07, d / 2 - 0.46, 0.02, 1.7, 0.86),
      ];
    }
    default:
      return [];
  }
}

export function toParts(layout: Layout, options: { cutaway: boolean }): Part[] {
  const height = options.cutaway ? Math.min(CUT_HEIGHT, layout.wallHeight) : layout.wallHeight;
  const ground: Part = {
    itemId: '',
    shape: 'box',
    x: layout.width / 2,
    y: -0.08,
    z: layout.depth / 2,
    w: layout.width,
    h: 0.12,
    d: layout.depth,
    rotation: 0,
    surface: 'ground',
  };
  return [
    ground,
    ...layout.items.flatMap((item) => {
      if (item.kind === 'wall') return wallParts(item, layout.items, height);
      if (item.kind === 'room')
        return [
          local(item, 'floor', 0, -0.015, 0, item.w, 0.016, item.d, {
            ...tint(item),
            roomId: item.roomId ?? null,
          }),
        ];
      const parts = furniture(item);
      // The cut-away view slices tall stairs at the same level as the walls.
      return options.cutaway && item.kind === 'stairs'
        ? parts.filter((p) => p.y + p.h / 2 <= CUT_HEIGHT + 0.2)
        : parts;
    }),
  ];
}

// ---------------------------------------------------------------- walking

export interface Obstacle {
  x: number;
  y: number;
  w: number;
  d: number;
  rotation: number;
}

export const WALKER_RADIUS = 0.22;

/** What a walking person bumps into: wall pieces at body height (doorways stay open), glass and furniture. */
export function obstacles(layout: Layout): Obstacle[] {
  const walls = layout.items
    .filter((i) => i.kind === 'wall')
    .flatMap((wall) => wallParts(wall, layout.items, layout.wallHeight))
    .filter(
      (p) =>
        (p.surface === 'wall' || p.surface === 'glass') &&
        p.y - p.h / 2 < EYE_HEIGHT &&
        p.y + p.h / 2 > 0.3,
    )
    .map((p) => ({ x: p.x, y: p.z, w: p.w, d: p.d, rotation: p.rotation }));
  const solid = layout.items.filter(
    (i) => BED_KINDS.includes(i.kind) || ['wardrobe', 'table', 'stairs'].includes(i.kind),
  );
  return [...walls, ...solid.map(({ x, y, w, d, rotation }) => ({ x, y, w, d, rotation }))];
}

export function blocked(x: number, y: number, list: Obstacle[], radius = WALKER_RADIUS): boolean {
  return list.some((o) => {
    const r = (o.rotation * Math.PI) / 180;
    const dx = x - o.x;
    const dy = y - o.y;
    const lx = dx * Math.cos(r) + dy * Math.sin(r);
    const ly = -dx * Math.sin(r) + dy * Math.cos(r);
    const ox = Math.max(0, Math.abs(lx) - o.w / 2);
    const oy = Math.max(0, Math.abs(ly) - o.d / 2);
    return ox * ox + oy * oy < radius * radius;
  });
}

/** Moves in small steps, each axis on its own, so the walker slides along a surface and never tunnels through. */
export function walk(
  from: { x: number; y: number },
  dx: number,
  dy: number,
  list: Obstacle[],
): { x: number; y: number } {
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.05));
  let { x, y } = from;
  // Someone already touching an object (it was placed on them) may walk out of that one, not through others.
  const solid = list.filter((o) => !blocked(x, y, [o]));
  for (let i = 0; i < steps; i++) {
    if (!blocked(x + dx / steps, y, solid)) x += dx / steps;
    if (!blocked(x, y + dy / steps, solid)) y += dy / steps;
  }
  return { x, y };
}

/** The free spot nearest to the preferred one. */
export function freeSpot(x: number, y: number, list: Obstacle[]): { x: number; y: number } {
  for (let ring = 0; ring < 60; ring++)
    for (let i = 0; i < (ring ? 16 : 1); i++) {
      const a = (i / 16) * Math.PI * 2;
      const spot = { x: x + Math.cos(a) * ring * 0.25, y: y + Math.sin(a) * ring * 0.25 };
      if (!blocked(spot.x, spot.y, list, WALKER_RADIUS + 0.1)) return spot;
    }
  return { x, y };
}
