import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { ResidentProfileService } from './profile.service.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import type { ResidentAuthContext } from '../resident-auth/resident-auth.types.js';
import { maskPhone } from '../resident-auth/phone.js';
import { StaySummaryService } from '../stay-summary/stay-summary.service.js';
import { DepositService } from '../finance/deposit.service.js';
import { OPEN_STATUSES } from '../finance/finance.service.js';
import { ResidentSelfService } from './resident-self.service.js';
import {
  initialOnboarding,
  nextOnboarding,
  onboardingState,
  parseOnboardingCommand,
} from './onboarding.rules.js';
import { notFound } from './resident-self.dto.js';

@Injectable()
export class ResidentOnboardingService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StaySummaryService) private readonly stays: StaySummaryService,
    @Inject(ResidentSelfService) private readonly self: ResidentSelfService,
    @Inject(DepositService) private readonly deposits: DepositService,
    @Inject(ResidentProfileService) private readonly profile: ResidentProfileService,
  ) {}

  private async eligible(
    db: Pick<Prisma.TransactionClient, 'residentAccount'>,
    ctx: ResidentAuthContext,
  ) {
    const account = await db.residentAccount.findFirst({
      where: {
        id: ctx.accountId,
        residentId: ctx.residentId,
        organizationId: ctx.organizationId,
        status: 'ACTIVE',
        resident: { status: 'ACTIVE' },
      },
      select: {
        phoneE164: true,
        resident: {
          select: {
            firstName: true,
            lastName: true,
            email: true,
            dateOfBirth: true,
            gender: true,
            emergencyContactName: true,
            emergencyContactPhone: true,
            admissions: {
              where: { organizationId: ctx.organizationId, status: 'ADMITTED' },
              take: 1,
              select: { id: true },
            },
          },
        },
      },
    });
    if (!account) throw notFound();
    if (!account.resident.admissions.length)
      throw new ConflictException({ code: 'ADMISSION_REQUIRED' });
    return account;
  }

  async read(ctx: ResidentAuthContext) {
    const account = await this.eligible(this.prisma.db, ctx);
    const [saved, rent, depositList, summary, dueInvoice, information] = await Promise.all([
      this.prisma.db.residentOnboarding.findUnique({
        where: {
          residentId_organizationId: {
            residentId: ctx.residentId,
            organizationId: ctx.organizationId,
          },
        },
      }),
      this.self.rentSummary(ctx),
      this.deposits.residentRead(ctx),
      this.stays.getStaySummary(ctx.organizationId, ctx.residentId).catch((error: unknown) => {
        if (error instanceof ConflictException) return null;
        throw error;
      }),
      // Include overdue invoices too: a past recorded due date must not be described as missing.
      this.prisma.db.invoice.findFirst({
        where: {
          organizationId: ctx.organizationId,
          residentId: ctx.residentId,
          status: { in: [...OPEN_STATUSES] },
        },
        orderBy: [{ dueDate: 'asc' }, { number: 'asc' }],
        select: { dueDate: true },
      }),
      this.profile.snapshot(ctx),
    ]);
    const upcoming =
      summary?.upcomingBookings.filter((b) => b.classification === 'ADMITTED_AWAITING_CHECKIN') ??
      [];
    const booking =
      summary?.currentStay?.booking ?? (upcoming.length === 1 ? upcoming[0]!.booking : null);
    const bed = booking
      ? await this.prisma.db.bed.findFirst({
          where: { id: booking.bedId, organizationId: ctx.organizationId },
          select: {
            label: true,
            room: {
              select: {
                label: true,
                floor: { select: { label: true, property: { select: { name: true } } } },
              },
            },
          },
        })
      : null;
    const deposit = booking ? depositList.items.find((d) => d.bookingId === booking.id) : null;
    const person = account.resident;
    return {
      state: onboardingState(saved ?? initialOnboarding()),
      hostelName: ctx.organizationName,
      information,
      profile: {
        firstName: person.firstName,
        lastName: person.lastName,
        phone: maskPhone(account.phoneE164),
        email: person.email,
        dateOfBirth: person.dateOfBirth?.toISOString().slice(0, 10) ?? null,
        gender: person.gender,
        emergencyContactName: person.emergencyContactName,
        emergencyContactPhone: person.emergencyContactPhone
          ? maskPhone(person.emergencyContactPhone)
          : null,
      },
      accommodation:
        bed && booking
          ? {
              property: bed.room.floor.property.name,
              floor: bed.room.floor.label,
              room: bed.room.label,
              bed: bed.label,
              joiningDate: booking.startDate,
            }
          : null,
      finances: {
        monthlyRent: booking?.monthlyPrice ?? null,
        nextDueDate: dueInvoice?.dueDate.toISOString().slice(0, 10) ?? null,
        requiredDeposit: deposit?.requiredAmount ?? null,
        // Configuring a requirement creates zero-valued counters, not evidence that an opening balance was verified.
        previouslyCollectedDeposit:
          deposit && deposit.ledgerConsistent && deposit.transactions.length
            ? deposit.collectedAmount
            : null,
        depositUnderReview: deposit ? !deposit.ledgerConsistent : false,
        outstandingRent: rent.invoiceCount > 0 ? rent.outstanding : null,
        outstandingScope:
          rent.invoiceCount > 0 ? ('ISSUED_INVOICES' as const) : ('NOT_RECORDED' as const),
        asOf: new Date().toISOString(),
      },
    };
  }

  async update(ctx: ResidentAuthContext, body: unknown) {
    if (ctx.serviceRestricted) throw new ForbiddenException({ code: 'HOSTEL_SERVICE_RESTRICTED' });
    const command = parseOnboardingCommand(body);
    // Outside the transaction: a slow storage call must not hold the row lock. Only matters for a REQUIRED photograph policy.
    const storageReachable =
      command.action === 'complete' ? await this.profile.storageReachable() : true;
    return this.prisma.db.$transaction(async (tx) => {
      // Serialize initialization and concurrent devices. Both identifiers are session-derived and bound by the composite FK.
      await tx.$queryRaw`SELECT id FROM residents WHERE id = ${ctx.residentId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      await this.eligible(tx, ctx);
      const where = {
        residentId_organizationId: {
          residentId: ctx.residentId,
          organizationId: ctx.organizationId,
        },
      };
      const current = await tx.residentOnboarding.findUnique({ where });
      if (command.action === 'complete' && !current?.completedAt) {
        const issues = await this.profile.completionBlockers(tx, ctx, storageReachable);
        if (issues.length) throw new ConflictException({ code: 'ONBOARDING_INCOMPLETE', issues });
      }
      const next = nextOnboarding(current ?? initialOnboarding(), command);
      if (next === current) return onboardingState(current);
      const saved = current
        ? await tx.residentOnboarding.update({ where, data: next })
        : await tx.residentOnboarding.create({
            data: { ...next, residentId: ctx.residentId, organizationId: ctx.organizationId },
          });
      return onboardingState(saved);
    });
  }
}
