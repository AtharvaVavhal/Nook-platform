import assert from 'node:assert/strict';
import test from 'node:test';
import { blocked, freeSpot, obstacles, toParts, walk, wallParts } from './geometry';
import {
  align,
  attachToWall,
  commit,
  createItem,
  duplicateItems,
  emptyLayout,
  floorArea,
  fromUnit,
  redo,
  startHistory,
  joinedWall,
  toUnit,
  undo,
  wallBetween,
  wallEnds,
} from './model';

const layout = emptyLayout();
const wall = wallBetween({ x: 1, y: 1 }, { x: 5, y: 1 }, layout)!;

test('a wall is stored by centre, length and angle, and gives its end points back', () => {
  assert.deepEqual([wall.x, wall.y, wall.w, wall.rotation], [3, 1, 4, 0]);
  const upright = wallBetween({ x: 2, y: 1 }, { x: 2, y: 4 }, layout)!;
  assert.equal(upright.rotation, 90);
  const [a, b] = wallEnds(upright);
  assert.ok(Math.abs(a.y - 1) < 1e-9 && Math.abs(b.y - 4) < 1e-9);
  assert.equal(wallBetween({ x: 0, y: 0 }, { x: 0.1, y: 0 }, layout), null);
});

test('a door near a wall moves into it and stays inside its ends; far away it stays put', () => {
  const door = attachToWall({ ...createItem('door', 4.9, 1.3, layout) }, [wall]);
  assert.equal(door.y, 1);
  assert.ok(Math.abs(door.x - (5 - door.w / 2)) < 1e-9);
  const far = createItem('door', 3, 4, layout);
  assert.equal(attachToWall(far, [wall]), far);
});

test('3D walls leave a gap for a door and keep a sill and lintel around a window', () => {
  const door = attachToWall(createItem('door', 2, 1, layout), [wall]);
  const solid = (parts: ReturnType<typeof wallParts>, x: number, y: number) =>
    parts.some(
      (p) => p.surface === 'wall' && Math.abs(x - p.x) < p.w / 2 && Math.abs(y - p.y) < p.h / 2,
    );
  const withDoor = wallParts(wall, [wall, door], 3);
  assert.equal(solid(withDoor, door.x, 1), false);
  assert.equal(solid(withDoor, door.x, 2.5), true);
  assert.equal(solid(withDoor, 4, 1), true);
  const window = attachToWall(createItem('window', 4, 1, layout), [wall]);
  const withWindow = wallParts(wall, [wall, window], 3);
  assert.equal(solid(withWindow, window.x, 0.4), true);
  assert.equal(solid(withWindow, window.x, 1.5), false);
  assert.equal(solid(withWindow, window.x, 2.6), true);
  assert.ok(withWindow.some((p) => p.surface === 'glass'));
});

test('3D is built from the plan: parts follow the object and carry the bed they show', () => {
  const bunk = { ...createItem('bunkBed', 4, 6, layout), bedId: 'low', upperBedId: 'high' };
  const parts = toParts({ ...layout, items: [bunk] }, { cutaway: false });
  assert.ok(parts.some((p) => p.itemId === bunk.id && p.x === 4));
  assert.deepEqual(
    parts.filter((p) => p.surface === 'blanket').map((p) => p.bedId),
    ['low', 'high'],
  );
  const turned = toParts({ ...layout, items: [{ ...bunk, rotation: 90 }] }, { cutaway: false });
  assert.ok(turned.filter((p) => p.itemId === bunk.id).every((p) => p.rotation === 90));
});

test('walls that meet close their corner; a free end is not lengthened', () => {
  const side = wallBetween({ x: 1, y: 1 }, { x: 1, y: 4 }, layout)!;
  const joined = joinedWall(wall, [wall, side]);
  assert.ok(Math.abs(joined.w - (wall.w + wall.d / 2)) < 1e-9);
  assert.ok(Math.abs(joined.x - joined.w / 2 - (1 - wall.d / 2)) < 1e-9);
  assert.equal(joinedWall(wall, [wall]).w, wall.w);
});

test('walking stops at walls and furniture, passes through doorways and never tunnels', () => {
  const door = attachToWall(createItem('door', 2, 1, layout), [wall]);
  const bed = createItem('singleBed', 4, 3, layout);
  const list = obstacles({ ...layout, items: [wall, door, bed] });
  const stopped = walk({ x: 4, y: 2 }, 0, -5, list);
  assert.ok(stopped.y > 1.25 && stopped.y < 1.45, `stopped at ${stopped.y}`);
  assert.ok(walk({ x: door.x, y: 2 }, 0, -2, list).y < 0.5, 'through the doorway');
  assert.ok(walk({ x: 2.5, y: 3 }, 3, 0, list).x < 3.35, 'stopped by the bed');
  assert.equal(blocked(4, 3, list), true);
  const spot = freeSpot(4, 3, list);
  assert.equal(blocked(spot.x, spot.y, list), false);
});

test('undo, redo, duplicate, alignment, area and units', () => {
  const room = createItem('room', 5, 5, layout);
  let history = commit(startHistory(layout), { ...layout, items: [room] });
  history = undo(history);
  assert.equal(history.present.items.length, 0);
  history = redo(history);
  assert.equal(history.present.items.length, 1);
  assert.equal(floorArea(history.present), room.w * room.d);
  const linked = { ...createItem('singleBed', 1, 1, layout), bedId: 'b1', roomId: 'r1' };
  const copy = duplicateItems({ ...layout, items: [linked] }, new Set([linked.id]));
  const added = copy.layout.items[1]!;
  assert.notEqual(added.id, linked.id);
  assert.equal(added.bedId, undefined);
  assert.equal(added.roomId, undefined);
  const near = align({ ...room, id: 'x', x: 5.05, y: 9 }, [room]);
  assert.ok(Math.abs(near.dx + 0.05) < 1e-9);
  assert.equal(near.dy, 0);
  assert.equal(toUnit(1, 'ft'), 3.28);
  assert.ok(Math.abs(fromUnit(3.28084, 'ft') - 1) < 1e-9);
});
