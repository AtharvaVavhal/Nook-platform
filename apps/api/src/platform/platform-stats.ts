// Platform-wide counts, computed from ids and flags only. Nothing here can carry a resident name, phone, document or amount:
// the inputs do not contain one. The occupancy rule is the dashboard's own (an occupied bed that is out of service stays occupied).
import { occupancyPercent } from '../dashboard/dashboard.rules.js';
import type { HostelState } from './org-state.js';

export interface OrgFact {
  readonly id: string;
  readonly name: string;
  readonly state: HostelState;
  readonly createdAt: Date;
}
export interface PropertyFact {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly code: string;
  readonly createdAt: Date;
}
export interface BedFact {
  readonly id: string;
  readonly propertyId: string;
  readonly outOfService: boolean;
}
export interface Facts {
  readonly organizations: readonly OrgFact[];
  readonly properties: readonly PropertyFact[];
  readonly roomsByProperty: ReadonlyMap<string, number>;
  readonly beds: readonly BedFact[];
  /** Physical bed ids with an open stay. Ids that are not live beds are ignored. */
  readonly occupiedBedIds: ReadonlySet<string>;
  readonly residentsByOrganization: ReadonlyMap<string, number>;
}

export interface Inventory {
  readonly rooms: number;
  /** Live beds: every bed that is not archived. */
  readonly capacity: number;
  readonly occupied: number;
  /** Not occupied and in service. */
  readonly vacant: number;
  /** Out of service and not occupied. */
  readonly outOfService: number;
  readonly occupancyPercent: number;
}

const EMPTY: Inventory = {
  rooms: 0,
  capacity: 0,
  occupied: 0,
  vacant: 0,
  outOfService: 0,
  occupancyPercent: 0,
};

function add(a: Inventory, b: Inventory): Inventory {
  const capacity = a.capacity + b.capacity;
  const occupied = a.occupied + b.occupied;
  return {
    rooms: a.rooms + b.rooms,
    capacity,
    occupied,
    vacant: a.vacant + b.vacant,
    outOfService: a.outOfService + b.outOfService,
    occupancyPercent: occupancyPercent(occupied, capacity),
  };
}

export interface PropertyStats {
  readonly property: PropertyFact;
  readonly inventory: Inventory;
}
export interface OrganizationStats {
  readonly organization: OrgFact;
  readonly properties: readonly PropertyStats[];
  readonly inventory: Inventory;
  readonly activeResidents: number;
}
export interface PlatformStats {
  readonly organizations: readonly OrganizationStats[];
  readonly properties: readonly (PropertyStats & { readonly organization: OrgFact })[];
  /** Everything except disabled organizations. */
  readonly totals: Inventory & { readonly activeResidents: number; readonly properties: number };
}

export function summarize(facts: Facts): PlatformStats {
  const byProperty = new Map<string, Inventory>();
  for (const property of facts.properties) {
    byProperty.set(property.id, {
      ...EMPTY,
      rooms: facts.roomsByProperty.get(property.id) ?? 0,
    });
  }
  for (const bed of facts.beds) {
    const current = byProperty.get(bed.propertyId);
    if (!current) continue; // a bed whose property is archived or unknown is not counted
    const occupied = facts.occupiedBedIds.has(bed.id);
    const capacity = current.capacity + 1;
    const occupiedCount = current.occupied + (occupied ? 1 : 0);
    byProperty.set(bed.propertyId, {
      ...current,
      capacity,
      occupied: occupiedCount,
      vacant: current.vacant + (!occupied && !bed.outOfService ? 1 : 0),
      outOfService: current.outOfService + (!occupied && bed.outOfService ? 1 : 0),
      occupancyPercent: occupancyPercent(occupiedCount, capacity),
    });
  }
  const organizations = facts.organizations.map((organization): OrganizationStats => {
    const properties = facts.properties
      .filter((p) => p.organizationId === organization.id)
      .map((property) => ({ property, inventory: byProperty.get(property.id) ?? EMPTY }))
      .sort(
        (a, b) =>
          a.property.name.localeCompare(b.property.name) ||
          a.property.id.localeCompare(b.property.id),
      );
    return {
      organization,
      properties,
      inventory: properties.reduce((sum, p) => add(sum, p.inventory), EMPTY),
      activeResidents: facts.residentsByOrganization.get(organization.id) ?? 0,
    };
  });
  const byOrganization = new Map(organizations.map((o) => [o.organization.id, o]));
  const counted = organizations.filter((o) => o.organization.state !== 'DISABLED');
  const inventory = counted.reduce((sum, o) => add(sum, o.inventory), EMPTY);
  return {
    organizations,
    properties: facts.properties.flatMap((property) => {
      const owner = byOrganization.get(property.organizationId);
      return owner
        ? [
            {
              property,
              inventory: byProperty.get(property.id) ?? EMPTY,
              organization: owner.organization,
            },
          ]
        : [];
    }),
    totals: {
      ...inventory,
      activeResidents: counted.reduce((sum, o) => sum + o.activeResidents, 0),
      properties: counted.reduce((sum, o) => sum + o.properties.length, 0),
    },
  };
}
