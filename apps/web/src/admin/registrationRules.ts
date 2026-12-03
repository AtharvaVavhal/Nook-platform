import type { Bed, Floor, Property, Room } from '../ops/opsApi';

export const STATUS_LABELS: Record<string, string> = {
  SUBMITTED: 'Submitted',
  UNDER_REVIEW: 'Under review',
  CORRECTION_REQUIRED: 'Correction asked',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  DRAFT: 'Draft',
};

export const REASONS: Record<string, string> = {
  STALE_VERSION: 'Someone else changed or is approving this application. Refresh and look again.',
  BED_NOT_AVAILABLE: 'That bed is already booked for those dates. Choose another bed.',
  PHONE_NOT_AVAILABLE: 'This mobile number already has portal access elsewhere.',
  PHONE_ALREADY_IN_RECORDS: 'A resident with this number is already in your records.',
  RESIDENT_NOT_ACTIVE: 'That resident is not active.',
  RESIDENT_ALREADY_HAS_ACCESS: 'That resident already has access with another number.',
  STAY_ALREADY_CREATED_WITH_OTHER_DETAILS:
    'An earlier attempt created the booking. Choose the same bed and rent to finish it.',
  APPROVAL_ALREADY_STARTED: 'Approval has already created records. Finish approving instead.',
  OPENING_AMOUNT_ALREADY_RECORDED:
    'A different opening balance is already recorded. Use the same amount.',
};

export interface BedRow {
  id: string;
  label: string;
}

interface Inventory {
  properties: { list: () => Promise<Property[]> };
  floors: { list: (propertyId: string) => Promise<Floor[]> };
  rooms: { list: (propertyId: string) => Promise<Room[]> };
  beds: { list: (roomId: string) => Promise<Bed[]> };
}

/** Every in-service bed as "floor · room · bed". Whether it is free for the dates is decided by the server. */
export async function freeBeds(inventory: Inventory): Promise<BedRow[]> {
  const rows: BedRow[] = [];
  for (const property of (await inventory.properties.list()).filter((p) => !p.archivedAt)) {
    const [floors, rooms] = await Promise.all([
      inventory.floors.list(property.id),
      inventory.rooms.list(property.id),
    ]);
    const beds = await Promise.all(rooms.map((room) => inventory.beds.list(room.id)));
    rooms.forEach((room, index) => {
      const floor = floors.find((f) => f.id === room.floorId)?.label ?? '';
      for (const bed of beds[index] ?? [])
        if (bed.operationalStatus === 'IN_SERVICE')
          rows.push({
            id: bed.id,
            label: `${property.name} · ${floor} · Room ${room.label} · Bed ${bed.label}`,
          });
    });
  }
  return rows;
}
