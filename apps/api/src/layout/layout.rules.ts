import { BadRequestException } from '@nestjs/common';

export const LAYOUT_KINDS = [
  'wall',
  'room',
  'door',
  'window',
  'singleBed',
  'doubleBed',
  'bunkBed',
  'bathroom',
  'stairs',
  'table',
  'wardrobe',
] as const;
const BEDS = new Set<string>(['singleBed', 'doubleBed', 'bunkBed']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_ITEMS = 1500;

export interface LayoutItem {
  id: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  w: number;
  d: number;
  h: number;
  rotation: number;
  color?: string;
  roomId?: string;
  bedId?: string;
  upperBedId?: string;
}

export interface Layout {
  schemaVersion: 1;
  width: number;
  depth: number;
  wallHeight: number;
  items: LayoutItem[];
}

const invalid = (field: string) => new BadRequestException({ code: 'INVALID_LAYOUT', field });

function number(value: unknown, min: number, max: number, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
    throw invalid(field);
  return value;
}

/** Rebuilds the layout from known fields only, so nothing unexpected is ever stored. */
export function parseLayout(raw: unknown): Layout {
  const input = raw as Partial<Layout> | null;
  if (!input || typeof input !== 'object' || input.schemaVersion !== 1)
    throw invalid('schemaVersion');
  if (!Array.isArray(input.items) || input.items.length > MAX_ITEMS) throw invalid('items');
  const ids = new Set<string>();
  const linked = new Set<string>();
  const linkedRooms = new Set<string>();
  const items = input.items.map((item, index) => {
    const at = `items[${index}]`;
    if (!item || typeof item !== 'object') throw invalid(at);
    if (typeof item.id !== 'string' || !UUID.test(item.id) || ids.has(item.id))
      throw invalid(`${at}.id`);
    ids.add(item.id);
    if (!(LAYOUT_KINDS as readonly string[]).includes(item.kind)) throw invalid(`${at}.kind`);
    if (typeof item.name !== 'string' || item.name.length > 60) throw invalid(`${at}.name`);
    const out: LayoutItem = {
      id: item.id,
      kind: item.kind,
      name: item.name,
      x: number(item.x, -50, 250, `${at}.x`),
      y: number(item.y, -50, 250, `${at}.y`),
      w: number(item.w, 0.05, 200, `${at}.w`),
      d: number(item.d, 0.02, 200, `${at}.d`),
      h: number(item.h, 0, 10, `${at}.h`),
      rotation: number(item.rotation, -360, 360, `${at}.rotation`),
    };
    if (item.color !== undefined) {
      if (typeof item.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(item.color))
        throw invalid(`${at}.color`);
      out.color = item.color;
    }
    for (const key of ['roomId', 'bedId', 'upperBedId'] as const) {
      const value = item[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || !UUID.test(value)) throw invalid(`${at}.${key}`);
      if (key !== 'roomId') {
        if (!BEDS.has(item.kind) || (key === 'upperBedId' && item.kind !== 'bunkBed'))
          throw invalid(`${at}.${key}`);
        if (linked.has(value)) throw new BadRequestException({ code: 'BED_LINKED_TWICE' });
        linked.add(value);
      }
      if (key === 'roomId') {
        if (linkedRooms.has(value)) throw new BadRequestException({ code: 'ROOM_LINKED_TWICE' });
        linkedRooms.add(value);
      }
      out[key] = value;
    }
    return out;
  });
  return {
    schemaVersion: 1,
    width: number(input.width, 2, 200, 'width'),
    depth: number(input.depth, 2, 200, 'depth'),
    wallHeight: number(input.wallHeight, 2, 6, 'wallHeight'),
    items,
  };
}

/** Every linked room and bed must be a current record of this floor. */
export function assertLinks(layout: Layout, roomIds: Set<string>, bedIds: Set<string>): void {
  for (const item of layout.items) {
    if (item.roomId && !roomIds.has(item.roomId))
      throw new BadRequestException({ code: 'ROOM_NOT_ON_THIS_FLOOR', itemId: item.id });
    for (const bedId of [item.bedId, item.upperBedId])
      if (bedId && !bedIds.has(bedId))
        throw new BadRequestException({ code: 'BED_NOT_ON_THIS_FLOOR', itemId: item.id });
  }
}
