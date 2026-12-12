import { ConflictException, Inject, Injectable, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { isModuleEnabled, LIMIT_NOUN, type LimitKind } from './registry.js';

type Tx = Prisma.TransactionClient;

/** The beds that count towards a hostel's capacity: every bed that is not archived, in a room and floor that are not. */
export const liveBeds = (organizationId: string): Prisma.BedWhereInput => ({
  organizationId,
  archivedAt: null,
  room: { archivedAt: null, floor: { archivedAt: null } },
});

/** Current usage against each limit. Counts only; reads nothing about a resident. */
export async function usageOf(
  db: Pick<Tx, 'bed' | 'property' | 'membership'>,
  organizationId: string,
) {
  const [beds, properties, staff] = await Promise.all([
    db.bed.count({ where: liveBeds(organizationId) }),
    db.property.count({ where: { organizationId, archivedAt: null } }),
    db.membership.count({
      where: { organizationId, status: 'ACTIVE', user: { status: 'ACTIVE' } },
    }),
  ]);
  return { BEDS: beds, PROPERTIES: properties, STAFF: staff } satisfies Record<LimitKind, number>;
}

/**
 * Enforces contracted limits inside the transaction that creates the thing, so two requests cannot both take the last slot.
 * A per-hostel advisory lock serializes every creation of beds, properties and staff accounts for that hostel, whichever
 * route it comes from. Only NEW records are ever refused: lowering a limit below current usage deletes nothing and stops
 * nothing that already exists, and no check-in, payment or other operation on existing records goes through here.
 */
@Injectable()
export class LimitsService {
  async assertCanAdd(
    tx: Tx,
    organizationId: string,
    kind: LimitKind,
    adding: number,
  ): Promise<void> {
    if (adding <= 0) return;
    // The wait is bounded, like the organization gate's: a stuck holder becomes an error, not a hung request.
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`nook-limits:${organizationId}`}, 0))`;
    const org = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { bedCapacity: true, propertyLimit: true, staffLimit: true },
    });
    const limit =
      kind === 'BEDS'
        ? org?.bedCapacity
        : kind === 'PROPERTIES'
          ? org?.propertyLimit
          : org?.staffLimit;
    if (limit === null || limit === undefined) return; // unlimited
    const used = (await usageOf(tx, organizationId))[kind];
    if (used + adding > limit) {
      throw new ConflictException({
        code: 'LIMIT_REACHED',
        message: `This hostel has reached its limit of ${limit} ${LIMIT_NOUN[kind]}.`,
      });
    }
  }
}

/** Backend enforcement of module access. The UI hiding a menu is a convenience; this is the rule. */
@Injectable()
export class ModuleAccessService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async assertEnabled(organizationId: string, module: string): Promise<void> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { disabledModules: true },
    });
    if (!org || !isModuleEnabled(module, org.disabledModules)) {
      throw new ForbiddenException({
        code: 'MODULE_DISABLED',
        message: 'This part of Nook is not switched on for this hostel.',
      });
    }
  }
}
