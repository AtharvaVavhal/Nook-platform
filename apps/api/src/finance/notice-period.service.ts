import {
  noticeDate,
  noticeReceivedAt,
  noticeText,
  noticeBody,
  assertNoticePeriodDays,
  assertIntendedDepartureAfterSubmission,
  calculateNoticeCompletionDate,
  calculateNoticeStatus,
  validateOfflineEntry,
  assertOwnerRole,
  NOTICE_PERIOD_DAYS,
  ACTIVE_NOTICE_STATUSES,
  isNoticeActive,
  type NoticeStatus,
  ALL_NOTICE_STATUSES,
} from './notice-period.rules.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type VacatingNotice } from '../generated/client.js';
import { PrismaService } from '../database/prisma.service.js';
import { acquireOrgGate, ORDINARY_TX_OPTIONS } from '../common/org-gate.js';
import { auditRequestId } from '../observability/request-context.js';
import type { ResidentAuthContext } from '../resident-auth/resident-auth.types.js';
import { todayIst } from '../common/time.js';

type StaffContext = { organizationId: string; userId: string; role: string };
type ResidentContext = ResidentAuthContext;
type Context = StaffContext | ResidentContext;
type Tx = Prisma.TransactionClient;

@Injectable()
export class NoticePeriodService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async staffAuthority(tx: Tx, ctx: StaffContext, requireOwner = false) {
    const member = await tx.membership.findUnique({
      where: { organizationId_userId: { organizationId: ctx.organizationId, userId: ctx.userId } },
      include: { user: { select: { status: true } }, organization: { select: { status: true } } },
    });
    if (
      !member ||
      member.status !== 'ACTIVE' ||
      member.user.status !== 'ACTIVE' ||
      member.organization.status !== 'ACTIVE' ||
      !['OWNER', 'PROPERTY_MANAGER'].includes(member.role) ||
      (requireOwner && member.role !== 'OWNER')
    ) {
      throw new ForbiddenException('You are not permitted to perform this notice operation');
    }
    return member;
  }

  private async lockBooking(tx: Tx, organizationId: string, bookingId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM bookings WHERE id=${bookingId}::uuid AND organization_id=${organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Booking not found');
    return tx.booking.findFirstOrThrow({ where: { id: bookingId, organizationId } });
  }

  private async lockNotice(tx: Tx, organizationId: string, noticeId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM vacating_notices WHERE id=${noticeId}::uuid AND organization_id=${organizationId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Vacating notice not found');
    return tx.vacatingNotice.findUniqueOrThrow({ where: { id: noticeId } });
  }

  private async getActiveCheckIn(tx: Tx, organizationId: string, bookingId: string) {
    return tx.checkIn.findFirst({
      where: { organizationId, bookingId, status: 'ACTIVE' },
      include: {
        resident: true,
        bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
      },
    });
  }

  private summary(
    notice: VacatingNotice & {
      resident?: { firstName: string; lastName: string };
      booking?: { startDate: Date; endDate: Date | null };
      checkIn?: { id: string } | null;
    },
  ) {
    const remainingDays = this.calculateRemainingDays(notice.noticeCompletionDate);
    return {
      id: notice.id,
      bookingId: notice.bookingId,
      residentId: notice.residentId,
      residentName: notice.resident
        ? `${notice.resident.firstName} ${notice.resident.lastName}`
        : 'Unknown',
      submittedAt: notice.submittedAt.toISOString(),
      receivedAt: notice.receivedAt?.toISOString() ?? null,
      intendedDepartureDate: notice.intendedDepartureDate.toISOString().slice(0, 10),
      noticePeriodDays: notice.noticePeriodDays,
      noticeCompletionDate: notice.noticeCompletionDate.toISOString().slice(0, 10),
      remainingDays,
      status: notice.status,
      waiverReason: notice.waiverReason,
      waivedBy: notice.waivedBy,
      waivedAt: notice.waivedAt?.toISOString() ?? null,
      modificationRequestedAt: notice.modificationRequestedAt?.toISOString() ?? null,
      modificationReason: notice.modificationReason,
      modifiedDepartureDate: notice.modifiedDepartureDate?.toISOString().slice(0, 10) ?? null,
      withdrawalRequestedAt: notice.withdrawalRequestedAt?.toISOString() ?? null,
      withdrawalReason: notice.withdrawalReason,
      enteredBy: notice.enteredBy,
      enteredAt: notice.enteredAt?.toISOString() ?? null,
      offlineReason: notice.offlineReason,
      createdAt: notice.createdAt.toISOString(),
      updatedAt: notice.updatedAt.toISOString(),
    };
  }

  /**
   * What a resident may see of a notice: an allow-list, never the staff summary. It carries no staff user id (waivedBy,
   * enteredBy), no internal offline-entry reason, no resident or organization id and no check-in id.
   */
  private residentView(notice: VacatingNotice & { booking?: unknown }, hostelName: string) {
    return {
      id: notice.id,
      bookingId: notice.bookingId,
      hostelName,
      submittedAt: notice.submittedAt.toISOString(),
      receivedAt: notice.receivedAt?.toISOString() ?? null,
      intendedDepartureDate: notice.intendedDepartureDate.toISOString().slice(0, 10),
      noticePeriodDays: notice.noticePeriodDays,
      noticeCompletionDate: notice.noticeCompletionDate.toISOString().slice(0, 10),
      remainingDays: this.calculateRemainingDays(notice.noticeCompletionDate),
      status: notice.status,
      waiverReason: notice.waiverReason,
      modificationRequestedAt: notice.modificationRequestedAt?.toISOString() ?? null,
      modificationReason: notice.modificationReason,
      modifiedDepartureDate: notice.modifiedDepartureDate?.toISOString().slice(0, 10) ?? null,
      withdrawalRequestedAt: notice.withdrawalRequestedAt?.toISOString() ?? null,
      withdrawalReason: notice.withdrawalReason,
    };
  }

  private async hostelNameOf(tx: Tx, organizationId: string, bookingId: string) {
    const booking = await tx.booking.findFirst({
      where: { id: bookingId, organizationId },
      select: {
        bed: {
          select: {
            room: { select: { floor: { select: { property: { select: { name: true } } } } } },
          },
        },
      },
    });
    return booking?.bed.room.floor.property.name ?? '';
  }

  private calculateRemainingDays(noticeCompletionDate: Date): number {
    const today = todayIst();
    const completion = new Date(noticeCompletionDate);
    const diffMs = completion.getTime() - today.getTime();
    return Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
  }

  async staffSubmit(ctx: StaffContext, bookingId: string, value: unknown) {
    return this.submit(ctx, bookingId, value);
  }
  async residentSubmit(ctx: ResidentContext, bookingId: string, value: unknown) {
    return this.submit(ctx, bookingId, value);
  }
  private async submit(ctx: Context, bookingId: string, value: unknown) {
    if ('serviceRestricted' in ctx && ctx.serviceRestricted)
      throw new ForbiddenException('Hostel is suspended');
    const body = noticeBody(value, ['intendedDepartureDate']);
    const intendedDepartureDate = noticeDate(body.intendedDepartureDate);
    const now = new Date();

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      if (!('residentId' in ctx)) await this.staffAuthority(tx, ctx);
      const booking = await this.lockBooking(tx, ctx.organizationId, bookingId);
      if ('residentId' in ctx && booking.residentId !== ctx.residentId)
        throw new NotFoundException('Booking not found');

      const activeCheckIn = await this.getActiveCheckIn(tx, ctx.organizationId, bookingId);
      if (!activeCheckIn) {
        throw new BadRequestException('No active check-in found for this booking');
      }

      const activeStatuses = [...ACTIVE_NOTICE_STATUSES] as NoticeStatus[];
      const existing = await tx.vacatingNotice.findFirst({
        where: {
          bookingId,
          organizationId: ctx.organizationId,
          status: { in: activeStatuses },
        },
      });
      if (existing) {
        throw new ConflictException('An active vacating notice already exists for this booking');
      }

      assertIntendedDepartureAfterSubmission(intendedDepartureDate, now);
      assertNoticePeriodDays(NOTICE_PERIOD_DAYS);

      const submittedAt = now;
      const noticeCompletionDate = calculateNoticeCompletionDate(submittedAt);
      const status = calculateNoticeStatus(intendedDepartureDate, noticeCompletionDate, 'PENDING');

      const notice = await tx.vacatingNotice.create({
        data: {
          organizationId: ctx.organizationId,
          residentId: booking.residentId,
          bookingId,
          checkInId: activeCheckIn.id,
          submittedAt,
          receivedAt: null,
          intendedDepartureDate,
          noticePeriodDays: NOTICE_PERIOD_DAYS,
          noticeCompletionDate,
          status,
        },
        include: { resident: true, booking: true },
      });

      await this.audit(tx, ctx, notice.id, 'notice.submitted', {
        bookingId,
        intendedDepartureDate: intendedDepartureDate.toISOString().slice(0, 10),
        noticeCompletionDate: noticeCompletionDate.toISOString().slice(0, 10),
        status,
      });

      return 'residentId' in ctx
        ? this.residentView(notice, await this.hostelNameOf(tx, ctx.organizationId, bookingId))
        : this.summary(notice);
    }, ORDINARY_TX_OPTIONS);
  }

  async ownerRecordOffline(ctx: StaffContext, bookingId: string, value: unknown) {
    const body = noticeBody(value, ['intendedDepartureDate', 'receivedAt']);
    const intendedDepartureDate = noticeDate(body.intendedDepartureDate);
    const receivedAt = noticeReceivedAt(body.receivedAt);
    const offlineReason = noticeText(body.offlineReason, false, 500);
    const enteredAt = new Date();

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      await this.staffAuthority(tx, ctx);
      const booking = await this.lockBooking(tx, ctx.organizationId, bookingId);

      const activeCheckIn = await this.getActiveCheckIn(tx, ctx.organizationId, bookingId);

      const activeStatuses = [...ACTIVE_NOTICE_STATUSES] as NoticeStatus[];
      const existing = await tx.vacatingNotice.findFirst({
        where: {
          bookingId,
          organizationId: ctx.organizationId,
          status: { in: activeStatuses },
        },
      });
      if (existing) {
        throw new ConflictException('An active vacating notice already exists for this booking');
      }

      assertIntendedDepartureAfterSubmission(intendedDepartureDate, enteredAt);
      assertNoticePeriodDays(NOTICE_PERIOD_DAYS);
      validateOfflineEntry(receivedAt, enteredAt, offlineReason ?? undefined, ctx.userId);

      const noticeCompletionDate = calculateNoticeCompletionDate(enteredAt);
      const status = calculateNoticeStatus(intendedDepartureDate, noticeCompletionDate, 'PENDING');

      const notice = await tx.vacatingNotice.create({
        data: {
          organizationId: ctx.organizationId,
          residentId: booking.residentId,
          bookingId,
          checkInId: activeCheckIn?.id ?? null,
          submittedAt: enteredAt,
          receivedAt,
          intendedDepartureDate,
          noticePeriodDays: NOTICE_PERIOD_DAYS,
          noticeCompletionDate,
          status,
          enteredBy: ctx.userId,
          enteredAt,
          offlineReason,
        },
        include: { resident: true, booking: true },
      });

      await this.audit(tx, ctx, notice.id, 'notice.recorded_offline', {
        bookingId,
        intendedDepartureDate: intendedDepartureDate.toISOString().slice(0, 10),
        receivedAt: receivedAt.toISOString(),
        noticeCompletionDate: noticeCompletionDate.toISOString().slice(0, 10),
        status,
        offlineReason,
      });

      return this.summary(notice);
    }, ORDINARY_TX_OPTIONS);
  }

  async residentRead(ctx: ResidentContext) {
    return this.prisma.db.$transaction(
      async (tx) => {
        const notices = await tx.vacatingNotice.findMany({
          where: { organizationId: ctx.organizationId, residentId: ctx.residentId },
          include: {
            booking: {
              include: {
                bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
              },
            },
          },
          orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        });

        const bookings = await tx.booking.findMany({
          where: {
            organizationId: ctx.organizationId,
            residentId: ctx.residentId,
            status: 'CONFIRMED',
            checkIns: { some: { status: 'ACTIVE' } },
          },
          include: {
            bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
          },
        });
        return {
          items: notices.map((n) => this.residentView(n, n.booking.bed.room.floor.property.name)),
          bookings: bookings.map((b) => ({ id: b.id, hostelName: b.bed.room.floor.property.name })),
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async ownerList(ctx: StaffContext, query: Record<string, unknown>) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.staffAuthority(tx, ctx);

        const { page, limit } = this.parsePagination(query.page, query.limit);
        const search = typeof query.search === 'string' ? query.search.trim() : '';
        const status =
          typeof query.status === 'string' &&
          ALL_NOTICE_STATUSES.includes(query.status as NoticeStatus)
            ? query.status
            : '';
        const upcomingOnly = query.upcoming === 'true';

        const activeStatuses = [...ACTIVE_NOTICE_STATUSES] as NoticeStatus[];
        const where: Prisma.VacatingNoticeWhereInput = { organizationId: ctx.organizationId };
        if (status) where.status = status as NoticeStatus;
        if (upcomingOnly) {
          where.noticeCompletionDate = { gte: todayIst() };
          where.status = { in: activeStatuses };
        }
        if (search) {
          where.OR = [
            { resident: { firstName: { contains: search, mode: 'insensitive' } } },
            { resident: { lastName: { contains: search, mode: 'insensitive' } } },
            ...(/^[0-9a-f-]{36}$/i.test(search) ? [{ bookingId: { equals: search } }] : []),
          ];
        }

        const [items, total] = await Promise.all([
          tx.vacatingNotice.findMany({
            where,
            include: {
              resident: true,
              booking: {
                include: {
                  bed: {
                    include: { room: { include: { floor: { include: { property: true } } } } },
                  },
                  effectiveAssignments: { select: { bedId: true, status: true, endAt: true } },
                },
              },
            },
            orderBy: [{ noticeCompletionDate: 'asc' }, { id: 'asc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.vacatingNotice.count({ where }),
        ]);

        // A transferred resident is shown in the bed they sleep in now, read in one query for the page.
        const current = items.map((n) => {
          const open = n.booking.effectiveAssignments.filter(
            (a) => a.status === 'ACTIVE' && a.endAt === null,
          );
          return open.length === 1 ? open[0]!.bedId : n.booking.bedId;
        });
        const moved = current.filter((bedId, i) => bedId !== items[i]!.booking.bedId);
        const beds = new Map(
          items
            .map((n) => [n.booking.bedId, n.booking.bed] as const)
            .concat(
              moved.length
                ? (
                    await tx.bed.findMany({
                      where: { organizationId: ctx.organizationId, id: { in: moved } },
                      include: { room: { include: { floor: { include: { property: true } } } } },
                    })
                  ).map((bed) => [bed.id, bed] as const)
                : [],
            ),
        );

        return {
          items: items.map((n, i) => {
            const bed = beds.get(current[i]!)!;
            return {
              ...this.summary(n),
              propertyName: bed.room.floor.property.name,
              floorLabel: bed.room.floor.label,
              roomLabel: bed.room.label,
              bedLabel: bed.label,
            };
          }),
          total,
          page,
          limit,
          totalPages: Math.ceil(total / limit),
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async ownerRead(ctx: StaffContext, noticeId: string) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.staffAuthority(tx, ctx);
        const notice = await tx.vacatingNotice.findFirst({
          where: { id: noticeId, organizationId: ctx.organizationId },
          include: {
            resident: true,
            booking: {
              include: {
                bed: { include: { room: { include: { floor: { include: { property: true } } } } } },
              },
            },
            checkIn: true,
          },
        });
        if (!notice) throw new NotFoundException('Vacating notice not found');
        return this.summary(notice);
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async residentRequestModification(ctx: ResidentContext, noticeId: string, value: unknown) {
    if (ctx.serviceRestricted) throw new ForbiddenException('Hostel is suspended');
    const body = noticeBody(value, ['modifiedDepartureDate', 'reason']);
    const modifiedDepartureDate = noticeDate(body.modifiedDepartureDate);
    const reason = noticeText(body.reason, true, 500);

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      const notice = await this.lockNotice(tx, ctx.organizationId, noticeId);

      if (notice.residentId !== ctx.residentId) {
        throw new NotFoundException('Vacating notice not found');
      }
      if (!isNoticeActive(notice.status)) {
        throw new BadRequestException('Cannot modify a completed or withdrawn notice');
      }

      assertIntendedDepartureAfterSubmission(modifiedDepartureDate, notice.submittedAt);

      await this.audit(tx, ctx, notice.id, 'notice.modification_requested', {
        previousDepartureDate: notice.intendedDepartureDate.toISOString().slice(0, 10),
        requestedDepartureDate: modifiedDepartureDate.toISOString().slice(0, 10),
        reason,
      });

      const updated = await tx.vacatingNotice.update({
        where: { id: noticeId },
        data: {
          modificationRequestedAt: new Date(),
          modificationReason: reason,
          modifiedDepartureDate,
        },
      });

      return this.residentView(
        updated,
        await this.hostelNameOf(tx, ctx.organizationId, updated.bookingId),
      );
    }, ORDINARY_TX_OPTIONS);
  }

  async ownerApproveModification(ctx: StaffContext, noticeId: string, value: unknown) {
    const body = noticeBody(value, []);
    const reason = noticeText(body.reason, false, 500);

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      await this.staffAuthority(tx, ctx);
      const notice = await this.lockNotice(tx, ctx.organizationId, noticeId);

      if (!isNoticeActive(notice.status))
        throw new BadRequestException('Notice is no longer active');
      if (!notice.modificationRequestedAt || !notice.modifiedDepartureDate) {
        throw new BadRequestException('No pending modification request');
      }

      const newCompletionDate = calculateNoticeCompletionDate(notice.submittedAt);
      const newStatus = calculateNoticeStatus(
        notice.modifiedDepartureDate,
        newCompletionDate,
        notice.status,
      );

      await this.audit(tx, ctx, notice.id, 'notice.modification_approved', {
        previousDepartureDate: notice.intendedDepartureDate.toISOString().slice(0, 10),
        newDepartureDate: notice.modifiedDepartureDate.toISOString().slice(0, 10),
        reason,
        previousStatus: notice.status,
        newStatus,
      });

      const updated = await tx.vacatingNotice.update({
        where: { id: noticeId },
        data: {
          intendedDepartureDate: notice.modifiedDepartureDate,
          noticeCompletionDate: newCompletionDate,
          status: newStatus,
          modificationRequestedAt: null,
          modificationReason: null,
          modifiedDepartureDate: null,
        },
        include: { resident: true, booking: true },
      });

      return this.summary(updated);
    }, ORDINARY_TX_OPTIONS);
  }

  async residentRequestWithdrawal(ctx: ResidentContext, noticeId: string, value: unknown) {
    if (ctx.serviceRestricted) throw new ForbiddenException('Hostel is suspended');
    const body = noticeBody(value, ['reason']);
    const reason = noticeText(body.reason, true, 500);

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      const notice = await this.lockNotice(tx, ctx.organizationId, noticeId);

      if (notice.residentId !== ctx.residentId) {
        throw new NotFoundException('Vacating notice not found');
      }
      if (!isNoticeActive(notice.status)) {
        throw new BadRequestException('Cannot withdraw a completed or withdrawn notice');
      }

      await this.audit(tx, ctx, notice.id, 'notice.withdrawal_requested', { reason });

      const updated = await tx.vacatingNotice.update({
        where: { id: noticeId },
        data: {
          withdrawalRequestedAt: new Date(),
          withdrawalReason: reason,
        },
      });

      return this.residentView(
        updated,
        await this.hostelNameOf(tx, ctx.organizationId, updated.bookingId),
      );
    }, ORDINARY_TX_OPTIONS);
  }

  async ownerApproveWithdrawal(ctx: StaffContext, noticeId: string, value: unknown) {
    const body = noticeBody(value, []);
    const reason = noticeText(body.reason, false, 500);

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      await this.staffAuthority(tx, ctx);
      const notice = await this.lockNotice(tx, ctx.organizationId, noticeId);

      if (!isNoticeActive(notice.status))
        throw new BadRequestException('Notice is no longer active');
      if (!notice.withdrawalRequestedAt) {
        throw new BadRequestException('No pending withdrawal request');
      }

      await this.audit(tx, ctx, notice.id, 'notice.withdrawn', {
        reason,
        previousStatus: notice.status,
      });

      const updated = await tx.vacatingNotice.update({
        where: { id: noticeId },
        data: {
          status: 'WITHDRAWN',
          withdrawalRequestedAt: null,
          withdrawalReason: null,
        },
        include: { resident: true, booking: true },
      });

      return this.summary(updated);
    }, ORDINARY_TX_OPTIONS);
  }

  async ownerWaive(ctx: StaffContext, noticeId: string, value: unknown) {
    const body = noticeBody(value, ['reason']);
    const reason = noticeText(body.reason, true, 500);
    assertOwnerRole(ctx.role);

    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, ctx.organizationId);
      await this.staffAuthority(tx, ctx, true);
      const notice = await this.lockNotice(tx, ctx.organizationId, noticeId);

      if (notice.status !== 'INSUFFICIENT_NOTICE') {
        throw new BadRequestException('Only insufficient notices can be waived');
      }

      await this.audit(tx, ctx, notice.id, 'notice.waived', {
        reason,
        previousStatus: notice.status,
      });

      const updated = await tx.vacatingNotice.update({
        where: { id: noticeId },
        data: {
          status: 'WAIVED',
          waiverReason: reason,
          waivedBy: ctx.userId,
          waivedAt: new Date(),
        },
        include: { resident: true, booking: true },
      });

      return this.summary(updated);
    }, ORDINARY_TX_OPTIONS);
  }

  async checkoutSettlement(ctx: StaffContext, bookingId: string) {
    return this.prisma.db.$transaction(
      async (tx) => {
        await this.staffAuthority(tx, ctx);
        const booking = await this.lockBooking(tx, ctx.organizationId, bookingId);

        const notice = await tx.vacatingNotice.findFirst({
          where: { bookingId, organizationId: ctx.organizationId },
          orderBy: { submittedAt: 'desc' },
          include: { resident: true, booking: true, checkIn: true },
        });

        const deposit = await tx.residentDeposit.findUnique({
          where: { bookingId_organizationId: { bookingId, organizationId: ctx.organizationId } },
        });

        const heldAmount = deposit
          ? deposit.collectedAmount.minus(deposit.deductedAmount).minus(deposit.refundedAmount)
          : new Prisma.Decimal(0);

        return {
          bookingId,
          residentId: booking.residentId,
          residentName: notice?.resident
            ? `${notice.resident.firstName} ${notice.resident.lastName}`
            : 'Unknown',
          requiredNoticeDays: NOTICE_PERIOD_DAYS,
          notice: notice ? this.summary(notice) : null,
          deposit: deposit
            ? {
                requiredAmount: deposit.requiredAmount.toFixed(2),
                collectedAmount: deposit.collectedAmount.toFixed(2),
                deductedAmount: deposit.deductedAmount.toFixed(2),
                refundedAmount: deposit.refundedAmount.toFixed(2),
                heldBalance: heldAmount.toFixed(2),
                refundPayable: heldAmount.gt(0) ? heldAmount.toFixed(2) : '0.00',
              }
            : null,
          financialSetupPending: booking.financialSetupPending,
          historicalArrearsStatus: booking.financialSetupPending ? 'UNRESOLVED' : null,
          outstandingRent: booking.financialSetupPending
            ? null
            : (
                await tx.invoice.findMany({
                  where: {
                    organizationId: ctx.organizationId,
                    residentId: booking.residentId,
                    status: { notIn: ['DRAFT', 'CANCELLED'] },
                  },
                })
              )
                .reduce(
                  // paidAmount already includes invoice credits, matching FinanceService.balance.
                  (sum, i) => sum.plus(i.amount).minus(i.paidAmount),
                  new Prisma.Decimal(0),
                )
                .toFixed(2),
        };
      },
      { ...ORDINARY_TX_OPTIONS, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private parsePagination(page: unknown, limit: unknown) {
    const p = Math.max(1, parseInt(String(page ?? '1'), 10) || 1);
    const l = Math.min(100, Math.max(1, parseInt(String(limit ?? '20'), 10) || 20));
    return { page: p, limit: l };
  }

  private async audit(
    tx: Tx,
    ctx: StaffContext | ResidentContext,
    id: string,
    action: string,
    metadata: Prisma.InputJsonObject,
  ) {
    await tx.auditEvent.create({
      data: {
        organizationId: ctx.organizationId,
        actorUserId: 'residentId' in ctx ? null : ctx.userId,
        action,
        targetType: 'vacating_notice',
        targetId: id,
        requestId: auditRequestId(),
        metadata: {
          ...metadata,
          ...('residentId' in ctx ? { actorResidentId: ctx.residentId } : {}),
        },
      },
    });
  }
}
