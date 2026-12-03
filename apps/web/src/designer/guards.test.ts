import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lived, usedRooms } from './guards';
import { createItem, emptyLayout, type BedRecord } from './model';

test('removing a drawn bed is flagged only when someone occupies or has reserved it', () => {
  const layout = emptyLayout();
  const record = (id: string, state: BedRecord['state']): [string, BedRecord] => [
    id,
    { id, label: id, roomId: 'r', state, person: null },
  ];
  const beds = new Map([
    record('o', 'OCCUPIED'),
    record('a', 'AVAILABLE'),
    record('v', 'RESERVED'),
  ]);
  const occupied = { ...createItem('singleBed', 1, 1, layout), bedId: 'o' };
  const free = { ...createItem('singleBed', 3, 1, layout), bedId: 'a' };
  const bunk = { ...createItem('bunkBed', 5, 1, layout), bedId: 'a', upperBedId: 'v' };
  const plan = { ...layout, items: [occupied, free, bunk] };
  assert.deepEqual(
    lived(plan, new Set([occupied.id, free.id, bunk.id]), beds).map((i) => i.id),
    [occupied.id, bunk.id],
  );
  assert.deepEqual(lived(plan, new Set([free.id]), beds), []);
});

test('a room record drawn once is not offered to a second drawn room', () => {
  const layout = emptyLayout();
  const first = { ...createItem('room', 3, 3, layout), roomId: 'r1' };
  const second = createItem('room', 9, 3, layout);
  const plan = { ...layout, items: [first, second] };
  assert.deepEqual([...usedRooms(plan, second.id)], ['r1']);
  assert.deepEqual([...usedRooms(plan, first.id)], []);
});
