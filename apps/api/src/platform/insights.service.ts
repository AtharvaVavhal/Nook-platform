import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { physicalBedId } from '../common/stay-occupancy.js';
import { PrismaService } from '../database/prisma.service.js';
import { loadRuntimeConfig } from '../config.js';
import { isUuid } from './hostel.input.js';
import { stateOf, type HostelState } from './org-state.js';
import {
  summarize,
  type Inventory,
  type OrganizationStats,
  type PlatformStats,
  type PropertyStats,
} from './platform-stats.js';

export const STATES: readonly HostelState[] = ['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'DISABLED'];
const PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 100;
const STARTED = Date.now();

/** A page number or size from a query string; anything unusable becomes the default. */
export function whole(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'string' && /^\d{1,6}$/.test(value) ? Number(value) : NaN;
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback;
}

export function paginate<T>(rows: readonly T[], page: unknown, pageSize: unknown) {
  const size = whole(pageSize, PAGE_SIZE, MAX_PAGE_SIZE);
  const lastPage = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(whole(page, 1, 100000), lastPage);
  return {
    items: rows.slice((current - 1) * size, current * size),
    page: current,
    pageSize: size,
    total: rows.length,
  };
}

const matches = (text: string, search: string) => text.toLowerCase().includes(search);
const search = (query: unknown) =>
  typeof query === 'string' ? query.trim().slice(0, 100).toLowerCase() : '';

/** The allow-listed shapes. Every field a platform administrator sees about customers is spelled out here, once. */
const inventoryView = (i: Inventory) => ({
  rooms: i.rooms,
  bedCapacity: i.capacity,
  occupiedBeds: i.occupied,
  vacantBeds: i.vacant,
  outOfServiceBeds: i.outOfService,
  occupancyPercent: i.occupancyPercent,
});
const propertyView = (p: PropertyStats) => ({
  id: p.property.id,
  name: p.property.name,
  code: p.property.code,
  createdAt: p.property.createdAt,
  ...inventoryView(p.inventory),
});
const organizationView = (o: OrganizationStats) => ({
  id: o.organization.id,
  name: o.organization.name,
  state: o.organization.state,
  createdAt: o.organization.createdAt,
  propertyCount: o.properties.length,
  activeResidents: o.activeResidents,
  ...inventoryView(o.inventory),
});

/**
 * Read-only, cross-tenant counts for platform administrators. It selects ids, flags and counts only: no resident, booking,
 * document, agreement or money column is ever read here, so none can leak into a response.
 */
@Injectable()
export class InsightsService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async stats(): Promise<PlatformStats> {
    const db = this.prisma.db;
    const live = { archivedAt: null, floor: { archivedAt: null } };
    const [organizations, properties, rooms, beds, stays, residents] = await Promise.all([
      db.organization.findMany({
        select: {
          id: true,
          name: true,
          status: true,
          suspendedAt: true,
          pendingActivation: true,
          createdAt: true,
        },
      }),
      db.property.findMany({
        where: { archivedAt: null },
        select: { id: true, organizationId: true, name: true, code: true, createdAt: true },
      }),
      db.room.groupBy({
        by: ['propertyId'],
        where: { archivedAt: null, floor: { archivedAt: null } },
        _count: { _all: true },
      }),
      db.bed.findMany({
        where: { archivedAt: null, room: live },
        select: { id: true, propertyId: true, operationalStatus: true },
      }),
      db.checkIn.findMany({
        where: { status: 'ACTIVE', checkOut: null },
        select: {
          bedId: true,
          booking: {
            select: {
              effectiveAssignments: { select: { bedId: true, status: true, endAt: true } },
            },
          },
        },
      }),
      db.resident.groupBy({
        by: ['organizationId'],
        where: { status: 'ACTIVE' },
        _count: { _all: true },
      }),
    ]);
    const occupiedBedIds = new Set<string>();
    for (const stay of stays) {
      try {
        occupiedBedIds.add(physicalBedId({ bedId: stay.bedId, booking: stay.booking }));
      } catch {
        occupiedBedIds.add(stay.bedId); // inconsistent history counts as occupied, never as silently free
      }
    }
    return summarize({
      organizations: organizations.map((o) => ({
        id: o.id,
        name: o.name,
        state: stateOf(o),
        createdAt: o.createdAt,
      })),
      properties,
      roomsByProperty: new Map(rooms.map((r) => [r.propertyId, r._count._all])),
      beds: beds.map((b) => ({
        id: b.id,
        propertyId: b.propertyId,
        outOfService: b.operationalStatus === 'OUT_OF_SERVICE',
      })),
      occupiedBedIds,
      residentsByOrganization: new Map(residents.map((r) => [r.organizationId, r._count._all])),
    });
  }

  async overview() {
    const stats = await this.stats();
    const states = (state: HostelState) =>
      stats.organizations.filter((o) => o.organization.state === state).length;
    const { totals } = stats;
    return {
      asOf: new Date(),
      organizations: {
        total: stats.organizations.length,
        active: states('ACTIVE'),
        onboarding: states('ONBOARDING'),
        suspended: states('SUSPENDED'),
        disabled: states('DISABLED'),
      },
      properties: totals.properties,
      activeResidents: totals.activeResidents,
      ...inventoryView(totals),
      recentOrganizations: [...stats.organizations]
        .sort((a, b) => b.organization.createdAt.getTime() - a.organization.createdAt.getTime())
        .slice(0, 5)
        .map((o) => ({
          id: o.organization.id,
          name: o.organization.name,
          state: o.organization.state,
          createdAt: o.organization.createdAt,
          propertyCount: o.properties.length,
        })),
      // Not built until V2.6. Reported as unconfigured; never estimated.
      revenue: { status: 'NOT_CONFIGURED' as const },
      subscriptions: { status: 'NOT_CONFIGURED' as const },
    };
  }

  async organizations(query: unknown, state: unknown, page: unknown, pageSize: unknown) {
    const text = search(query);
    const stats = await this.stats();
    const rows = stats.organizations
      .filter((o) =>
        (STATES as readonly unknown[]).includes(state) ? o.organization.state === state : true,
      )
      .filter((o) => !text || matches(o.organization.name, text))
      .sort(
        (a, b) =>
          a.organization.name.localeCompare(b.organization.name) ||
          a.organization.id.localeCompare(b.organization.id),
      );
    const result = paginate(rows, page, pageSize);
    return { ...result, items: result.items.map(organizationView) };
  }

  async organization(id: string) {
    const found = isUuid(id)
      ? (await this.stats()).organizations.find((o) => o.organization.id === id)
      : undefined;
    if (!found) throw new NotFoundException({ code: 'NOT_FOUND' });
    return { ...organizationView(found), properties: found.properties.map(propertyView) };
  }

  async properties(query: unknown, organizationId: unknown, page: unknown, pageSize: unknown) {
    const text = search(query);
    const stats = await this.stats();
    const rows = stats.properties
      .filter((p) =>
        typeof organizationId === 'string' ? p.organization.id === organizationId : true,
      )
      .filter((p) => !text || matches(p.property.name, text) || matches(p.organization.name, text))
      .sort(
        (a, b) =>
          a.organization.name.localeCompare(b.organization.name) ||
          a.property.name.localeCompare(b.property.name) ||
          a.property.id.localeCompare(b.property.id),
      );
    const result = paginate(rows, page, pageSize);
    return {
      ...result,
      items: result.items.map((p) => ({
        ...propertyView(p),
        organization: { id: p.organization.id, name: p.organization.name },
      })),
    };
  }

  async health() {
    const started = Date.now();
    let database: 'ok' | 'unavailable' = 'ok';
    try {
      await this.prisma.db.organization.findFirst({ select: { id: true } });
    } catch {
      database = 'unavailable'; // never the driver's message: it can carry connection details
    }
    const config = loadRuntimeConfig();
    return {
      checkedAt: new Date(),
      api: {
        status: 'ok' as const,
        environment: config.appEnv,
        version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) ?? null,
        uptimeSeconds: Math.round((Date.now() - STARTED) / 1000),
      },
      database: { status: database, latencyMs: Date.now() - started },
      platform: { management: config.platformManagementEnabled === true },
      // The API cannot see the backup jobs. Backup status arrives in V2.5c.
      backups: { status: 'NOT_MONITORED' as const },
    };
  }
}
