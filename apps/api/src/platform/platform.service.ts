import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { checkNewPassword, describePasswordProblem } from '../auth/auth-security.js';
import { PasswordHasher } from '../auth/password-hasher.js';
import { LoginThrottleService, type ThrottleKey } from '../auth/throttle.service.js';
import { loadRuntimeConfig } from '../config.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Prisma } from '../generated/client.js';
import { auditRequestId } from '../observability/request-context.js';
import {
  ABSOLUTE_MS,
  DEVICE_MS,
  hashToken,
  IDLE_MS,
  PENDING_MS,
  type PlatformContext,
} from './platform-access.js';
import {
  base32Encode,
  decryptSecret,
  deviceToken,
  isKnownDevice,
  encryptSecret,
  hashRecoveryCode,
  matchTotpStep,
  newRecoveryCode,
  RECOVERY_CODE_COUNT,
} from './totp.js';

const DUMMY_HASH =
  'scrypt$BwcHBwcHBwcHBwcHBwcHBw$4jEHwRyxQAtuUIG87rGkFLwxMj3X2njs208tYSC9ojdg5iSVHSJdY1HaZku_qv4QPTJmPYVHDQrhMJHunQXSYA';

type Db = Prisma.TransactionClient;

/** Audit row for a platform administrator. Callers pass only identifiers and short reasons, never a secret. */
function auditRow(
  action: string,
  adminId: string | null,
  result: 'success' | 'failure',
  target?: { type: string; id: string },
  extra: Prisma.InputJsonObject = {},
) {
  return {
    action,
    platformAdminId: adminId,
    targetType: target?.type ?? 'platform_admin',
    targetId: target?.id ?? adminId,
    requestId: auditRequestId(),
    metadata: { result, ...extra },
  };
}

@Injectable()
export class PlatformService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(PasswordHasher) private readonly passwords: PasswordHasher,
    @Inject(LoginThrottleService) private readonly throttle: LoginThrottleService,
  ) {}

  private key(): Buffer {
    const key = loadRuntimeConfig().platformMfaKey;
    if (!key) throw new NotFoundException();
    return key;
  }

  private async refuseIfLocked(keys: readonly ThrottleKey[], adminId: string | null) {
    const until = await this.throttle.lockedUntil(keys);
    if (!until) return;
    await this.prisma.db.auditEvent.create({
      data: auditRow('platform.auth.throttled', adminId, 'failure'),
    });
    throw new HttpException(
      {
        code: 'RATE_LIMITED',
        retryAfterSeconds: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private async failed(keys: readonly ThrottleKey[], action: string, adminId: string | null) {
    await Promise.all(keys.map((key) => this.throttle.recordFailure(key)));
    await this.prisma.db.auditEvent.create({ data: auditRow(action, adminId, 'failure') });
  }

  private newSession(db: Db, adminId: string, verified: boolean, absolute?: Date) {
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const absoluteExpiresAt =
      absolute ?? new Date(now.getTime() + (verified ? ABSOLUTE_MS : PENDING_MS));
    return db.platformSession
      .create({
        data: {
          platformAdminId: adminId,
          tokenHash: hashToken(token),
          createdAt: now,
          lastSeenAt: now,
          idleExpiresAt: new Date(
            Math.min(now.getTime() + (verified ? IDLE_MS : PENDING_MS), +absoluteExpiresAt),
          ),
          absoluteExpiresAt,
          mfaVerifiedAt: verified ? now : null,
        },
      })
      .then((session) => ({ token, sessionId: session.id, absoluteExpiresAt }));
  }

  /** Password step. The session it returns can only be used to complete the second factor. */
  async login(email: unknown, password: unknown, address: string, device?: string) {
    if (typeof email !== 'string' || typeof password !== 'string' || password.length > 128) {
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
    }
    const identifier = email.trim().toLowerCase().slice(0, 254);
    const pair = { scope: 'IDENTIFIER', value: `platform\n${identifier}\n${address}` } as const;
    const account = { scope: 'IDENTIFIER', value: `platform\n${identifier}`, limit: 20 } as const;
    const source = { scope: 'ADDRESS', value: `platform\n${address}` } as const;
    const keys = [pair, account, source];
    // Anyone who knows an e-mail address can fill the account-wide counter. A browser that has signed in before is not
    // stopped by it; the limits for its own address still apply.
    const known = isKnownDevice(this.key(), identifier, device);
    await this.refuseIfLocked(known ? [pair, source] : keys, null);

    const admin = await this.prisma.db.platformAdmin.findUnique({ where: { email: identifier } });
    const matches = await this.passwords.verify(password, admin?.passwordHash ?? DUMMY_HASH);
    const spent =
      admin?.passwordChangeRequired &&
      (admin.temporaryPasswordUsedAt !== null ||
        !admin.temporaryPasswordExpiresAt ||
        admin.temporaryPasswordExpiresAt.getTime() <= Date.now());
    if (!admin || !matches || admin.status !== 'ACTIVE' || spent) {
      await this.failed(keys, 'platform.auth.login.failed', admin?.id ?? null);
      throw new UnauthorizedException({ code: 'INVALID_CREDENTIALS' });
    }
    await Promise.all([pair, account].map((key) => this.throttle.reset(key)));
    const session = await this.prisma.db.$transaction(async (tx) => {
      const created = await this.newSession(tx, admin.id, false);
      await tx.auditEvent.create({
        data: auditRow('platform.auth.password.accepted', admin.id, 'success'),
      });
      return created;
    });
    return { ...session, next: admin.totpEnrolledAt ? ('verify' as const) : ('enroll' as const) };
  }

  deviceFor(email: string) {
    return deviceToken(this.key(), email, Date.now() + DEVICE_MS);
  }

  /** A new secret for an administrator who has not enrolled yet. Shown to that administrator only. */
  async enroll(context: PlatformContext) {
    if (context.mfaEnrolled) throw new ConflictException({ code: 'MFA_ALREADY_ENROLLED' });
    const secret = randomBytes(20);
    const stored = await this.prisma.db.platformAdmin.updateMany({
      where: { id: context.adminId, totpEnrolledAt: null },
      data: { totpSecretEnc: encryptSecret(secret, this.key(), context.adminId) },
    });
    if (stored.count !== 1) throw new ConflictException({ code: 'MFA_ALREADY_ENROLLED' });
    const encoded = base32Encode(secret);
    const label = encodeURIComponent(`Nook Admin:${context.email}`);
    return {
      secret: encoded,
      otpauthUri: `otpauth://totp/${label}?secret=${encoded}&issuer=Nook%20Admin`,
    };
  }

  /** Checks a TOTP code and consumes its time step, so the same code can never be accepted twice. */
  private async consumeTotp(db: Db, adminId: string, code: string): Promise<boolean> {
    const admin = await db.platformAdmin.findUniqueOrThrow({ where: { id: adminId } });
    if (!admin.totpSecretEnc) return false;
    const step = matchTotpStep(decryptSecret(admin.totpSecretEnc, this.key(), adminId), code);
    if (step === null) return false;
    const claimed = await db.platformAdmin.updateMany({
      where: { id: adminId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step },
    });
    return claimed.count === 1;
  }

  private async newRecoveryCodes(db: Db, adminId: string): Promise<string[]> {
    await db.platformRecoveryCode.updateMany({
      where: { platformAdminId: adminId, usedAt: null },
      data: { usedAt: new Date() },
    });
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await db.platformRecoveryCode.createMany({
      data: codes.map((code) => ({ platformAdminId: adminId, codeHash: hashRecoveryCode(code) })),
    });
    return codes;
  }

  private mfaKey(adminId: string): ThrottleKey {
    return { scope: 'PASSWORD', value: `platform-mfa\n${adminId}` };
  }

  /** Second factor: completes enrolment the first time. Replaces the half session with a full one. */
  async verify(context: PlatformContext, code: unknown, recoveryCode: unknown) {
    const key = this.mfaKey(context.adminId);
    await this.refuseIfLocked([key], context.adminId);
    const result = await this.prisma.db.$transaction(async (tx) => {
      let method: 'totp' | 'recovery_code' | null = null;
      if (typeof code === 'string' && (await this.consumeTotp(tx, context.adminId, code))) {
        method = 'totp';
      } else if (typeof recoveryCode === 'string' && context.mfaEnrolled) {
        const used = await tx.platformRecoveryCode.updateMany({
          where: {
            platformAdminId: context.adminId,
            codeHash: hashRecoveryCode(recoveryCode),
            usedAt: null,
          },
          data: { usedAt: new Date() },
        });
        if (used.count === 1) method = 'recovery_code';
      }
      if (!method) return null;

      // The half session is consumed exactly once.
      const consumed = await tx.platformSession.updateMany({
        where: { id: context.sessionId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'mfa_completed' },
      });
      if (consumed.count !== 1) throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
      if (context.passwordChangeRequired) {
        const claimed = await tx.platformAdmin.updateMany({
          where: {
            id: context.adminId,
            temporaryPasswordUsedAt: null,
            temporaryPasswordExpiresAt: { gt: new Date() },
          },
          data: { temporaryPasswordUsedAt: new Date() },
        });
        if (claimed.count !== 1) throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
      }
      let recoveryCodes: string[] | undefined;
      if (!context.mfaEnrolled) {
        await tx.platformAdmin.update({
          where: { id: context.adminId },
          data: { totpEnrolledAt: new Date() },
        });
        recoveryCodes = await this.newRecoveryCodes(tx, context.adminId);
        await tx.auditEvent.create({
          data: auditRow('platform.auth.mfa.enrolled', context.adminId, 'success'),
        });
      }
      const session = await this.newSession(tx, context.adminId, true);
      await tx.auditEvent.create({
        data: auditRow('platform.auth.login.succeeded', context.adminId, 'success', undefined, {
          method,
        }),
      });
      return { ...session, recoveryCodes };
    });
    if (!result) {
      await this.failed([key], 'platform.auth.mfa.failed', context.adminId);
      throw new UnauthorizedException({ code: 'INVALID_MFA_CODE' });
    }
    await this.throttle.reset(key);
    return result;
  }

  async stepUp(context: PlatformContext, code: unknown) {
    const key = this.mfaKey(context.adminId);
    await this.refuseIfLocked([key], context.adminId);
    const ok = await this.prisma.db.$transaction(async (tx) => {
      if (typeof code !== 'string' || !(await this.consumeTotp(tx, context.adminId, code))) {
        return false;
      }
      await tx.platformSession.update({
        where: { id: context.sessionId },
        data: { mfaVerifiedAt: new Date() },
      });
      await tx.auditEvent.create({
        data: auditRow('platform.auth.step_up', context.adminId, 'success'),
      });
      return true;
    });
    if (!ok) {
      await this.failed([key], 'platform.auth.step_up', context.adminId);
      throw new BadRequestException({ code: 'INVALID_MFA_CODE' });
    }
    await this.throttle.reset(key);
  }

  async logout(context: PlatformContext) {
    await this.prisma.db.$transaction([
      this.prisma.db.platformSession.update({
        where: { id: context.sessionId },
        data: { revokedAt: new Date(), revokedReason: 'logout' },
      }),
      this.prisma.db.auditEvent.create({
        data: auditRow('platform.auth.logout', context.adminId, 'success'),
      }),
    ]);
  }

  async changePassword(context: PlatformContext, current: unknown, next: unknown) {
    const key = { scope: 'PASSWORD', value: `platform-password\n${context.adminId}` } as const;
    await this.refuseIfLocked([key], context.adminId);
    const admin = await this.prisma.db.platformAdmin.findUniqueOrThrow({
      where: { id: context.adminId },
    });
    if (
      typeof current !== 'string' ||
      !(await this.passwords.verify(current, admin.passwordHash))
    ) {
      await this.failed([key], 'platform.auth.password.change_failed', context.adminId);
      throw new BadRequestException({ code: 'CURRENT_PASSWORD_INVALID' });
    }
    const problem = checkNewPassword(next, current, admin.email);
    if (problem) {
      throw new BadRequestException({
        code: 'NEW_PASSWORD_REJECTED',
        reason: problem,
        message: describePasswordProblem(problem),
      });
    }
    const passwordHash = await this.passwords.hash(next as string);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.platformAdmin.update({
        where: { id: admin.id },
        data: {
          passwordHash,
          passwordChangeRequired: false,
          temporaryPasswordExpiresAt: null,
          temporaryPasswordUsedAt: null,
        },
      });
      await tx.platformSession.updateMany({
        where: { platformAdminId: admin.id, revokedAt: null, id: { not: context.sessionId } },
        data: { revokedAt: new Date(), revokedReason: 'password_changed' },
      });
      await tx.auditEvent.create({
        data: auditRow('platform.auth.password.changed', admin.id, 'success'),
      });
    });
    await this.throttle.reset(key);
  }

  async sessions(context: PlatformContext) {
    const rows = await this.prisma.db.platformSession.findMany({
      where: {
        platformAdminId: context.adminId,
        revokedAt: null,
        mfaVerifiedAt: { not: null },
        idleExpiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, createdAt: true, lastSeenAt: true },
    });
    return rows.map((row) => ({ ...row, current: row.id === context.sessionId }));
  }

  /** Only the caller's own sessions. */
  async revokeSession(context: PlatformContext, id: string) {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new NotFoundException();
    await this.prisma.db.$transaction(async (tx) => {
      const revoked = await tx.platformSession.updateMany({
        where: { id, platformAdminId: context.adminId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'revoked_by_admin' },
      });
      if (revoked.count !== 1) throw new NotFoundException();
      await tx.auditEvent.create({
        data: auditRow('platform.session.revoked', context.adminId, 'success', {
          type: 'platform_session',
          id,
        }),
      });
    });
  }

  async regenerateRecoveryCodes(context: PlatformContext) {
    return this.prisma.db.$transaction(async (tx) => {
      const codes = await this.newRecoveryCodes(tx, context.adminId);
      await tx.auditEvent.create({
        data: auditRow('platform.recovery_codes.regenerated', context.adminId, 'success'),
      });
      return codes;
    });
  }

  /**
   * Platform administrator events only. Hostel audit rows are not returned here: their metadata was written for the
   * hostel and has not been reviewed for what a platform administrator may see.
   */
  async auditEvents(before: unknown) {
    const cursor = typeof before === 'string' ? new Date(before) : undefined;
    const rows = await this.prisma.db.auditEvent.findMany({
      where: {
        action: { startsWith: 'platform.' },
        ...(cursor && !Number.isNaN(cursor.getTime()) ? { occurredAt: { lt: cursor } } : {}),
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: 50,
      include: { platformAdmin: { select: { email: true } } },
    });
    return rows.map((row) => ({
      id: row.id,
      occurredAt: row.occurredAt,
      action: row.action,
      actor: row.platformAdmin?.email ?? null,
      targetType: row.targetType,
      targetId: row.targetId,
      result: (row.metadata as { result?: string } | null)?.result ?? null,
    }));
  }
}
