import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../auth/auth.types.js';
import { ORDINARY_TX_OPTIONS } from '../common/org-gate.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import {
  SEED_CLAUSES,
  SEED_TITLE,
  parseDraftInput,
  parseTemplateInput,
  templateHash,
} from './agreement.rules.js';

type Tx = Prisma.TransactionClient;

const VIEW = {
  id: true,
  versionNo: true,
  title: true,
  clauses: true,
  retentionMonths: true,
  status: true,
  contentSha256: true,
  createdAt: true,
  updatedAt: true,
  approvedAt: true,
  retiredAt: true,
  approvedBy: { select: { user: { select: { displayName: true } } } },
} as const;

type TemplateRow = Prisma.AgreementTemplateGetPayload<{ select: typeof VIEW }>;

export function templateView(t: TemplateRow) {
  return {
    id: t.id,
    versionNo: t.versionNo,
    title: t.title,
    clauses: t.clauses as string[],
    retentionMonths: t.retentionMonths,
    status: t.status,
    contentSha256: t.contentSha256,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    approvedAt: t.approvedAt?.toISOString() ?? null,
    approvedBy: t.approvedBy?.user.displayName ?? null,
    retiredAt: t.retiredAt?.toISOString() ?? null,
  };
}

const ownerOnly = (auth: AuthenticatedContext) => {
  if (auth.role !== 'OWNER')
    throw new ForbiddenException({
      code: 'OWNER_ONLY',
      message: 'Only the owner manages agreement wording',
    });
};

/**
 * The hostel's own agreement wording. A draft can be edited; approving it freezes that version for good (the database refuses any
 * later change). A new wording is a new version. Approval records that the owner accepted this text; it is not legal advice.
 */
@Injectable()
export class AgreementTemplateService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  /** One lock per hostel for every template change, so two owners' clicks cannot interleave. */
  private async lock(tx: Tx, organizationId: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`agreement-templates:${organizationId}`}, 0))`;
  }

  async list(organizationId: string) {
    const rows = await this.prisma.db.agreementTemplate.findMany({
      where: { organizationId },
      orderBy: { versionNo: 'desc' },
      select: VIEW,
    });
    return {
      templates: rows.map(templateView),
      seed: { title: SEED_TITLE, clauses: [...SEED_CLAUSES] },
    };
  }

  async createDraft(auth: AuthenticatedContext, body: unknown) {
    ownerOnly(auth);
    const { source } = parseDraftInput(body);
    const organizationId = auth.organizationId;
    const created = await this.prisma.db.$transaction(async (tx) => {
      await this.lock(tx, organizationId);
      if (
        await tx.agreementTemplate.findFirst({
          where: { organizationId, status: 'DRAFT' },
          select: { id: true },
        })
      )
        throw new ConflictException({
          code: 'DRAFT_EXISTS',
          message: 'There is already a draft. Edit or approve it first.',
        });
      const latest = await tx.agreementTemplate.findFirst({
        where: { organizationId },
        orderBy: { versionNo: 'desc' },
        select: {
          versionNo: true,
          title: true,
          clauses: true,
          retentionMonths: true,
          status: true,
        },
      });
      let content: { title: string; clauses: string[]; retentionMonths: number | null };
      if (source === 'seed') {
        content = { title: SEED_TITLE, clauses: [...SEED_CLAUSES], retentionMonths: null };
      } else {
        const approved =
          (await tx.agreementTemplate.findFirst({
            where: { organizationId, status: 'APPROVED' },
            select: { title: true, clauses: true, retentionMonths: true },
          })) ?? latest;
        if (!approved)
          throw new ConflictException({
            code: 'NO_TEMPLATE_TO_COPY',
            message: 'There is no earlier wording to copy',
          });
        content = {
          title: approved.title,
          clauses: approved.clauses as string[],
          retentionMonths: approved.retentionMonths,
        };
      }
      const row = await tx.agreementTemplate.create({
        data: {
          organizationId,
          versionNo: (latest?.versionNo ?? 0) + 1,
          status: 'DRAFT',
          createdByUserId: auth.userId,
          ...content,
        },
        select: VIEW,
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: 'agreement.template_drafted',
          targetType: 'agreement_template',
          targetId: row.id,
          requestId: auditRequestId(),
          metadata: { versionNo: row.versionNo, source },
        },
      });
      return row;
    }, ORDINARY_TX_OPTIONS);
    return templateView(created);
  }

  async updateDraft(auth: AuthenticatedContext, id: string, body: unknown) {
    ownerOnly(auth);
    const input = parseTemplateInput(body);
    const organizationId = auth.organizationId;
    const row = await this.prisma.db.$transaction(async (tx) => {
      await this.lock(tx, organizationId);
      const changed = await tx.agreementTemplate.updateMany({
        where: { id, organizationId, status: 'DRAFT' },
        data: {
          title: input.title,
          clauses: input.clauses,
          retentionMonths: input.retentionMonths,
          updatedAt: new Date(),
        },
      });
      if (changed.count === 0) {
        const existing = await tx.agreementTemplate.findFirst({
          where: { id, organizationId },
          select: { id: true },
        });
        if (!existing) throw new NotFoundException();
        throw new ConflictException({
          code: 'TEMPLATE_NOT_DRAFT',
          message: 'An approved wording cannot be edited. Start a new draft from it.',
        });
      }
      const saved = await tx.agreementTemplate.findFirstOrThrow({
        where: { id, organizationId },
        select: VIEW,
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: 'agreement.template_edited',
          targetType: 'agreement_template',
          targetId: id,
          requestId: auditRequestId(),
          metadata: { versionNo: saved.versionNo, clauses: input.clauses.length },
        },
      });
      return saved;
    }, ORDINARY_TX_OPTIONS);
    return templateView(row);
  }

  /** Approving is idempotent: approving an already approved version returns it unchanged. */
  async approve(auth: AuthenticatedContext, id: string) {
    ownerOnly(auth);
    const organizationId = auth.organizationId;
    const row = await this.prisma.db.$transaction(async (tx) => {
      await this.lock(tx, organizationId);
      const template = await tx.agreementTemplate.findFirst({
        where: { id, organizationId },
        select: VIEW,
      });
      if (!template) throw new NotFoundException();
      if (template.status === 'APPROVED') return template;
      if (template.status !== 'DRAFT')
        throw new ConflictException({
          code: 'TEMPLATE_NOT_DRAFT',
          message: 'This wording was replaced by a newer approved version',
        });
      // Validate again at the moment of approval: what is approved is exactly what is hashed.
      const content = parseTemplateInput({
        title: template.title,
        clauses: template.clauses,
        retentionMonths: template.retentionMonths,
      });
      const now = new Date();
      const retired = await tx.agreementTemplate.findFirst({
        where: { organizationId, status: 'APPROVED' },
        select: { id: true, versionNo: true },
      });
      if (retired)
        await tx.agreementTemplate.updateMany({
          where: { id: retired.id, organizationId, status: 'APPROVED' },
          data: { status: 'RETIRED', retiredAt: now, updatedAt: now },
        });
      await tx.agreementTemplate.updateMany({
        where: { id, organizationId, status: 'DRAFT' },
        data: {
          status: 'APPROVED',
          contentSha256: templateHash(content),
          approvedAt: now,
          approvedByUserId: auth.userId,
          updatedAt: now,
        },
      });
      await tx.auditEvent.create({
        data: {
          organizationId,
          actorUserId: auth.userId,
          action: 'agreement.template_approved',
          targetType: 'agreement_template',
          targetId: id,
          requestId: auditRequestId(),
          metadata: {
            versionNo: template.versionNo,
            contentSha256: templateHash(content),
            retiredVersionNo: retired?.versionNo ?? null,
          },
        },
      });
      return tx.agreementTemplate.findFirstOrThrow({ where: { id, organizationId }, select: VIEW });
    }, ORDINARY_TX_OPTIONS);
    return templateView(row);
  }
}
