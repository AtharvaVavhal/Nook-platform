import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { identifierTag } from '../auth/auth-security.js';
import { PasswordHasher } from '../auth/password-hasher.js';
import { randomTemporaryPassword, TEMP_PASSWORD_HOURS } from '../auth/temporary-password.js';
import { LoginThrottleService } from '../auth/throttle.service.js';
import { isTransientError, schedulerMonths } from '../jobs/schedule-months.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import {
  isUuid,
  parseConfirmName,
  parseOwner,
  parseProperty,
  parseProfile,
  parseReason,
  parseSuspension,
  type Body,
} from './hostel.input.js';
import { STATE_FILTER, stateOf, type HostelState } from './org-state.js';
import type { PlatformContext } from './platform-access.js';
import { LimitsService } from '../controls/limits.service.js';

type Tx = Prisma.TransactionClient;
/** The current month in Asia/Kolkata: automatic invoicing restarts here. */
const currentMonth = () => schedulerMonths(new Date(), 0)[0]!;

/** The only audit details a hostel's history shows. */
const HISTORY_FIELDS = [
  'kind',
  'reason',
  'fields',
  'role',
  'revokedSessions',
  // Configuration changes (V2.5c): what it was, what it became, and for which module, flag or limit.
  'control',
  'key',
  'previous',
  'next',
] as const;

/**
 * Where an invitation stands: PENDING (temporary password not yet used and not expired), EXPIRED (it ran out or was used
 * without a new password being chosen), ACCEPTED (the person chose their own password) or DISABLED.
 */
const invitationOf = (
  user: {
    status: string;
    passwordChangeRequired: boolean;
    temporaryPasswordExpiresAt: Date | null;
    temporaryPasswordUsedAt: Date | null;
  },
  now: Date,
): 'PENDING' | 'EXPIRED' | 'ACCEPTED' | 'DISABLED' => {
  if (user.status !== 'ACTIVE') return 'DISABLED';
  if (!user.passwordChangeRequired) return 'ACCEPTED';
  return user.temporaryPasswordExpiresAt &&
    !user.temporaryPasswordUsedAt &&
    user.temporaryPasswordExpiresAt > now
    ? 'PENDING'
    : 'EXPIRED';
};

const notFound = () => new NotFoundException({ code: 'NOT_FOUND' });
const conflict = (code: string, message: string) => new ConflictException({ code, message });

/**
 * Hostels and their owner and staff accounts, for platform administrators. Deliberately cross-tenant, so it reads only
 * what an administrator needs: hostel records, staff accounts and COUNTS. No resident name, phone, document or amount
 * is ever selected here. Every write is one transaction with its audit row.
 */
@Injectable()
export class HostelsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordHasher) private readonly passwords: PasswordHasher,
    @Inject(LoginThrottleService) private readonly throttle: LoginThrottleService,
    @Inject(LimitsService) private readonly limits: LimitsService,
  ) {}

  private audit(
    tx: Tx,
    context: PlatformContext,
    action: string,
    organizationId: string | null,
    target: { type: 'hostel' | 'user' | 'property' | 'feature'; id: string },
    extra: Prisma.InputJsonObject = {},
  ) {
    return tx.auditEvent.create({
      data: {
        organizationId,
        platformAdminId: context.adminId,
        action,
        targetType: target.type,
        targetId: target.id,
        requestId: auditRequestId(),
        metadata: { result: 'success', ...extra },
      },
    });
  }

  private async counts(ids: string[]) {
    const db = this.prisma.db;
    const where = { organizationId: { in: ids } };
    const floor = { archivedAt: null, property: { archivedAt: null } };
    const [rooms, beds, residents] = await Promise.all([
      db.room.groupBy({
        by: ['organizationId'],
        where: { ...where, archivedAt: null, floor },
        _count: { _all: true },
      }),
      db.bed.groupBy({
        by: ['organizationId'],
        where: { ...where, archivedAt: null, room: { archivedAt: null, floor } },
        _count: { _all: true },
      }),
      db.resident.groupBy({
        by: ['organizationId'],
        where: { ...where, status: 'ACTIVE' },
        _count: { _all: true },
      }),
    ]);
    const of = (rows: { organizationId: string; _count: { _all: number } }[], id: string) =>
      rows.find((row) => row.organizationId === id)?._count._all ?? 0;
    return (id: string) => ({
      rooms: of(rooms, id),
      beds: of(beds, id),
      activeResidents: of(residents, id),
    });
  }

  async list(query: unknown, state: unknown) {
    const search = typeof query === 'string' ? query.trim().slice(0, 100) : '';
    const rows = await this.prisma.db.organization.findMany({
      where: {
        ...(typeof state === 'string' && state in STATE_FILTER
          ? STATE_FILTER[state as HostelState]
          : {}),
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' } },
                { city: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 200,
    });
    const counts = await this.counts(rows.map((row) => row.id));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      city: row.city,
      state: stateOf(row),
      suspensionKind: row.suspensionKind,
      bedCapacity: row.bedCapacity,
      createdAt: row.createdAt,
      ...counts(row.id),
    }));
  }

  private async find(id: string) {
    const row = isUuid(id) ? await this.prisma.db.organization.findUnique({ where: { id } }) : null;
    if (!row) throw notFound();
    return row;
  }

  async detail(id: string) {
    const row = await this.find(id);
    const [counts, accounts, properties] = await Promise.all([
      this.counts([row.id]),
      this.accounts(undefined, row.id),
      this.prisma.db.property.findMany({
        where: { organizationId: row.id, archivedAt: null },
        select: { id: true, code: true, name: true, createdAt: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ]);
    const tally = counts(row.id);
    const owners = accounts.filter((a) => a.role === 'OWNER' && a.access === 'ACTIVE');
    return {
      id: row.id,
      name: row.name,
      publicId: row.publicId,
      state: stateOf(row),
      suspension: row.suspendedAt
        ? { at: row.suspendedAt, kind: row.suspensionKind, reason: row.suspensionReason }
        : null,
      contactName: row.contactName,
      contactPhone: row.contactPhone,
      contactEmail: row.contactEmail,
      city: row.city,
      bedCapacity: row.bedCapacity,
      createdAt: row.createdAt,
      invoicingFromMonth: row.invoicingFromMonth,
      ...tally,
      accounts,
      properties,
      onboarding: {
        ownerAssigned: owners.length > 0,
        ownerSignedIn: owners.some((a) => a.lastLoginAt && !a.passwordChangeRequired),
        propertyAdded: properties.length > 0,
        roomsAdded: tally.rooms > 0,
        bedsAdded: tally.beds > 0,
        activated: !row.pendingActivation,
      },
    };
  }

  /**
   * A transaction in which no other hostel can take the same name. Serializable, so two requests that both saw the name
   * free cannot both commit; the loser is told to try again.
   */
  private async withFreeName<T>(
    name: string,
    ownId: string | null,
    work: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    const key = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
    try {
      return await this.prisma.db.$transaction(
        async (tx) => {
          const all = await tx.organization.findMany({ select: { id: true, name: true } });
          if (all.some((row) => row.id !== ownId && key(row.name) === key(name))) {
            throw conflict('DUPLICATE_HOSTEL', 'A hostel with this name already exists.');
          }
          return work(tx);
        },
        { isolationLevel: 'Serializable' },
      );
    } catch (error) {
      if (!isTransientError(error)) throw error;
      throw conflict('INVALID_STATE', 'Another change was made at the same moment. Try again.');
    }
  }

  private async temporary() {
    const password = randomTemporaryPassword();
    return {
      password,
      hash: await this.passwords.hash(password),
      expiresAt: new Date(Date.now() + TEMP_PASSWORD_HOURS * 3600_000),
    };
  }

  private async addAccount(
    tx: Tx,
    context: PlatformContext,
    organizationId: string,
    role: 'OWNER' | 'PROPERTY_MANAGER',
    owner: { email: string; displayName: string },
    temporary: { hash: string; expiresAt: Date },
  ) {
    const duplicate = () =>
      conflict('DUPLICATE_ACCOUNT', 'An account with this e-mail already exists.');
    // A new staff account counts against the contracted limit, in this same transaction.
    await this.limits.assertCanAdd(tx, organizationId, 'STAFF', 1);
    if (await tx.user.findUnique({ where: { loginIdentifier: owner.email } })) throw duplicate();
    const user = await tx.user
      .create({
        data: {
          loginIdentifier: owner.email,
          displayName: owner.displayName,
          passwordHash: temporary.hash,
          passwordChangeRequired: true,
          temporaryPasswordExpiresAt: temporary.expiresAt,
        },
      })
      .catch((error: { code?: string }) => {
        throw error.code === 'P2002' ? duplicate() : error;
      });
    await tx.membership.create({
      data: { organizationId, userId: user.id, role, status: 'ACTIVE' },
    });
    await this.audit(
      tx,
      context,
      'platform.account.provisioned',
      organizationId,
      { type: 'user', id: user.id },
      { role },
    );
    return user.id;
  }

  /** The hostel and, when given, its owner: both or neither. */
  async create(context: PlatformContext, body: Body) {
    const profile = parseProfile(body);
    const owner = body?.owner ? parseOwner(body.owner as Body) : null;
    const temporary = owner ? await this.temporary() : null;
    const id = await this.withFreeName(profile.name, null, async (tx) => {
      const organization = await tx.organization.create({
        data: { ...profile, pendingActivation: true },
      });
      await this.audit(tx, context, 'platform.hostel.created', organization.id, {
        type: 'hostel',
        id: organization.id,
      });
      if (owner) {
        await this.addAccount(tx, context, organization.id, 'OWNER', owner, temporary!);
      }
      return organization.id;
    });
    return {
      id,
      temporaryPassword: temporary?.password ?? null,
      expiresAt: temporary?.expiresAt ?? null,
    };
  }

  async update(context: PlatformContext, id: string, body: Body) {
    const row = await this.find(id);
    const profile = parseProfile(body);
    await this.withFreeName(profile.name, row.id, async (tx) => {
      await tx.organization.update({ where: { id: row.id }, data: profile });
      const changed = (Object.keys(profile) as (keyof typeof profile)[]).filter(
        (key) => profile[key] !== row[key],
      );
      await this.audit(
        tx,
        context,
        'platform.hostel.updated',
        row.id,
        { type: 'hostel', id: row.id },
        { fields: changed },
      );
    });
  }

  async activate(context: PlatformContext, id: string, body: Body) {
    const row = await this.find(id);
    if (parseConfirmName(body) !== row.name.trim()) {
      throw new BadRequestException({
        code: 'CONFIRMATION_MISMATCH',
        message: 'Type the hostel name exactly to confirm.',
      });
    }
    await this.prisma.db.$transaction(async (tx) => {
      const owners = await tx.membership.count({
        where: {
          organizationId: row.id,
          role: 'OWNER',
          status: 'ACTIVE',
          user: { status: 'ACTIVE' },
        },
      });
      if (!owners) throw conflict('OWNER_REQUIRED', 'Add an owner before activating this hostel.');
      const changed = await tx.organization.updateMany({
        where: { id: row.id, status: 'ACTIVE', pendingActivation: true, suspendedAt: null },
        data: { pendingActivation: false, invoicingFromMonth: currentMonth() },
      });
      if (changed.count !== 1) {
        throw conflict('INVALID_STATE', 'This hostel is not waiting for activation.');
      }
      await this.audit(tx, context, 'platform.hostel.activated', row.id, {
        type: 'hostel',
        id: row.id,
      });
    });
  }

  private endHostelSessions(tx: Tx, organizationId: string, reason: string) {
    return tx.session.updateMany({
      where: { activeOrganizationId: organizationId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  async suspend(context: PlatformContext, id: string, body: Body) {
    const row = await this.find(id);
    const { kind, reason, confirmName } = parseSuspension(body);
    if (confirmName !== row.name.trim()) {
      throw new BadRequestException({
        code: 'CONFIRMATION_MISMATCH',
        message: 'Type the hostel name exactly to confirm.',
      });
    }
    await this.prisma.db.$transaction(async (tx) => {
      const changed = await tx.organization.updateMany({
        where: { id: row.id, status: 'ACTIVE', suspendedAt: null },
        data: { suspendedAt: new Date(), suspensionKind: kind, suspensionReason: reason },
      });
      if (changed.count !== 1) {
        throw conflict('INVALID_STATE', 'This hostel is already suspended or disabled.');
      }
      const sessions = await this.endHostelSessions(tx, row.id, 'hostel_suspended');
      await this.audit(
        tx,
        context,
        'platform.hostel.suspended',
        row.id,
        { type: 'hostel', id: row.id },
        { kind, reason, revokedSessions: sessions.count },
      );
    });
  }

  async reactivate(context: PlatformContext, id: string, body: Body) {
    const row = await this.find(id);
    const reason = parseReason(body);
    await this.prisma.db.$transaction(async (tx) => {
      const changed = await tx.organization.updateMany({
        where: { id: row.id, suspendedAt: { not: null } },
        data: {
          suspendedAt: null,
          suspensionKind: null,
          suspensionReason: null,
          // Months missed while suspended are not billed automatically afterwards.
          invoicingFromMonth: currentMonth(),
        },
      });
      if (changed.count !== 1) throw conflict('INVALID_STATE', 'This hostel is not suspended.');
      // A sign-in racing the suspension must not come back to life now.
      await this.endHostelSessions(tx, row.id, 'hostel_reactivated');
      await this.audit(
        tx,
        context,
        'platform.hostel.reactivated',
        row.id,
        { type: 'hostel', id: row.id },
        { kind: row.suspensionKind, reason },
      );
    });
  }

  // ------------------------------------------------------------------ accounts

  async accounts(query: unknown, hostelId?: unknown) {
    const search = typeof query === 'string' ? query.trim().slice(0, 100) : '';
    if (hostelId !== undefined && hostelId !== '' && !isUuid(hostelId)) throw notFound();
    const rows = await this.prisma.db.membership.findMany({
      where: {
        ...(isUuid(hostelId) ? { organizationId: hostelId } : {}),
        ...(search
          ? {
              OR: [
                { user: { loginIdentifier: { contains: search, mode: 'insensitive' } } },
                { user: { displayName: { contains: search, mode: 'insensitive' } } },
                { organization: { name: { contains: search, mode: 'insensitive' } } },
              ],
            }
          : {}),
      },
      include: {
        user: true,
        organization: true,
      },
      orderBy: [{ organization: { name: 'asc' } }, { user: { loginIdentifier: 'asc' } }],
      take: 200,
    });
    const now = new Date();
    const sessions = await this.prisma.db.session.groupBy({
      by: ['userId'],
      where: {
        userId: { in: rows.map((row) => row.userId) },
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      _count: { _all: true },
    });
    // Named fields only: the user row also holds the password hash.
    return rows.map((row) => ({
      userId: row.userId,
      name: row.user.displayName,
      email: row.user.loginIdentifier,
      role: row.role,
      access: row.status,
      status: row.user.status,
      lastLoginAt: row.user.lastLoginAt,
      passwordChangeRequired: row.user.passwordChangeRequired,
      temporaryPasswordExpired: Boolean(
        row.user.passwordChangeRequired &&
          row.user.temporaryPasswordExpiresAt &&
          (row.user.temporaryPasswordUsedAt || row.user.temporaryPasswordExpiresAt <= now),
      ),
      invitation: invitationOf(row.user, now),
      invitationExpiresAt:
        invitationOf(row.user, now) === 'PENDING' ? row.user.temporaryPasswordExpiresAt : null,
      activeSessions: sessions.find((s) => s.userId === row.userId)?._count._all ?? 0,
      hostel: {
        id: row.organizationId,
        name: row.organization.name,
        state: stateOf(row.organization),
      },
    }));
  }

  /** An owner or a manager of the whole hostel. The role comes from the route, never from the request body. */
  async provisionAccount(
    context: PlatformContext,
    hostelId: string,
    role: 'OWNER' | 'PROPERTY_MANAGER',
    body: Body,
  ) {
    const hostel = await this.find(hostelId);
    if (hostel.status !== 'ACTIVE') throw conflict('INVALID_STATE', 'This hostel is disabled.');
    const person = parseOwner(body);
    const temporary = await this.temporary();
    const userId = await this.prisma.db.$transaction((tx) =>
      this.addAccount(tx, context, hostel.id, role, person, temporary),
    );
    return { userId, temporaryPassword: temporary.password, expiresAt: temporary.expiresAt };
  }

  /** A property with a code and a name; the owner builds floors, rooms and beds in the staff app. */
  async createProperty(context: PlatformContext, hostelId: string, body: Body) {
    const hostel = await this.find(hostelId);
    if (hostel.status !== 'ACTIVE') throw conflict('INVALID_STATE', 'This hostel is disabled.');
    const input = parseProperty(body);
    try {
      return await this.prisma.db.$transaction(async (tx) => {
        await this.limits.assertCanAdd(tx, hostel.id, 'PROPERTIES', 1);
        const property = await tx.property.create({
          data: { organizationId: hostel.id, ...input },
        });
        await this.audit(tx, context, 'platform.property.created', hostel.id, {
          type: 'property',
          id: property.id,
        });
        return { id: property.id, code: property.code, name: property.name };
      });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') {
        throw conflict('DUPLICATE_PROPERTY', 'This hostel already has a property with that code.');
      }
      throw error;
    }
  }

  /** What happened to this one hostel, newest first. Named fields only; never a password or a resident. */
  async history(id: string, before: unknown) {
    const row = await this.find(id);
    const cursor = typeof before === 'string' ? new Date(before) : undefined;
    const events = await this.prisma.db.auditEvent.findMany({
      where: {
        organizationId: row.id,
        action: { startsWith: 'platform.' },
        ...(cursor && !Number.isNaN(cursor.getTime()) ? { occurredAt: { lt: cursor } } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 50,
      include: { platformAdmin: { select: { email: true } } },
    });
    return events.map((event) => {
      const meta = (event.metadata ?? {}) as Record<string, unknown>;
      return {
        id: event.id,
        occurredAt: event.occurredAt,
        action: event.action,
        actor: event.platformAdmin?.email ?? null,
        targetType: event.targetType,
        targetId: event.targetId,
        details: Object.fromEntries(
          HISTORY_FIELDS.filter((key) => key in meta).map((key) => [key, meta[key]]),
        ),
      };
    });
  }

  /** A hostel account: a user with a membership. Platform administrators live in another table and cannot match. */
  private async account(userId: string) {
    const user = isUuid(userId)
      ? await this.prisma.db.user.findUnique({
          where: { id: userId },
          include: { memberships: { orderBy: { createdAt: 'asc' } } },
        })
      : null;
    if (!user?.memberships[0]) throw notFound();
    return { user, organizationId: user.memberships[0].organizationId };
  }

  private endUserSessions(tx: Tx, userId: string, reason: string) {
    return tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: reason },
    });
  }

  /** New temporary password, every session ended, sign-in lock cleared. Does not re-enable a disabled account. */
  async resetAccess(context: PlatformContext, userId: string) {
    const { user, organizationId } = await this.account(userId);
    const temporary = await this.temporary();
    await this.prisma.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: temporary.hash,
          passwordChangeRequired: true,
          temporaryPasswordExpiresAt: temporary.expiresAt,
          temporaryPasswordUsedAt: null,
        },
      });
      const sessions = await this.endUserSessions(tx, user.id, 'password_reset');
      await this.audit(
        tx,
        context,
        'platform.account.reset',
        organizationId,
        { type: 'user', id: user.id },
        { revokedSessions: sessions.count, account: identifierTag(user.loginIdentifier) },
      );
    });
    await this.throttle.reset({ scope: 'IDENTIFIER', value: user.loginIdentifier });
    return { temporaryPassword: temporary.password, expiresAt: temporary.expiresAt };
  }

  async setAccountStatus(context: PlatformContext, userId: string, status: 'ACTIVE' | 'DISABLED') {
    const { user, organizationId } = await this.account(userId);
    await this.prisma.db.$transaction(async (tx) => {
      // Re-enabling a disabled account puts one more active account against the limit.
      if (status === 'ACTIVE') await this.limits.assertCanAdd(tx, organizationId, 'STAFF', 1);
      const changed = await tx.user.updateMany({
        where: { id: user.id, status: status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' },
        data: { status },
      });
      if (changed.count !== 1) {
        throw conflict('INVALID_STATE', `This account is already ${status.toLowerCase()}.`);
      }
      // Either way: re-enabling must not revive anything.
      const sessions = await this.endUserSessions(tx, user.id, 'account_status_changed');
      await this.audit(
        tx,
        context,
        status === 'ACTIVE' ? 'platform.account.enabled' : 'platform.account.disabled',
        organizationId,
        { type: 'user', id: user.id },
        { revokedSessions: sessions.count },
      );
    });
  }

  async revokeSessions(context: PlatformContext, userId: string) {
    const { user, organizationId } = await this.account(userId);
    return this.prisma.db.$transaction(async (tx) => {
      const sessions = await this.endUserSessions(tx, user.id, 'revoked_by_platform');
      await this.audit(
        tx,
        context,
        'platform.account.sessions_revoked',
        organizationId,
        { type: 'user', id: user.id },
        { revokedSessions: sessions.count },
      );
      return { revoked: sessions.count };
    });
  }
}
