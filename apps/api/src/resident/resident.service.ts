import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { auditRequestId } from '../observability/request-context.js';
import { rentDueDay } from '../finance/finance.util.js';
import { currentMonth, rentForMonth, RENT_CHANGE_SELECT } from '../finance/price.rules.js';
import { setupSheet } from './financial-setup.rules.js';
import { PrismaService } from '../database/prisma.service.js';
import { pickResidentFields } from './resident.fields.js';
import { parsePagination } from '../common/ids.js';
import { asQuery, queryEnum, queryText, queryUuid } from '../common/input.js';
import { activeBedOccupancyWhere, physicalBedId } from '../common/stay-occupancy.js';
import {
  completionPercent,
  onboardingStatus,
  ONBOARDING_STATUSES,
} from './onboarding-tracker.rules.js';
import { CreateResidentDto, UpdateResidentDto } from './resident.dto.js';
import type { Prisma } from '../generated/client.js';
import { CorrectionError } from '../corrections/corrections.rules.js';
import { endResidentPortalAccess } from '../resident-auth/resident-access.js';
import { isMinor, photoStatus } from '../resident-self/profile.rules.js';

const RESIDENT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
const DOCUMENT_STATUSES = ['PENDING', 'VERIFIED', 'REJECTED'] as const;

@Injectable()
export class ResidentService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async create(organizationId: string, dto: CreateResidentDto) {
    return this.prisma.db.resident.create({
      // Only allow-listed fields; the organization is always the session's.
      data: { ...pickResidentFields(dto, false), organizationId } as never,
    });
  }

  async findAll(organizationId: string, rawQuery: unknown) {
    // Filters arrive as text: an unknown status is a 400, never a database error.
    const query = asQuery(rawQuery);
    const search = queryText(query, 'search');
    const status = queryEnum(query, 'status', RESIDENT_STATUSES);
    const documentVerificationStatus = queryEnum(
      query,
      'documentVerificationStatus',
      DOCUMENT_STATUSES,
    );
    const { page: rawPage, limit: rawLimit } = query;
    const { page, limit } = parsePagination(rawPage, rawLimit);
    const tracked = queryEnum(query, 'onboardingStatus', ONBOARDING_STATUSES);
    const eligibleOnly = queryEnum(query, 'eligible', ['true']) === 'true';
    const missingPhoto = queryEnum(query, 'missingPhoto', ['true']) === 'true';
    const place = await this.placeWhere(organizationId, query);
    const where: Prisma.ResidentWhereInput = { organizationId };
    // Every optional filter goes into one AND list, so none can overwrite another (search already uses OR).
    const and: Prisma.ResidentWhereInput[] = [];

    if (search) {
      where.OR = [
        { firstName: { contains: search, mode: 'insensitive' } },
        { lastName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { phone: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (status) where.status = status;
    if (documentVerificationStatus) where.documentVerificationStatus = documentVerificationStatus;
    const eligible = eligibleWhere(organizationId);
    if (tracked === 'NOT_APPLICABLE') and.push({ NOT: eligible });
    // "Eligible only" together with "Not applicable" is a contradiction and matches nobody, as it should.
    if ((tracked && tracked !== 'NOT_APPLICABLE') || eligibleOnly) and.push(eligible);
    if (tracked === 'NOT_STARTED') and.push({ portalOnboarding: { is: null } });
    if (tracked === 'IN_PROGRESS') and.push({ portalOnboarding: { is: { completedAt: null } } });
    if (tracked === 'COMPLETED')
      and.push({ portalOnboarding: { is: { completedAt: { not: null } } } });
    if (missingPhoto)
      and.push({ OR: [{ photo: { is: null } }, { photo: { is: { removedAt: { not: null } } } }] });
    if (place) and.push(place);
    if (and.length) where.AND = and;

    const [items, total] = await Promise.all([
      this.prisma.db.resident.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          photo: { select: { uploadedAt: true, removedAt: true } },
          profile: { select: { guardianConsentRecordedAt: true } },
          portalOnboarding: { select: { step: true, completedAt: true } },
          admissions: {
            where: { organizationId, status: 'ADMITTED' },
            take: 1,
            select: { id: true },
          },
          portalAccounts: {
            where: { organizationId, status: 'ACTIVE' },
            take: 1,
            select: { id: true },
          },
        },
      }),
      this.prisma.db.resident.count({ where }),
    ]);
    const policy = await this.photoPolicy(organizationId);
    const places = await this.currentPlaces(
      organizationId,
      items.map((r) => r.id),
    );

    return {
      items: items.map((row) => {
        const { portalOnboarding, admissions, portalAccounts, ...rest } = row;
        const isEligible =
          rest.status === 'ACTIVE' && admissions.length > 0 && portalAccounts.length > 0;
        const state = onboardingStatus(isEligible, portalOnboarding);
        const placeOf = places.get(row.id);
        return {
          ...withPhotoStatus(withPhotoFlag(rest), policy),
          onboardingStatus: state,
          onboardingStep: state === 'IN_PROGRESS' ? (portalOnboarding?.step ?? null) : null,
          onboardingCompletedAt: portalOnboarding?.completedAt?.toISOString() ?? null,
          propertyName: placeOf?.propertyName ?? null,
          floorLabel: placeOf?.floorLabel ?? null,
        };
      }),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /** Counts for the tracker cards: eligible residents only, optionally within one property or floor. */
  async onboardingSummary(organizationId: string, rawQuery: unknown) {
    const query = asQuery(rawQuery);
    const place = await this.placeWhere(organizationId, query);
    const base: Prisma.ResidentWhereInput = {
      AND: [eligibleWhere(organizationId), ...(place ? [place] : [])],
    };
    const db = this.prisma.db.resident;
    const [eligible, completed, inProgress] = await Promise.all([
      db.count({ where: base }),
      db.count({
        where: { AND: [base, { portalOnboarding: { is: { completedAt: { not: null } } } }] },
      }),
      db.count({ where: { AND: [base, { portalOnboarding: { is: { completedAt: null } } }] } }),
    ]);
    return {
      eligible,
      notStarted: eligible - completed - inProgress,
      inProgress,
      completed,
      completionPercent: completionPercent(completed, eligible),
    };
  }

  /**
   * Residents whose current (physical, transfer-aware) bed is in the chosen property or floor, by the same rule the layout and
   * dashboard use. Null when no place filter was given. A property or floor of another organization matches no bed.
   */
  /**
   * Billing eligibility is a current stay (an active check-in on a confirmed booking). Portal access and resident status
   * play no part, matching how invoices are generated.
   */
  private async currentStays(organizationId: string, resident: Prisma.ResidentWhereInput[]) {
    const stays = await this.prisma.db.checkIn.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        checkOut: null,
        booking: { status: 'CONFIRMED' },
        ...(resident.length ? { resident: { AND: resident } } : {}),
      },
      orderBy: [
        { resident: { firstName: 'asc' } },
        { resident: { lastName: 'asc' } },
        { id: 'asc' },
      ],
      select: {
        residentId: true,
        bedId: true,
        resident: { select: { firstName: true, lastName: true } },
        booking: {
          select: {
            id: true,
            monthlyPrice: true,
            priceRevisions: { select: RENT_CHANGE_SELECT },
            financialSetupPending: true,
            financialSetup: true,
            billingFromMonth: true,
            effectiveAssignments: { select: { bedId: true, status: true, endAt: true } },
          },
        },
      },
    });
    return stays.map((stay) => {
      let currentBedId = stay.bedId;
      try {
        currentBedId = physicalBedId(stay);
      } catch {
        // Inconsistent history: show the recorded bed, never fail the page.
      }
      return { ...stay, currentBedId };
    });
  }

  private async bedLabels(organizationId: string, bedIds: string[]) {
    const beds = await this.prisma.db.bed.findMany({
      where: { organizationId, id: { in: [...new Set(bedIds)] } },
      select: {
        id: true,
        label: true,
        room: {
          select: {
            label: true,
            floor: {
              select: { label: true, ordinal: true, property: { select: { name: true } } },
            },
          },
        },
      },
    });
    return new Map(
      beds.map((bed) => [
        bed.id,
        {
          propertyName: bed.room.floor.property.name,
          floorLabel: bed.room.floor.label,
          floorOrdinal: bed.room.floor.ordinal,
          roomLabel: bed.room.label,
          bedLabel: bed.label,
        },
      ]),
    );
  }

  private ownerOnly(auth: AuthenticatedContext): void {
    if (auth.role !== 'OWNER')
      throw new ForbiddenException('Only the owner may manage financial setup');
  }

  /** Counts follow property and floor only; the list also follows status and search. */
  async financialSetupTracker(auth: AuthenticatedContext, rawQuery: unknown) {
    this.ownerOnly(auth);
    const organizationId = auth.organizationId;
    const query = asQuery(rawQuery);
    const search = queryText(query, 'search')?.trim();
    const status = queryEnum(query, 'setupStatus', ['PENDING', 'COMPLETED']);
    const { page, limit } = parsePagination(query.page, query.limit);
    const place = await this.placeWhere(organizationId, query);
    const placed = place ? [place] : [];
    const all = await this.currentStays(organizationId, placed);
    const matching = search
      ? await this.currentStays(organizationId, [
          ...placed,
          // Every word must match somewhere, so "first last" finds the person.
          ...search.split(/\s+/).map((word) => ({
            OR: [
              { firstName: { contains: word, mode: 'insensitive' as const } },
              { lastName: { contains: word, mode: 'insensitive' as const } },
              { phone: { contains: word } },
            ],
          })),
        ])
      : all;
    const filtered = status
      ? matching.filter((stay) => stay.booking.financialSetupPending === (status === 'PENDING'))
      : matching;
    const shown = filtered.slice((page - 1) * limit, page * limit);
    const labels = await this.bedLabels(
      organizationId,
      shown.map((stay) => stay.currentBedId),
    );
    const pending = all.filter((stay) => stay.booking.financialSetupPending).length;
    return {
      summary: {
        eligible: all.length,
        pending,
        completed: all.length - pending,
        readinessPercent: completionPercent(all.length - pending, all.length),
      },
      items: shown.map((stay) => {
        const bed = labels.get(stay.currentBedId);
        const done = !stay.booking.financialSetupPending;
        return {
          residentId: stay.residentId,
          bookingId: stay.booking.id,
          residentName: `${stay.resident.firstName} ${stay.resident.lastName}`.trim(),
          propertyName: bed?.propertyName ?? null,
          floorLabel: bed?.floorLabel ?? null,
          roomLabel: bed?.roomLabel ?? null,
          bedLabel: bed?.bedLabel ?? null,
          setupStatus: done ? 'COMPLETED' : 'PENDING',
          monthlyRent: done
            ? (rentForMonth(
                stay.booking.monthlyPrice,
                stay.booking.priceRevisions,
                currentMonth(),
              )?.toFixed(2) ?? null)
            : null,
          billingFromMonth: stay.booking.billingFromMonth?.toISOString().slice(0, 7) ?? null,
          rentDueDay: done ? rentDueDay(stay.booking.financialSetup) : null,
        };
      }),
      total: filtered.length,
      page,
      limit,
      totalPages: Math.ceil(filtered.length / limit),
    };
  }

  /** The importer's sheet for everyone still pending. It carries names, so each download is recorded. */
  async financialSetupSheet(auth: AuthenticatedContext) {
    this.ownerOnly(auth);
    const organizationId = auth.organizationId;
    const pending = (await this.currentStays(organizationId, [])).filter(
      (stay) => stay.booking.financialSetupPending,
    );
    const labels = await this.bedLabels(
      organizationId,
      pending.map((stay) => stay.currentBedId),
    );
    const rows = pending.map((stay) => {
      const bed = labels.get(stay.currentBedId);
      return {
        bookingId: stay.booking.id,
        residentId: stay.residentId,
        residentName: `${stay.resident.firstName} ${stay.resident.lastName}`.trim(),
        floorLabel: bed?.floorLabel ?? '',
        floorOrdinal: bed?.floorOrdinal ?? 0,
        roomLabel: bed?.roomLabel ?? '',
        bedLabel: bed?.bedLabel ?? '',
      };
    });
    const natural = new Intl.Collator('en', { numeric: true });
    rows.sort(
      (a, b) =>
        a.floorOrdinal - b.floorOrdinal ||
        natural.compare(a.roomLabel, b.roomLabel) ||
        natural.compare(a.bedLabel, b.bedLabel),
    );
    await this.prisma.db.auditEvent.create({
      data: {
        organizationId,
        actorUserId: auth.userId,
        action: 'finance.setup_sheet.downloaded',
        targetType: 'organization',
        targetId: organizationId,
        requestId: auditRequestId(),
        metadata: { rows: rows.length },
      },
    });
    return {
      filename: 'financial-setup.csv',
      rows: rows.length,
      content: setupSheet(rows),
    };
  }

  private async placeWhere(
    organizationId: string,
    query: ReturnType<typeof asQuery>,
  ): Promise<Prisma.ResidentWhereInput | null> {
    const propertyId = queryUuid(query, 'propertyId');
    const floorId = queryUuid(query, 'floorId');
    if (!propertyId && !floorId) return null;
    const beds = await this.prisma.db.bed.findMany({
      where: {
        organizationId,
        ...(propertyId ? { propertyId } : {}),
        ...(floorId ? { room: { floorId } } : {}),
      },
      select: { id: true },
    });
    return {
      checkIns: {
        some: activeBedOccupancyWhere(
          organizationId,
          beds.map((b) => b.id),
        ),
      },
    };
  }

  /** Property and floor of each listed resident's current bed: two queries for the whole page, no per-row lookups. */
  private async currentPlaces(organizationId: string, residentIds: string[]) {
    const out = new Map<string, { propertyName: string; floorLabel: string }>();
    if (!residentIds.length) return out;
    const db = this.prisma.db;
    const stays = await db.checkIn.findMany({
      where: { organizationId, status: 'ACTIVE', checkOut: null, residentId: { in: residentIds } },
      select: {
        residentId: true,
        bedId: true,
        booking: {
          select: { effectiveAssignments: { select: { bedId: true, status: true, endAt: true } } },
        },
      },
    });
    const bedOf = new Map<string, string>();
    for (const stay of stays) {
      try {
        bedOf.set(stay.residentId, physicalBedId(stay));
      } catch {
        bedOf.set(stay.residentId, stay.bedId); // inconsistent history: show the recorded bed, never fail the page
      }
    }
    const beds = await db.bed.findMany({
      where: { organizationId, id: { in: [...new Set(bedOf.values())] } },
      select: {
        id: true,
        room: {
          select: { floor: { select: { label: true, property: { select: { name: true } } } } },
        },
      },
    });
    const byBed = new Map(beds.map((b) => [b.id, b.room.floor]));
    for (const [residentId, bedId] of bedOf) {
      const floor = byBed.get(bedId);
      if (floor)
        out.set(residentId, { propertyName: floor.property.name, floorLabel: floor.label });
    }
    return out;
  }

  /** The resident as the owner portal shows it: the record plus whether a photograph exists (never the image or its location). */
  async findOneForDisplay(organizationId: string, id: string) {
    const resident = await this.prisma.db.resident.findFirst({
      where: { id, organizationId },
      include: {
        photo: { select: { uploadedAt: true, removedAt: true } },
        profile: { select: { guardianConsentRecordedAt: true } },
      },
    });
    if (!resident) throw new NotFoundException('Resident not found');
    return withPhotoStatus(withPhotoFlag(resident), await this.photoPolicy(organizationId));
  }

  /** The hostel's photograph policy as stored. The owner portal reports against the policy itself, not against whether storage is switched on. */
  private async photoPolicy(organizationId: string) {
    const org = await this.prisma.db.organization.findFirst({
      where: { id: organizationId },
      select: { residentPhotoPolicy: true },
    });
    return org?.residentPhotoPolicy ?? 'OPTIONAL';
  }

  async findOne(organizationId: string, id: string) {
    const resident = await this.prisma.db.resident.findFirst({
      where: { id, organizationId },
    });
    if (!resident) throw new NotFoundException('Resident not found');
    return resident;
  }

  async update(organizationId: string, id: string, dto: UpdateResidentDto) {
    await this.findOne(organizationId, id);
    // Allow-listed fields only: a body can never carry organizationId, id or timestamps into the update.
    const data = pickResidentFields(dto, true);
    // firstName / lastName change only through an approved correction (specification v1.3 section 4). The whole request is
    // refused before the archive branch can partially apply it.
    if (data.firstName !== undefined || data.lastName !== undefined) {
      throw new CorrectionError(
        409,
        'CORRECTION_REQUIRED',
        'A resident name changes only through an approved correction. Use POST /corrections.',
      );
    }
    // Archiving a resident goes through the same guarded path as DELETE, however it is requested.
    if ((data as { status?: string }).status === 'ARCHIVED') {
      return this.archiveGuarded(organizationId, id, data as Record<string, unknown>);
    }
    // Making a resident INACTIVE ends their portal access in the same transaction as the status change.
    if ((data as { status?: string }).status === 'INACTIVE') {
      return this.prisma.db.$transaction(async (tx) => {
        const updated = await tx.resident.update({ where: { id }, data: data as never });
        await endResidentPortalAccess(tx, { organizationId, residentId: id }, 'RESIDENT_INACTIVE');
        return updated;
      });
    }
    return this.prisma.db.resident.update({
      where: { id },
      data: data as never,
    });
  }

  /**
   * "Deleting" a resident archives it. A resident is referenced by bookings, admissions, check-ins,
   * invoices and payments (all ON DELETE RESTRICT) and by converted enquiries, and the runtime database
   * role has no DELETE privilege, so a hard delete could only ever fail or, worse, drop history.
   * Archiving keeps every record and is idempotent; billing follows stays, never resident status.
   */
  async archive(organizationId: string, id: string) {
    await this.findOne(organizationId, id);
    return this.archiveGuarded(organizationId, id, {});
  }

  /**
   * Archives a resident unless they are checked in right now (409). The check runs under the resident
   * row lock: the no-op write below takes it, and check-in locks the same row (`FOR UPDATE`) before it
   * re-reads its facts, so an archive and a check-in cannot both succeed. An already archived resident
   * is left alone (idempotent), and other fields in the same request are still applied.
   */
  private async archiveGuarded(
    organizationId: string,
    id: string,
    fields: Record<string, unknown>,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      const locked = await tx.resident.updateMany({
        where: { id, organizationId },
        data: { updatedAt: new Date() },
      });
      if (locked.count !== 1) throw new NotFoundException('Resident not found');
      const current = await tx.resident.findFirstOrThrow({ where: { id, organizationId } });
      if (current.status !== 'ARCHIVED') {
        const active = await tx.checkIn.findFirst({
          where: { residentId: id, organizationId, status: 'ACTIVE' },
          select: { id: true },
        });
        if (active) {
          throw new ConflictException(
            'This resident is currently checked in. Check them out before archiving.',
          );
        }
      }
      const archived = await tx.resident.update({
        where: { id },
        data: { ...fields, status: 'ARCHIVED' } as never,
      });
      // Same transaction: the archive and the end of portal access commit together or not at all (also when already archived).
      await endResidentPortalAccess(tx, { organizationId, residentId: id }, 'RESIDENT_ARCHIVED');
      return archived;
    });
  }
}

/** Same three conditions as the resident onboarding flow (`eligible()` in onboarding.service.ts). */
function eligibleWhere(organizationId: string): Prisma.ResidentWhereInput {
  return {
    status: 'ACTIVE',
    admissions: { some: { organizationId, status: 'ADMITTED' } },
    portalAccounts: { some: { organizationId, status: 'ACTIVE' } },
  };
}

/**
 * Adds `photoStatus` for the owner directory and profile. Only an ACTIVE resident can be "missing" a required photograph: an
 * archived or inactive one is not chased. The guardian consent detail is used for the status and is not passed on.
 */
function withPhotoStatus<
  T extends {
    hasPhoto: boolean;
    status: string;
    dateOfBirth: Date | null;
    profile?: { guardianConsentRecordedAt: Date | null } | null;
  },
>(row: T, policy: string) {
  const { profile, ...rest } = row;
  const status = photoStatus({
    policy: row.status === 'ACTIVE' ? policy : 'OPTIONAL',
    hasPhoto: row.hasPhoto,
    minor: isMinor(row.dateOfBirth, new Date()),
    guardianConsentRecorded: Boolean(profile?.guardianConsentRecordedAt),
  });
  return { ...rest, photoStatus: status };
}

function withPhotoFlag<T extends { photo?: { uploadedAt: Date; removedAt: Date | null } | null }>(
  row: T,
) {
  const { photo, ...rest } = row;
  const present = photo && !photo.removedAt ? photo : null;
  return {
    ...rest,
    hasPhoto: Boolean(present),
    photoVersion: present?.uploadedAt.getTime() ?? null,
  };
}
