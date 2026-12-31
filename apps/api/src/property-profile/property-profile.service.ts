import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma, PropertyProfile } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { PROFILE_FIELDS, parsePropertyProfile } from './property-profile.input.js';

type Db = Pick<Prisma.TransactionClient, 'property'>;

/**
 * The address and official contact number of a property. Only an owner reads or writes it, until managers can be limited to
 * particular properties (Nook ID phase 2). The organisation always comes from the session, and another hostel's property, or
 * an archived one, is simply not found.
 */
@Injectable()
export class PropertyProfileService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async property(db: Db, organizationId: string, propertyId: string) {
    const property = await db.property.findFirst({
      where: { id: propertyId, organizationId, archivedAt: null },
      select: { id: true, name: true, profile: true },
    });
    if (!property) throw new NotFoundException({ code: 'NOT_FOUND' });
    return property;
  }

  async read(auth: AuthenticatedContext, propertyId: string) {
    ownerOnly(auth);
    const property = await this.property(this.prisma.db, auth.organizationId, propertyId);
    return view(property.id, property.name, property.profile);
  }

  async save(auth: AuthenticatedContext, propertyId: string, body: unknown) {
    // Before the body is looked at: a caller who may not write learns nothing from validation.
    ownerOnly(auth);
    const input = parsePropertyProfile(body);
    const organizationId = auth.organizationId;
    return this.prisma.db.$transaction(async (tx) => {
      // One writer at a time per property, so two first saves cannot collide and the audit entry names what really changed.
      // An advisory lock, not a row lock: rooms, bookings and every other property operation are never held up.
      await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`nook-property-profile:${propertyId}`}, 0))`;
      const property = await this.property(tx, organizationId, propertyId);
      const before = property.profile;
      const changed = PROFILE_FIELDS.filter((field) => (before?.[field] ?? null) !== input[field]);
      if (before && changed.length === 0) return view(property.id, property.name, before);
      const data = { ...input, updatedByUserId: auth.userId };
      const saved = await tx.propertyProfile.upsert({
        where: { propertyId_organizationId: { propertyId, organizationId } },
        create: { ...data, propertyId, organizationId },
        update: data,
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: before ? 'property_profile.updated' : 'property_profile.created',
          targetType: 'property',
          targetId: propertyId,
          requestId: auditRequestId(),
          // Field names only: the address and number are not copied into the audit trail.
          metadata: { changed },
        },
      });
      return view(property.id, property.name, saved);
    });
  }
}

/** The inventory permissions on these routes also admit managers, so the owner rule is enforced here. */
function ownerOnly(auth: AuthenticatedContext) {
  if (auth.role !== 'OWNER') throw new ForbiddenException({ code: 'INSUFFICIENT_ROLE' });
}

/** `complete` is what a later phase will require before issuing anything that prints the address. */
function view(propertyId: string, propertyName: string, profile: PropertyProfile | null) {
  return {
    propertyId,
    propertyName,
    complete: profile !== null,
    profile: profile && {
      displayName: profile.displayName,
      addressLine1: profile.addressLine1,
      addressLine2: profile.addressLine2,
      city: profile.city,
      state: profile.state,
      pinCode: profile.pinCode,
      contactPhone: profile.contactPhone,
      updatedAt: profile.updatedAt.toISOString(),
    },
  };
}
