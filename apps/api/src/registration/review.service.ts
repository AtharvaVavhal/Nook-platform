import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdmissionService } from '../admission/admission.service.js';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { findOverlappingBooking } from '../booking/booking.rules.js';
import { parseMonthlyPrice } from '../booking/booking.input.js';
import { BookingService } from '../booking/booking.service.js';
import { CheckInService } from '../checkin/checkin.service.js';
import { parsePagination } from '../common/ids.js';
import { asQuery, queryEnum, queryText, requireObject, requireUuid } from '../common/input.js';
import { todayIst } from '../common/time.js';
import { PrismaService } from '../database/prisma.service.js';
import { DepositService } from '../finance/deposit.service.js';
import { FinanceService } from '../finance/finance.service.js';
import { Decimal, parseMoney } from '../finance/finance.util.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import { normalizeIndianMobile } from '../resident-auth/phone.js';
import { residentsWithPhone } from './applicant.service.js';
import {
  assertComplete,
  OPEN_FOR_REVIEW,
  parseDay,
  REGISTRATION_STATUSES,
  type Details,
} from './registration.rules.js';

const CLAIM_MS = 2 * 60 * 1000;

interface Plan {
  bedId: string;
  monthlyRent: string;
  joiningDate: string;
  stayEndDate: string;
  depositRequired: string | null;
  openingBalance: string | null;
}

function optionalAmount(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '' || value === '0') return null;
  return parseMoney(value, field).toFixed(2);
}

function parsePlan(input: Record<string, unknown>): Plan {
  const joiningDate = String(input.joiningDate ?? '');
  const stayEndDate = String(input.stayEndDate ?? '');
  if (parseDay(stayEndDate, 'stayEndDate') <= parseDay(joiningDate, 'joiningDate'))
    throw new BadRequestException({ code: 'INVALID_FIELD', field: 'stayEndDate' });
  return {
    bedId: requireUuid(input.bedId, 'bedId'),
    monthlyRent: parseMonthlyPrice(input.monthlyRent, 'monthlyRent'),
    joiningDate,
    stayEndDate,
    depositRequired: optionalAmount(input.depositRequired, 'depositRequired'),
    openingBalance: optionalAmount(input.openingBalance, 'openingBalance'),
  };
}

/** Management's side. Every query is scoped to the session's organization. */
@Injectable()
export class ReviewService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(BookingService) private readonly bookings: BookingService,
    @Inject(AdmissionService) private readonly admissions: AdmissionService,
    @Inject(CheckInService) private readonly checkIns: CheckInService,
    @Inject(DepositService) private readonly deposits: DepositService,
    @Inject(FinanceService) private readonly finance: FinanceService,
  ) {}

  async settings(organizationId: string) {
    const row = await this.prisma.db.registrationSettings.findUnique({
      where: { organizationId },
    });
    return { enabled: row?.enabled ?? false, dailyCodeLimit: row?.dailyCodeLimit ?? 30 };
  }

  async updateSettings(auth: AuthenticatedContext, body: unknown) {
    const input = requireObject(body);
    const current = await this.settings(auth.organizationId);
    const enabled = input.enabled ?? current.enabled;
    const dailyCodeLimit = input.dailyCodeLimit ?? current.dailyCodeLimit;
    if (typeof enabled !== 'boolean') throw new BadRequestException('enabled must be a boolean');
    if (
      typeof dailyCodeLimit !== 'number' ||
      !Number.isInteger(dailyCodeLimit) ||
      dailyCodeLimit < 1 ||
      dailyCodeLimit > 500
    )
      throw new BadRequestException('dailyCodeLimit must be a whole number from 1 to 500');
    await this.prisma.db.$transaction(async (tx) => {
      await tx.registrationSettings.upsert({
        where: { organizationId: auth.organizationId },
        update: { enabled, dailyCodeLimit },
        create: { organizationId: auth.organizationId, enabled, dailyCodeLimit },
      });
      await this.audit(tx, auth, 'registration.settings.changed', auth.organizationId, {
        enabled,
        dailyCodeLimit,
      });
    });
    return { enabled, dailyCodeLimit };
  }

  async list(organizationId: string, rawQuery: unknown) {
    const query = asQuery(rawQuery);
    const status = queryEnum(query, 'status', REGISTRATION_STATUSES);
    const search = queryText(query, 'search')?.toLowerCase();
    const { page, limit } = parsePagination(query.page, query.limit);
    const skip = (page - 1) * limit;
    // A single hostel's applications are few: filtering by name here keeps the query simple and typed.
    const all = await this.prisma.db.registrationApplication.findMany({
      where: { organizationId },
      orderBy: { updatedAt: 'desc' },
      take: 1000,
    });
    const counts = Object.fromEntries(
      REGISTRATION_STATUSES.map((s) => [s, all.filter((a) => a.status === s).length]),
    );
    const matching = all
      .map((row) => this.summary(row))
      .filter((row) => !status || row.status === status)
      .filter((row) => !search || `${row.name} ${row.phone}`.toLowerCase().includes(search));
    return {
      items: matching.slice(skip, skip + limit),
      total: matching.length,
      page,
      limit,
      counts,
    };
  }

  private summary(row: {
    id: string;
    phoneE164: string;
    status: string;
    details: Prisma.JsonValue;
    existingResidentId: string | null;
    submittedAt: Date | null;
  }) {
    const details = row.details as Details;
    return {
      id: row.id,
      phone: row.phoneE164,
      name: `${details.firstName ?? ''} ${details.lastName ?? ''}`.trim(),
      status: row.status,
      inRecords: row.existingResidentId !== null,
      submittedAt: row.submittedAt,
    };
  }

  private async find(organizationId: string, id: string) {
    const row = await this.prisma.db.registrationApplication.findFirst({
      where: { id, organizationId },
      include: { existingResident: { select: { id: true, firstName: true, lastName: true } } },
    });
    if (!row) throw new NotFoundException({ code: 'APPLICATION_NOT_FOUND' });
    return row;
  }

  async findOne(organizationId: string, id: string) {
    const row = await this.find(organizationId, id);
    return {
      ...this.summary(row),
      details: row.details as Details,
      note: row.reviewNote,
      version: row.version,
      existingResident: row.existingResident,
      residentId: row.residentId,
      decidedAt: row.decidedAt,
    };
  }

  /** Send back for correction, or reject. Refused once approval has started creating records. */
  async decide(
    auth: AuthenticatedContext,
    id: string,
    status: 'CORRECTION_REQUIRED' | 'REJECTED',
    body: unknown,
  ) {
    const input = requireObject(body);
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!note || note.length > 500)
      throw new BadRequestException({ code: 'INVALID_FIELD', field: 'note' });
    const row = await this.find(auth.organizationId, id);
    if (row.residentId) throw new ConflictException({ code: 'APPROVAL_ALREADY_STARTED' });
    if (status === 'CORRECTION_REQUIRED' && row.existingResidentId)
      throw new ConflictException({ code: 'NOTHING_TO_CORRECT' });
    await this.prisma.db.$transaction(async (tx) => {
      const updated = await tx.registrationApplication.updateMany({
        where: {
          id,
          organizationId: auth.organizationId,
          version: Number(input.version) || 0,
          status: { in: [...OPEN_FOR_REVIEW] },
          OR: [{ approvingUntil: null }, { approvingUntil: { lt: new Date() } }],
        },
        data: {
          status,
          reviewNote: note,
          decidedAt: new Date(),
          decidedByUserId: auth.userId,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) throw new ConflictException({ code: 'STALE_VERSION' });
      await this.audit(
        tx,
        auth,
        status === 'REJECTED' ? 'registration.rejected' : 'registration.correction_requested',
        id,
        {},
      );
    });
    return this.findOne(auth.organizationId, id);
  }

  /**
   * Turns an application into a resident with a stay, using the same services staff use by hand. Each step first looks for
   * what an earlier, interrupted attempt already created, so approving again continues instead of duplicating.
   */
  async approve(auth: AuthenticatedContext, id: string, body: unknown) {
    const input = requireObject(body);
    const row = await this.find(auth.organizationId, id);
    const plan = row.existingResidentId ? null : parsePlan(input);
    const details = row.details as Details;
    if (!row.existingResidentId) assertComplete(details);

    // One approver at a time: the version must still match and nobody else may hold the claim.
    const claimed = await this.prisma.db.registrationApplication.updateMany({
      where: {
        id,
        organizationId: auth.organizationId,
        version: Number(input.version) || 0,
        status: { in: [...OPEN_FOR_REVIEW] },
        OR: [{ approvingUntil: null }, { approvingUntil: { lt: new Date() } }],
      },
      data: {
        status: 'UNDER_REVIEW',
        approvingUntil: new Date(Date.now() + CLAIM_MS),
        version: { increment: 1 },
      },
    });
    if (claimed.count !== 1) throw new ConflictException({ code: 'STALE_VERSION' });

    try {
      await this.assertPhoneFree(row.phoneE164, row.existingResidentId ?? row.residentId);
      const residentId = plan
        ? await this.createStay(auth, row, details, plan)
        : row.existingResidentId!;
      await this.prisma.db.$transaction(async (tx) => {
        await this.giveAccess(tx, auth, residentId, row.phoneE164);
        await tx.registrationApplication.update({
          where: { id },
          data: {
            status: 'APPROVED',
            residentId,
            approvingUntil: null,
            reviewNote: null,
            decidedAt: new Date(),
            decidedByUserId: auth.userId,
            version: { increment: 1 },
          },
        });
        await this.audit(tx, auth, 'registration.approved', id, { residentId });
      });
    } catch (error) {
      await this.prisma.db.registrationApplication.update({
        where: { id },
        data: { approvingUntil: null },
      });
      throw error;
    }
    return this.findOne(auth.organizationId, id);
  }

  private async assertPhoneFree(phone: string, residentId: string | null) {
    const taken = await this.prisma.db.residentAccount.findFirst({
      where: { phoneE164: phone, status: { not: 'REVOKED' } },
      select: { residentId: true },
    });
    if (taken && taken.residentId !== residentId)
      throw new ConflictException({ code: 'PHONE_NOT_AVAILABLE' });
  }

  private async createStay(
    auth: AuthenticatedContext,
    row: { id: string; phoneE164: string; residentId: string | null },
    details: Details,
    plan: Plan,
  ): Promise<string> {
    const organizationId = auth.organizationId;
    const db = this.prisma.db;
    const bed = await db.bed.findFirst({
      where: { id: plan.bedId, organizationId },
      select: { id: true },
    });
    if (!bed) throw new NotFoundException('Bed not found');

    let residentId = row.residentId;
    const existingBooking = residentId
      ? await db.booking.findFirst({
          where: { organizationId, residentId, status: 'CONFIRMED' },
        })
      : null;
    if (
      existingBooking &&
      (existingBooking.bedId !== plan.bedId ||
        !existingBooking.monthlyPrice?.equals(new Decimal(plan.monthlyRent)))
    )
      throw new ConflictException({ code: 'STAY_ALREADY_CREATED_WITH_OTHER_DETAILS' });

    if (!existingBooking) {
      // Checked before anything is created, so an occupied bed leaves no half-made records.
      const overlap = await findOverlappingBooking(db, {
        organizationId,
        bedId: plan.bedId,
        start: new Date(plan.joiningDate),
        end: new Date(plan.stayEndDate),
      });
      if (overlap) throw new ConflictException({ code: 'BED_NOT_AVAILABLE' });
    }

    if (!residentId) {
      if ((await residentsWithPhone(db, organizationId, row.phoneE164)).length)
        throw new ConflictException({ code: 'PHONE_ALREADY_IN_RECORDS' });
      residentId = await db.$transaction(async (tx) => {
        const resident = await tx.resident.create({
          data: {
            organizationId,
            firstName: details.firstName!,
            lastName: details.lastName!,
            phone: normalizeIndianMobile(row.phoneE164)!,
            email: details.email || null,
            dateOfBirth: new Date(`${details.dateOfBirth}T00:00:00Z`),
            address: details.address!,
            emergencyContactName: details.guardianName!,
            emergencyContactRelation: details.guardianRelation!,
            emergencyContactPhone: details.guardianPhone!,
          },
        });
        await tx.registrationApplication.update({
          where: { id: row.id },
          data: { residentId: resident.id },
        });
        return resident.id;
      });
    }

    const booking =
      existingBooking ??
      (await this.bookings.create(
        organizationId,
        {
          residentId,
          bedId: plan.bedId,
          startDate: plan.joiningDate,
          endDate: plan.stayEndDate,
          monthlyPrice: plan.monthlyRent,
        },
        auth.userId,
      ));

    let admission = await db.admission.findFirst({
      where: { organizationId, bookingId: booking.id },
      select: { id: true, status: true },
    });
    admission ??= await this.admissions.create(
      organizationId,
      { bookingId: booking.id, admissionDate: plan.joiningDate },
      auth.userId,
    );
    if (admission.status === 'PENDING')
      await this.admissions.update(
        organizationId,
        admission.id,
        { status: 'ADMITTED' },
        auth.userId,
      );

    // A future joining date is checked in by staff on the day, as today.
    const today = todayIst().toISOString().slice(0, 10);
    if (
      plan.joiningDate <= today &&
      !(await db.checkIn.count({ where: { organizationId, admissionId: admission.id } }))
    )
      await this.checkIns.create(
        organizationId,
        {
          admissionId: admission.id,
          ...(plan.joiningDate < today ? { checkInAt: `${plan.joiningDate}T12:00:00+05:30` } : {}),
        },
        auth.userId,
      );

    if (plan.depositRequired)
      await this.deposits.configure(auth, booking.id, { requiredAmount: plan.depositRequired });
    if (plan.openingBalance)
      await this.finance.createOpeningBalance(organizationId, auth.userId, {
        residentId,
        bookingId: booking.id,
        amount: new Decimal(plan.openingBalance),
      });
    return residentId;
  }

  private async giveAccess(
    tx: Prisma.TransactionClient,
    auth: AuthenticatedContext,
    residentId: string,
    phone: string,
  ) {
    const resident = await tx.resident.findFirst({
      where: { id: residentId, organizationId: auth.organizationId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (!resident) throw new ConflictException({ code: 'RESIDENT_NOT_ACTIVE' });
    const open = await tx.residentAccount.findFirst({
      where: { residentId, organizationId: auth.organizationId, status: { not: 'REVOKED' } },
      select: { phoneE164: true },
    });
    if (open) {
      if (open.phoneE164 !== phone)
        throw new ConflictException({ code: 'RESIDENT_ALREADY_HAS_ACCESS' });
      return;
    }
    await tx.residentAccount.create({
      data: {
        organizationId: auth.organizationId,
        residentId,
        phoneE164: phone,
        createdByUserId: auth.userId,
      },
    });
  }

  private async audit(
    tx: Pick<Prisma.TransactionClient, 'auditEvent'>,
    auth: AuthenticatedContext,
    action: string,
    targetId: string,
    metadata: Prisma.InputJsonObject,
  ) {
    await tx.auditEvent.create({
      data: {
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action,
        targetType: 'registration',
        targetId,
        requestId: auditRequestId(),
        metadata,
      },
    });
  }
}
