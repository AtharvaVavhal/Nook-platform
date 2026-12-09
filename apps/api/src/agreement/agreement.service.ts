import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { acquireOrgGate, ORDINARY_TX_OPTIONS } from '../common/org-gate.js';
import { todayIst } from '../common/time.js';
import { PrismaService } from '../database/prisma.service.js';
import { NOTICE_PERIOD_DAYS } from '../finance/notice-period.rules.js';
import {
  RENT_CHANGE_SELECT,
  currentMonth,
  monthText,
  rentForMonth,
  upcomingRent,
} from '../finance/price.rules.js';
import type { Prisma } from '../generated/client.js';
import { log } from '../observability/json-logger.js';
import { auditRequestId } from '../observability/request-context.js';
import { isAdult } from '../registration/registration.rules.js';
import type { ResidentAuthContext } from '../resident-auth/resident-auth.types.js';
import { PHOTO_STORAGE, storageCall, type PhotoStorage } from '../resident-self/photo.storage.js';
import { renderAgreementPdf } from './agreement.pdf.js';
import {
  agreementKey,
  buildTerms,
  conflict,
  issueBlockers,
  normalizeName,
  parseAcceptInput,
  parseIssueInput,
  parseWithdrawInput,
  reviewReasons,
  sameTerms,
  sha256Hex,
  type AgreementTerms,
  type Blocker,
  type TermsSource,
} from './agreement.rules.js';

type Tx = Prisma.TransactionClient;
type Db = Tx | PrismaService['db'];

const LIVE = ['ISSUED', 'ACCEPTED'] as const;
export const PDF_TYPE = 'application/pdf';

const BOOKING_FOR_TERMS = {
  id: true,
  residentId: true,
  status: true,
  financialSetupPending: true,
  monthlyPrice: true,
  startDate: true,
  endDate: true,
  priceRevisions: { select: RENT_CHANGE_SELECT },
  deposit: { select: { requiredAmount: true } },
  resident: { select: { firstName: true, lastName: true, dateOfBirth: true } },
  organization: { select: { name: true } },
  bed: {
    select: {
      label: true,
      room: {
        select: { label: true, floor: { select: { property: { select: { name: true } } } } },
      },
    },
  },
} as const;

type BookingForTerms = Prisma.BookingGetPayload<{ select: typeof BOOKING_FOR_TERMS }>;

/** The rent that applies now and what is scheduled, from the same rules invoicing uses. */
function rentNow(booking: Pick<BookingForTerms, 'monthlyPrice' | 'priceRevisions'>) {
  const month = currentMonth();
  const current = rentForMonth(booking.monthlyPrice, booking.priceRevisions, month);
  return {
    current: current ? current.toFixed(2) : null,
    currentMonth: monthText(month),
    upcoming: upcomingRent(booking.monthlyPrice, booking.priceRevisions, month),
  };
}

function termsSource(booking: BookingForTerms): TermsSource {
  return {
    organizationName: booking.organization.name,
    resident: booking.resident,
    booking,
    rent: rentNow(booking),
    depositRequired: booking.deposit ? booking.deposit.requiredAmount.toFixed(2) : null,
    noticePeriodDays: NOTICE_PERIOD_DAYS,
    today: todayIst(),
  };
}

const AGREEMENT_VIEW = {
  id: true,
  bookingId: true,
  residentId: true,
  agreementNo: true,
  status: true,
  templateId: true,
  terms: true,
  documentSha256: true,
  documentBytes: true,
  issuedAt: true,
  supersededAt: true,
  acceptedAt: true,
  acceptedName: true,
  withdrawnAt: true,
  withdrawReason: true,
  template: { select: { versionNo: true, title: true, retentionMonths: true } },
  issuedBy: { select: { user: { select: { displayName: true } } } },
} as const;

type AgreementRow = Prisma.ResidentAgreementGetPayload<{ select: typeof AGREEMENT_VIEW }>;

export function agreementView(a: AgreementRow) {
  return {
    id: a.id,
    bookingId: a.bookingId,
    residentId: a.residentId,
    agreementNo: a.agreementNo,
    status: a.status,
    title: a.template.title,
    wordingVersion: a.template.versionNo,
    retentionMonths: a.template.retentionMonths,
    terms: a.terms as unknown as AgreementTerms,
    documentSha256: a.documentSha256,
    documentBytes: a.documentBytes,
    issuedAt: a.issuedAt.toISOString(),
    issuedBy: a.issuedBy.user.displayName,
    acceptedAt: a.acceptedAt?.toISOString() ?? null,
    acceptedName: a.acceptedName,
    supersededAt: a.supersededAt?.toISOString() ?? null,
    withdrawnAt: a.withdrawnAt?.toISOString() ?? null,
    withdrawReason: a.withdrawReason,
  };
}

const blockedError = (blockers: Blocker[]) =>
  new ConflictException({ code: blockers[0]!.code, message: blockers[0]!.message, blockers });

@Injectable()
export class AgreementService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PHOTO_STORAGE) private readonly storage: PhotoStorage | null,
  ) {}

  private requireStorage(): PhotoStorage {
    if (!this.storage)
      throw new HttpException(
        { code: 'AGREEMENT_STORAGE_UNAVAILABLE', message: 'Document storage is not configured' },
        503,
      );
    return this.storage;
  }

  private loadBooking(db: Db, organizationId: string, bookingId: string) {
    return db.booking.findFirst({
      where: { id: bookingId, organizationId },
      select: BOOKING_FOR_TERMS,
    });
  }

  private approvedTemplate(db: Db, organizationId: string) {
    return db.agreementTemplate.findFirst({
      where: { organizationId, status: 'APPROVED' },
      select: { id: true, versionNo: true, title: true, clauses: true, status: true },
    });
  }

  // ---------------------------------------------------------------------------------------------------------- staff reads

  /** The tracker: every confirmed stay that has not checked out, with where its agreement stands. */
  async tracker(organizationId: string) {
    const [bookings, template] = await Promise.all([
      this.prisma.db.booking.findMany({
        where: { organizationId, status: 'CONFIRMED', checkOuts: { none: {} } },
        orderBy: [{ resident: { firstName: 'asc' } }, { resident: { lastName: 'asc' } }],
        take: 500,
        select: {
          ...BOOKING_FOR_TERMS,
          resident: {
            select: {
              firstName: true,
              lastName: true,
              dateOfBirth: true,
              portalAccounts: { where: { status: 'ACTIVE' }, take: 1, select: { id: true } },
            },
          },
          agreements: {
            orderBy: { agreementNo: 'desc' },
            select: {
              id: true,
              agreementNo: true,
              status: true,
              templateId: true,
              terms: true,
              issuedAt: true,
              acceptedAt: true,
            },
          },
        },
      }),
      this.approvedTemplate(this.prisma.db, organizationId),
    ]);
    const rows = bookings.map((booking) => {
      const live =
        booking.agreements.find((a) => (LIVE as readonly string[]).includes(a.status)) ?? null;
      const source = termsSource(booking);
      const state = live ? (live.status === 'ACCEPTED' ? 'ACCEPTED' : 'WAITING') : 'NOT_ISSUED';
      return {
        bookingId: booking.id,
        residentId: booking.residentId,
        residentName: `${booking.resident.firstName} ${booking.resident.lastName}`,
        roomLabel: booking.bed?.room.label ?? null,
        bedLabel: booking.bed?.label ?? null,
        hasPortalAccount: booking.resident.portalAccounts.length > 0,
        state,
        agreement: live
          ? {
              id: live.id,
              agreementNo: live.agreementNo,
              status: live.status,
              issuedAt: live.issuedAt.toISOString(),
              acceptedAt: live.acceptedAt?.toISOString() ?? null,
            }
          : null,
        versions: booking.agreements.length,
        blockers: live ? [] : issueBlockers(source, isAdult),
        needsReview: live
          ? reviewReasons(
              live.terms as unknown as AgreementTerms,
              {
                rent: source.rent.current,
                upcoming: source.rent.upcoming,
                depositRequired: source.depositRequired,
              },
              template !== null && template.id !== live.templateId,
            )
          : [],
      };
    });
    const count = (state: string) => rows.filter((r) => r.state === state).length;
    return {
      hasApprovedTemplate: template !== null,
      summary: {
        total: rows.length,
        accepted: count('ACCEPTED'),
        waiting: count('WAITING'),
        notIssued: count('NOT_ISSUED'),
        blocked: rows.filter((r) => r.state === 'NOT_ISSUED' && r.blockers.length > 0).length,
        needsReview: rows.filter((r) => r.needsReview.length > 0).length,
      },
      rows,
    };
  }

  /** One stay: its agreement versions and whether a new one could be issued now. */
  async forBooking(organizationId: string, bookingId: string) {
    const booking = await this.loadBooking(this.prisma.db, organizationId, bookingId);
    if (!booking) throw new NotFoundException('Booking not found');
    const [agreements, template] = await Promise.all([
      this.prisma.db.residentAgreement.findMany({
        where: { organizationId, bookingId },
        orderBy: { agreementNo: 'desc' },
        select: AGREEMENT_VIEW,
      }),
      this.approvedTemplate(this.prisma.db, organizationId),
    ]);
    const source = termsSource(booking);
    const blockers = issueBlockers(source, isAdult);
    if (!template)
      blockers.push({
        code: 'AGREEMENT_NO_APPROVED_TEMPLATE',
        message: 'The owner has not approved an agreement wording yet.',
      });
    const live = agreements.find((a) => (LIVE as readonly string[]).includes(a.status)) ?? null;
    return {
      agreements: agreements.map(agreementView),
      currentId: live?.id ?? null,
      canIssue: blockers.length === 0,
      blockers,
      needsReview: live
        ? reviewReasons(
            live.terms as unknown as AgreementTerms,
            {
              rent: source.rent.current,
              upcoming: source.rent.upcoming,
              depositRequired: source.depositRequired,
            },
            template !== null && template.id !== live.templateId,
          )
        : [],
      template: template
        ? { id: template.id, versionNo: template.versionNo, title: template.title }
        : null,
    };
  }

  /** What an agreement would say, for any wording version (draft included) and one stay. Nothing is stored. */
  async preview(organizationId: string, bookingId: string, templateId: string | null) {
    const booking = await this.loadBooking(this.prisma.db, organizationId, bookingId);
    if (!booking) throw new NotFoundException('Booking not found');
    const template = templateId
      ? await this.prisma.db.agreementTemplate.findFirst({
          where: { id: templateId, organizationId },
          select: { id: true, versionNo: true, title: true, clauses: true, status: true },
        })
      : await this.approvedTemplate(this.prisma.db, organizationId);
    if (!template) throw new NotFoundException('Agreement wording not found');
    const blockers = issueBlockers(termsSource(booking), isAdult);
    return {
      template: {
        id: template.id,
        versionNo: template.versionNo,
        status: template.status,
        title: template.title,
        clauses: template.clauses as string[],
      },
      terms: blockers.length === 0 ? buildTerms(termsSource(booking)) : null,
      blockers,
    };
  }

  async get(organizationId: string, id: string) {
    const row = await this.prisma.db.residentAgreement.findFirst({
      where: { id, organizationId },
      select: AGREEMENT_VIEW,
    });
    if (!row) throw new NotFoundException();
    const template = await this.prisma.db.agreementTemplate.findFirstOrThrow({
      where: { id: row.templateId, organizationId },
      select: { clauses: true },
    });
    return { ...agreementView(row), clauses: template.clauses as string[] };
  }

  /** The stored PDF, only after its bytes still hash to what was recorded at issue. */
  private async readDocument(row: {
    organizationId: string;
    id: string;
    documentSha256: string;
    agreementNo: number;
  }) {
    const bytes = await storageCall(() =>
      this.requireStorage().get(agreementKey(row.organizationId, row.id)),
    );
    if (!bytes) throw new NotFoundException({ code: 'AGREEMENT_DOCUMENT_MISSING' });
    if (sha256Hex(bytes) !== row.documentSha256)
      throw new HttpException(
        {
          code: 'AGREEMENT_DOCUMENT_CORRUPT',
          message: 'The stored document does not match its recorded fingerprint',
        },
        500,
      );
    return { bytes, filename: `agreement-v${row.agreementNo}.pdf` };
  }

  async staffDocument(organizationId: string, id: string) {
    const row = await this.prisma.db.residentAgreement.findFirst({
      where: { id, organizationId },
      select: { id: true, organizationId: true, documentSha256: true, agreementNo: true },
    });
    if (!row) throw new NotFoundException();
    return this.readDocument(row);
  }

  // ------------------------------------------------------------------------------------------------------- staff writes

  /**
   * Issues an agreement for a stay. The PDF is built and stored first, then the row is written under the hostel gate with the
   * terms re-checked, so a rent change in between cannot be frozen into the wrong document. Repeating the same request returns
   * the agreement already issued; replacing a current agreement needs its id (`replacesAgreementId`).
   */
  async issue(auth: AuthenticatedContext, body: unknown) {
    const input = parseIssueInput(body);
    const organizationId = auth.organizationId;
    const storage = this.requireStorage();

    const booking = await this.loadBooking(this.prisma.db, organizationId, input.bookingId);
    if (!booking) throw new NotFoundException('Booking not found');
    const template = await this.approvedTemplate(this.prisma.db, organizationId);
    if (!template)
      throw conflict(
        'AGREEMENT_NO_APPROVED_TEMPLATE',
        'The owner has not approved an agreement wording yet.',
      );
    const blockers = issueBlockers(termsSource(booking), isAdult);
    if (blockers.length > 0) throw blockedError(blockers);
    const terms = buildTerms(termsSource(booking));

    const live = await this.prisma.db.residentAgreement.findFirst({
      where: { organizationId, bookingId: booking.id, status: { in: [...LIVE] } },
      select: AGREEMENT_VIEW,
    });
    if (live && live.templateId === template.id && sameTerms(live.terms, terms))
      return agreementView(live);
    if (live && input.replacesAgreementId !== live.id)
      throw new ConflictException({
        code: 'AGREEMENT_ALREADY_CURRENT',
        message: 'This stay already has a current agreement. Issue a new version to replace it.',
        currentId: live.id,
      });
    if (!live && input.replacesAgreementId)
      throw conflict(
        'AGREEMENT_REPLACE_TARGET_CHANGED',
        'The agreement you meant to replace is no longer current. Reload and try again.',
      );

    const last = await this.prisma.db.residentAgreement.aggregate({
      where: { bookingId: booking.id },
      _max: { agreementNo: true },
    });
    const agreementNo = (last._max.agreementNo ?? 0) + 1;
    const id = randomUUID();
    const issuedAt = new Date();
    const pdf = await renderAgreementPdf({
      title: template.title,
      clauses: template.clauses as string[],
      terms,
      agreementNo,
      templateVersion: template.versionNo,
      issuedAt,
    });
    const key = agreementKey(organizationId, id);
    await storageCall(() => storage.put(key, pdf, PDF_TYPE));

    let stored = false;
    try {
      const result = await this.prisma.db.$transaction(async (tx) => {
        await acquireOrgGate(tx, organizationId);
        const again = await this.loadBooking(tx, organizationId, booking.id);
        const tpl = await this.approvedTemplate(tx, organizationId);
        if (!again || !tpl || tpl.id !== template.id)
          throw conflict(
            'AGREEMENT_WORDING_CHANGED',
            'The approved wording changed while the agreement was being prepared. Try again.',
          );
        const check = issueBlockers(termsSource(again), isAdult);
        if (check.length > 0) throw blockedError(check);
        if (!sameTerms(buildTerms(termsSource(again)), terms))
          throw conflict(
            'AGREEMENT_TERMS_CHANGED',
            'The stay details changed while the agreement was being prepared. Review them and try again.',
          );
        const current = await tx.residentAgreement.findFirst({
          where: { organizationId, bookingId: booking.id, status: { in: [...LIVE] } },
          select: AGREEMENT_VIEW,
        });
        if (current && current.templateId === template.id && sameTerms(current.terms, terms))
          return { row: current, created: false };
        if (current && input.replacesAgreementId !== current.id)
          throw conflict(
            'AGREEMENT_ALREADY_CURRENT',
            'This stay already has a current agreement. Issue a new version to replace it.',
          );
        if (!current && input.replacesAgreementId)
          throw conflict(
            'AGREEMENT_REPLACE_TARGET_CHANGED',
            'The agreement you meant to replace is no longer current. Reload and try again.',
          );
        const max = await tx.residentAgreement.aggregate({
          where: { bookingId: booking.id },
          _max: { agreementNo: true },
        });
        if ((max._max.agreementNo ?? 0) + 1 !== agreementNo)
          throw conflict(
            'AGREEMENT_VERSION_CHANGED',
            'Another agreement was issued for this stay. Reload and try again.',
          );
        if (current)
          await tx.residentAgreement.updateMany({
            where: { id: current.id, organizationId, status: { in: [...LIVE] } },
            data: { status: 'SUPERSEDED', supersededAt: new Date() },
          });
        const row = await tx.residentAgreement.create({
          data: {
            id,
            organizationId,
            residentId: booking.residentId,
            bookingId: booking.id,
            templateId: template.id,
            agreementNo,
            status: 'ISSUED',
            terms: terms as unknown as Prisma.InputJsonObject,
            documentKey: key,
            documentSha256: sha256Hex(pdf),
            documentBytes: pdf.length,
            issuedByUserId: auth.userId,
            issuedAt,
            supersedesId: current?.id ?? null,
          },
          select: AGREEMENT_VIEW,
        });
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorUserId: auth.userId,
            action: 'agreement.issued',
            targetType: 'agreement',
            targetId: id,
            requestId: auditRequestId(),
            metadata: {
              bookingId: booking.id,
              agreementNo,
              wordingVersion: template.versionNo,
              replaced: current?.id ?? null,
              documentSha256: sha256Hex(pdf),
            },
          },
        });
        return { row, created: true };
      }, ORDINARY_TX_OPTIONS);
      stored = result.created;
      return agreementView(result.row);
    } finally {
      // The document is kept only when its row was written. Never delete a key some row points at.
      if (!stored) {
        // If the lookup itself fails the row may exist: keep the document rather than risk deleting a referenced one.
        const referenced = await this.prisma.db.residentAgreement
          .findFirst({ where: { id, organizationId }, select: { id: true } })
          .catch(() => ({ id }));
        if (!referenced)
          await storage
            .delete(key)
            .catch(() => log.warn('agreement document cleanup failed', { context: 'agreement' }));
      }
    }
  }

  /** Only an agreement nobody accepted can be withdrawn. An accepted one is replaced by a new version instead. */
  async withdraw(auth: AuthenticatedContext, id: string, body: unknown) {
    const { reason } = parseWithdrawInput(body);
    const organizationId = auth.organizationId;
    return this.prisma.db.$transaction(async (tx) => {
      await acquireOrgGate(tx, organizationId);
      const changed = await tx.residentAgreement.updateMany({
        where: { id, organizationId, status: 'ISSUED' },
        data: {
          status: 'WITHDRAWN',
          withdrawnAt: new Date(),
          withdrawnByUserId: auth.userId,
          withdrawReason: reason,
        },
      });
      const row = await tx.residentAgreement.findFirst({
        where: { id, organizationId },
        select: AGREEMENT_VIEW,
      });
      if (!row) throw new NotFoundException();
      if (changed.count === 1)
        await tx.auditEvent.create({
          data: {
            organizationId,
            actorUserId: auth.userId,
            action: 'agreement.withdrawn',
            targetType: 'agreement',
            targetId: id,
            requestId: auditRequestId(),
            metadata: { bookingId: row.bookingId, agreementNo: row.agreementNo },
          },
        });
      else if (row.status === 'ACCEPTED')
        throw conflict(
          'AGREEMENT_ACCEPTED',
          'This agreement was accepted. Issue a new version to replace it.',
        );
      else if (row.status !== 'WITHDRAWN')
        throw conflict('AGREEMENT_NOT_OPEN', 'This agreement was already replaced.');
      return agreementView(row);
    }, ORDINARY_TX_OPTIONS);
  }

  // ----------------------------------------------------------------------------------------------------- resident side

  /** Withdrawn agreements are the hostel's housekeeping and are not shown to the resident. */
  async residentList(ctx: ResidentAuthContext) {
    const rows = await this.prisma.db.residentAgreement.findMany({
      where: {
        organizationId: ctx.organizationId,
        residentId: ctx.residentId,
        status: { in: ['ISSUED', 'ACCEPTED', 'SUPERSEDED'] },
      },
      orderBy: [{ bookingId: 'asc' }, { agreementNo: 'desc' }],
      select: AGREEMENT_VIEW,
    });
    return rows.map((row) => {
      const v = agreementView(row);
      return {
        id: v.id,
        agreementNo: v.agreementNo,
        status: v.status,
        title: v.title,
        issuedAt: v.issuedAt,
        acceptedAt: v.acceptedAt,
        supersededAt: v.supersededAt,
        current: v.status === 'ISSUED' || v.status === 'ACCEPTED',
      };
    });
  }

  async residentGet(ctx: ResidentAuthContext, id: string) {
    const row = await this.prisma.db.residentAgreement.findFirst({
      where: {
        id,
        organizationId: ctx.organizationId,
        residentId: ctx.residentId,
        status: { in: ['ISSUED', 'ACCEPTED', 'SUPERSEDED'] },
      },
      select: AGREEMENT_VIEW,
    });
    if (!row) throw new NotFoundException();
    const [template, resident] = await Promise.all([
      this.prisma.db.agreementTemplate.findFirstOrThrow({
        where: { id: row.templateId, organizationId: ctx.organizationId },
        select: { clauses: true },
      }),
      this.prisma.db.resident.findFirstOrThrow({
        where: { id: ctx.residentId, organizationId: ctx.organizationId },
        select: { dateOfBirth: true },
      }),
    ]);
    const v = agreementView(row);
    const adult = resident.dateOfBirth !== null && isAdult(resident.dateOfBirth);
    return {
      id: v.id,
      agreementNo: v.agreementNo,
      status: v.status,
      title: v.title,
      clauses: template.clauses as string[],
      terms: v.terms,
      issuedAt: v.issuedAt,
      acceptedAt: v.acceptedAt,
      acceptedName: v.acceptedName,
      supersededAt: v.supersededAt,
      documentSha256: v.documentSha256,
      canAccept: v.status === 'ISSUED' && adult && !ctx.serviceRestricted,
      cannotAcceptReason:
        v.status !== 'ISSUED'
          ? null
          : !adult
            ? 'GUARDIAN_WORKFLOW_REQUIRED'
            : ctx.serviceRestricted
              ? 'HOSTEL_SERVICE_RESTRICTED'
              : null,
    };
  }

  async residentDocument(ctx: ResidentAuthContext, id: string) {
    const row = await this.prisma.db.residentAgreement.findFirst({
      where: {
        id,
        organizationId: ctx.organizationId,
        residentId: ctx.residentId,
        status: { in: ['ISSUED', 'ACCEPTED', 'SUPERSEDED'] },
      },
      select: { id: true, organizationId: true, documentSha256: true, agreementNo: true },
    });
    if (!row) throw new NotFoundException();
    return this.readDocument(row);
  }

  /**
   * Digital acknowledgement by the signed-in resident. The evidence is the resident's authenticated account, the name they typed,
   * the time, the agreement version and the document fingerprint. Accepting again returns the first acceptance unchanged.
   */
  async accept(ctx: ResidentAuthContext, id: string, body: unknown) {
    if (ctx.serviceRestricted) throw new ForbiddenException({ code: 'HOSTEL_SERVICE_RESTRICTED' });
    const { typedName } = parseAcceptInput(body);
    return this.prisma.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM residents WHERE id = ${ctx.residentId}::uuid AND organization_id = ${ctx.organizationId}::uuid FOR UPDATE`;
      const account = await tx.residentAccount.findFirst({
        where: {
          id: ctx.accountId,
          residentId: ctx.residentId,
          organizationId: ctx.organizationId,
          status: 'ACTIVE',
          resident: { status: 'ACTIVE' },
        },
        select: { resident: { select: { dateOfBirth: true } } },
      });
      if (!account) throw new NotFoundException();
      const row = await tx.residentAgreement.findFirst({
        where: {
          id,
          organizationId: ctx.organizationId,
          residentId: ctx.residentId,
          status: { not: 'WITHDRAWN' },
        },
        select: AGREEMENT_VIEW,
      });
      if (!row) throw new NotFoundException();
      if (row.status === 'ACCEPTED') return agreementViewForResident(row);
      if (row.status !== 'ISSUED')
        throw conflict(
          'AGREEMENT_NOT_OPEN',
          'This agreement was replaced by a newer version. Open the latest one.',
        );
      const dob = account.resident.dateOfBirth;
      if (dob === null || !isAdult(dob))
        throw new ForbiddenException({
          code: 'AGREEMENT_GUARDIAN_WORKFLOW_REQUIRED',
          message:
            'An agreement for a resident under 18 needs a guardian acceptance that is not available yet.',
        });
      if (
        normalizeName(typedName) !==
        normalizeName((row.terms as unknown as AgreementTerms).residentName)
      )
        throw new BadRequestException({
          code: 'AGREEMENT_NAME_MISMATCH',
          message: 'Type your full name exactly as it appears in the agreement.',
        });
      const changed = await tx.residentAgreement.updateMany({
        where: {
          id,
          organizationId: ctx.organizationId,
          residentId: ctx.residentId,
          status: 'ISSUED',
        },
        data: {
          status: 'ACCEPTED',
          acceptedAt: new Date(),
          acceptedByAccountId: ctx.accountId,
          acceptedName: typedName,
        },
      });
      if (changed.count !== 1)
        throw conflict('AGREEMENT_NOT_OPEN', 'This agreement is no longer open.');
      await tx.auditEvent.create({
        data: {
          organizationId: ctx.organizationId,
          actorUserId: null,
          action: 'agreement.accepted',
          targetType: 'agreement',
          targetId: id,
          requestId: auditRequestId(),
          metadata: {
            accountId: ctx.accountId,
            residentId: ctx.residentId,
            bookingId: row.bookingId,
            agreementNo: row.agreementNo,
            documentSha256: row.documentSha256,
          },
        },
      });
      const done = await tx.residentAgreement.findFirstOrThrow({
        where: { id, organizationId: ctx.organizationId },
        select: AGREEMENT_VIEW,
      });
      return agreementViewForResident(done);
    }, ORDINARY_TX_OPTIONS);
  }
}

function agreementViewForResident(row: AgreementRow) {
  const v = agreementView(row);
  return {
    id: v.id,
    agreementNo: v.agreementNo,
    status: v.status,
    acceptedAt: v.acceptedAt,
    acceptedName: v.acceptedName,
    documentSha256: v.documentSha256,
  };
}
