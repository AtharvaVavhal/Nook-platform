import assert from 'node:assert/strict';
import test from 'node:test';
import { freeBeds } from './registrationRules';

test('beds are listed with their floor and room, skipping archived properties and out-of-service beds', async () => {
  const rows = await freeBeds({
    properties: {
      list: async () =>
        [
          { id: 'p', name: 'Main', archivedAt: null },
          { id: 'old', name: 'Old', archivedAt: '2026-01-01' },
        ] as never,
    },
    floors: { list: async () => [{ id: 'f', label: 'Ground' }] as never },
    rooms: { list: async () => [{ id: 'r', label: '1', floorId: 'f' }] as never },
    beds: {
      list: async () =>
        [
          { id: 'a', label: 'A', operationalStatus: 'IN_SERVICE' },
          { id: 'b', label: 'B', operationalStatus: 'OUT_OF_SERVICE' },
        ] as never,
    },
  });
  assert.deepEqual(rows, [{ id: 'a', label: 'Main · Ground · Room 1 · Bed A' }]);
});
