import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { acquireOrgGate, ORDINARY_TX_OPTIONS } from '../common/org-gate.js';
import { istDateOf } from '../common/time.js';
import { PrismaService } from '../database/prisma.service.js';
import { bookingCoversMonth, parseBillingMonth } from '../finance/finance.util.js';
import {
  currentMonth,
  monthOf,
  monthText,
  rentForMonth,
  rentSteps,
  upcomingRent,
  type RentChange,
} from '../finance/price.rules.js';
import { auditRequestId } from '../observability/request-context.js';
import { parseMonthlyPrice } from './booking.input.js';

interface Terms {
  status: string;
  financialSetupPending: boolean;
  monthlyPrice: Parameters<typeof rentForMonth>[0];
  billingFromMonth: Date | null;
  startDate: Date;
  endDate: Date | null;
}

const TERMS = {
  residentId: true,
  status: true,
  financialSetupPending: true,
  monthlyPrice: true,
  billingFromMonth: true,
  startDate: true,
  endDate: true,
} as const;

/**
 * The earliest month a new change may start: never the past, never before billing or the stay, and never before a
 * change already scheduled (cancel that one first). Null when the booking's rent cannot be revised.
 */
function earliestMonth(booking: Terms, changes: readonly RentChange[]): Date | null {
  if (booking.status !== 'CONFIRMED' || booking.financialSetupPending) return null;
  const floors = [
    currentMonth(),
    monthOf(istDateOf(booking.startDate)),
    ...(booking.billingFromMonth ? [booking.billingFromMonth] : []),
    ...rentSteps(booking.monthlyPrice, changes).map((step) => step.month),
  ];
  const earliest = new Date(Math.max(...floors.map((month) => month.getTime())));
  return bookingCoversMonth(booking, parseBillingMonth(monthText(earliest))) ? earliest : null;
}

@Injectable()
export class PriceRevisionService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** Staff view: the rent now, what is scheduled and the full history. */
  async overview(organizationId: string, bookingId: string) {
    const booking = await this.prisma.db.booking.findFirst({
      where: { id: bookingId, organizationId },
      select: {
        ...TERMS,
        priceRevisions: {
          orderBy: { revisionNo: 'desc' },
          include: { createdBy: { select: { displayName: true } } },
        },
      },
    });
    if (!booking) throw new NotFoundException('Booking not found');
    const changes = booking.priceRevisions;
    const now = currentMonth();
    const earliest = earliestMonth(booking, changes);
    return {
      agreedRent: booking.monthlyPrice?.toFixed(2) ?? null,
      currentMonth: monthText(now),
      currentRent: rentForMonth(booking.monthlyPrice, changes, now)?.toFixed(2) ?? null,
      upcoming: upcomingRent(booking.monthlyPrice, changes, now),
      revisionNo: changes[0]?.revisionNo ?? 0,
      earliestMonth: earliest ? monthText(earliest) : null,
      history: changes.map((change) => ({
        revisionNo: change.revisionNo,
        effectiveMonth: monthText(change.effectiveMonth),
        previousRent: change.previousPrice.toFixed(2),
        monthlyRent: change.monthlyPrice.toFixed(2),
        reason: change.reason,
        createdAt: change.createdAt.toISOString(),
        createdBy: change.createdBy.displayName,
        // A newer entry starting in the same or an earlier month has taken its place.
        replaced: changes.some(
          (other) =>
            other.revisionNo > change.revisionNo && other.effectiveMonth <= change.effectiveMonth,
        ),
      })),
    };
  }

  async create(auth: AuthenticatedContext, bookingId: string, body: unknown) {
    if (auth.role !== 'OWNER') throw new ForbiddenException('Only the owner may change rent');
    const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const amount = parseMonthlyPrice(input.monthlyRent, 'monthlyRent');
    if (Number(amount) <= 0) throw new BadRequestException('monthlyRent must be above zero');
    const period = parseBillingMonth(input.effectiveMonth);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 500)
      throw new BadRequestException('A reason of 3 to 500 characters is required');
    if (!Number.isInteger(input.basedOnRevision) || typeof input.expectedPreviousRent !== 'string')
      throw new BadRequestException('basedOnRevision and expectedPreviousRent are required');
    const organizationId = auth.organizationId;

    await this.prisma.db.$transaction(async (tx) => {
      // The same gate as invoice creation and monthly generation, so neither can interleave with this.
      await acquireOrgGate(tx, organizationId);
      const booking = await tx.booking.findFirst({
        where: { id: bookingId, organizationId },
        select: { ...TERMS, priceRevisions: { orderBy: { revisionNo: 'desc' } } },
      });
      if (!booking) throw new NotFoundException('Booking not found');
      const changes = booking.priceRevisions;
      const earliest = earliestMonth(booking, changes);
      if (!earliest)
        throw new ConflictException(
          'Rent can only be changed for a confirmed booking with completed financial setup',
        );
      const latest = changes[0]?.revisionNo ?? 0;
      const previous = rentForMonth(booking.monthlyPrice, changes, period.periodStart)!;
      if (input.basedOnRevision !== latest || input.expectedPreviousRent !== previous.toFixed(2))
        throw new ConflictException({
          code: 'STALE_RENT_REVISION',
          message: 'The rent changed since you opened this. Review the current rent and try again.',
        });
      if (period.periodStart < earliest)
        throw new BadRequestException(`The change can start from ${monthText(earliest)} or later`);
      if (!bookingCoversMonth(booking, period))
        throw new BadRequestException('The stay ends before that month');
      if (previous.equals(amount))
        throw new ConflictException('That is already the rent for that month');
      const invoiced = await tx.invoice.findFirst({
        where: {
          organizationId,
          periodStart: { gte: period.periodStart },
          status: { not: 'CANCELLED' },
          OR: [{ bookingId }, { bookingId: null, residentId: booking.residentId }],
        },
        orderBy: { periodStart: 'asc' },
        select: { number: true },
      });
      if (invoiced)
        throw new ConflictException(
          `Invoice ${invoiced.number} already covers that month or a later one. ` +
            'Choose a later month, or cancel the draft first.',
        );
      const revision = await tx.bookingPriceRevision.create({
        data: {
          organizationId,
          bookingId,
          revisionNo: latest + 1,
          effectiveMonth: period.periodStart,
          monthlyPrice: amount,
          previousPrice: previous,
          reason,
          createdByUserId: auth.userId,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: 'booking.price_revised',
          targetType: 'booking',
          targetId: bookingId,
          requestId: auditRequestId(),
          metadata: {
            revisionNo: revision.revisionNo,
            effectiveMonth: monthText(period.periodStart),
            previousRent: previous.toFixed(2),
            monthlyRent: amount,
            reason,
          },
        },
      });
    }, ORDINARY_TX_OPTIONS);
    return this.overview(organizationId, bookingId);
  }
}
