import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { roleHasPermission } from '../auth/permissions.js';
import { physicalBedId } from '../common/stay-occupancy.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { assertLinks, parseLayout, type Layout } from './layout.rules.js';

type BedState = 'AVAILABLE' | 'OCCUPIED' | 'RESERVED' | 'UNAVAILABLE';

@Injectable()
export class LayoutService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async floor(organizationId: string, propertyId: string, floorId: string) {
    const floor = await this.prisma.db.floor.findFirst({
      where: { id: floorId, propertyId, organizationId, archivedAt: null },
      select: { id: true },
    });
    if (!floor) throw new NotFoundException('Floor not found');
  }

  private async records(organizationId: string, floorId: string) {
    const rooms = await this.prisma.db.room.findMany({
      where: { organizationId, floorId, archivedAt: null },
      select: { id: true, label: true },
      orderBy: { label: 'asc' },
    });
    const beds = await this.prisma.db.bed.findMany({
      where: { organizationId, archivedAt: null, roomId: { in: rooms.map((r) => r.id) } },
      select: { id: true, label: true, roomId: true, operationalStatus: true },
      orderBy: { label: 'asc' },
    });
    return { rooms, beds };
  }

  /** Who is in each bed right now, using the same rule as the rest of Nook (transfers move the physical bed). */
  private async occupancy(organizationId: string, bedIds: string[], showPeople: boolean) {
    const db = this.prisma.db;
    const open = await db.checkIn.findMany({
      where: { organizationId, status: 'ACTIVE', checkOut: null },
      select: {
        bedId: true,
        bookingId: true,
        resident: { select: { id: true, firstName: true, lastName: true } },
        booking: {
          select: {
            effectiveAssignments: { select: { bedId: true, status: true, endAt: true } },
          },
        },
      },
    });
    const wanted = new Set(bedIds);
    const occupied = new Map<
      string,
      { id: string; name: string; hasPhoto?: boolean; photoVersion?: number | null } | null
    >();
    for (const row of open) {
      let physical: string;
      try {
        physical = physicalBedId(row);
      } catch {
        physical = row.bedId; // Inconsistent history: shown as occupied rather than silently free.
      }
      if (!wanted.has(physical)) continue;
      const { id, firstName, lastName } = row.resident;
      occupied.set(physical, showPeople ? { id, name: `${firstName} ${lastName}`.trim() } : null);
    }
    if (showPeople) {
      const ids = [...occupied.values()].flatMap((p) => (p ? [p.id] : []));
      const photos = ids.length
        ? await db.residentPhoto.findMany({
            where: { organizationId, residentId: { in: ids }, removedAt: null },
            select: { residentId: true, uploadedAt: true },
          })
        : [];
      const byResident = new Map(photos.map((p) => [p.residentId, p.uploadedAt.getTime()]));
      for (const person of occupied.values())
        if (person) {
          person.hasPhoto = byResident.has(person.id);
          person.photoVersion = byResident.get(person.id) ?? null;
        }
    }
    const reserved = new Set(
      (
        await db.booking.findMany({
          where: {
            organizationId,
            bedId: { in: bedIds },
            status: 'CONFIRMED',
            endDate: { gt: new Date() },
            checkIns: { none: {} },
          },
          select: { bedId: true },
        })
      ).map((b) => b.bedId),
    );
    return { occupied, reserved };
  }

  async read(auth: AuthenticatedContext, propertyId: string, floorId: string) {
    const organizationId = auth.organizationId;
    await this.floor(organizationId, propertyId, floorId);
    const { rooms, beds } = await this.records(organizationId, floorId);
    const row = await this.prisma.db.hostelLayout.findFirst({ where: { organizationId, floorId } });
    const showPeople = roleHasPermission(auth.role, 'resident.read');
    const { occupied, reserved } = await this.occupancy(
      organizationId,
      beds.map((b) => b.id),
      showPeople,
    );
    return {
      draft: (row?.draft ?? null) as Layout | null,
      version: row?.version ?? 0,
      published: (row?.published ?? null) as Layout | null,
      publishedAt: row?.publishedAt ?? null,
      rooms,
      beds: beds.map((bed) => {
        const state: BedState = occupied.has(bed.id)
          ? 'OCCUPIED'
          : bed.operationalStatus === 'OUT_OF_SERVICE'
            ? 'UNAVAILABLE'
            : reserved.has(bed.id)
              ? 'RESERVED'
              : 'AVAILABLE';
        return {
          id: bed.id,
          label: bed.label,
          roomId: bed.roomId,
          state,
          person: occupied.get(bed.id) ?? null,
        };
      }),
    };
  }

  /** `version` is the one the editor loaded (0 for a new drawing): a stale save is refused, never merged. */
  async save(
    auth: AuthenticatedContext,
    propertyId: string,
    floorId: string,
    rawLayout: unknown,
    version: unknown,
  ) {
    const organizationId = auth.organizationId;
    await this.floor(organizationId, propertyId, floorId);
    const draft = parseLayout(rawLayout) as unknown as Prisma.InputJsonObject;
    const stale = () => new ConflictException({ code: 'STALE_VERSION' });
    if (version === 0) {
      const created = await this.prisma.db.hostelLayout.createMany({
        data: [{ organizationId, propertyId, floorId, draft }],
        skipDuplicates: true,
      });
      if (created.count !== 1) throw stale();
      return { version: 1 };
    }
    if (typeof version !== 'number' || !Number.isInteger(version)) throw stale();
    const updated = await this.prisma.db.hostelLayout.updateMany({
      where: { organizationId, floorId, version },
      data: { draft, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw stale();
    return { version: version + 1 };
  }

  /** Copies the saved draft to the published drawing. Rooms, beds, bookings and bills are not touched. */
  async publish(auth: AuthenticatedContext, propertyId: string, floorId: string, version: unknown) {
    const organizationId = auth.organizationId;
    await this.floor(organizationId, propertyId, floorId);
    const row = await this.prisma.db.hostelLayout.findFirst({ where: { organizationId, floorId } });
    if (!row || row.version !== version) throw new ConflictException({ code: 'STALE_VERSION' });
    const layout = parseLayout(row.draft);
    const { rooms, beds } = await this.records(organizationId, floorId);
    assertLinks(layout, new Set(rooms.map((r) => r.id)), new Set(beds.map((b) => b.id)));
    const publishedAt = new Date();
    await this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.hostelLayout.updateMany({
        where: { id: row.id, organizationId, version: row.version },
        data: { published: layout as unknown as Prisma.InputJsonObject, publishedAt },
      });
      if (updated.count !== 1) throw new ConflictException({ code: 'STALE_VERSION' });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: 'layout.published',
          targetType: 'floor',
          targetId: floorId,
          requestId: auditRequestId(),
          metadata: { version: row.version, items: layout.items.length },
        },
      });
    });
    return { version: row.version, publishedAt };
  }
}
