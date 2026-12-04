import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { CSRF_HEADER, parseCookies } from '../auth/auth.guards.js';
import { CsrfService } from '../auth/csrf.service.js';
import type { PlatformStage } from '../auth/permissions.js';
import type { HttpRequest } from '../auth/auth.types.js';
import { loadRuntimeConfig } from '../config.js';
import { PrismaService } from '../database/prisma.service.js';

export const PLATFORM_SESSION_COOKIE = 'nook_platform_session';
export const PLATFORM_CSRF_COOKIE = 'nook_platform_csrf';
export const PLATFORM_DEVICE_COOKIE = 'nook_platform_device';
export const DEVICE_MS = 90 * 24 * 60 * 60 * 1000;
export const PENDING_MS = 5 * 60 * 1000;
export const IDLE_MS = 15 * 60 * 1000;
export const ABSOLUTE_MS = 4 * 60 * 60 * 1000;
export const STEP_UP_MS = 5 * 60 * 1000;

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export interface PlatformContext {
  readonly sessionId: string;
  readonly adminId: string;
  readonly email: string;
  readonly displayName: string;
  readonly mfaVerifiedAt: Date | null;
  readonly absoluteExpiresAt: Date;
  readonly passwordChangeRequired: boolean;
  readonly mfaEnrolled: boolean;
}

export type PlatformRequest = HttpRequest & { platform?: PlatformContext };

/** The single place that decides whether a request may reach a Superadmin route. Called by the global AccessGuard. */
@Injectable()
export class PlatformAccess {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CsrfService) private readonly csrf: CsrfService,
  ) {}

  async authorize(
    request: PlatformRequest & { method?: string },
    stage: PlatformStage,
    duringPasswordChange: boolean,
  ): Promise<void> {
    const origin = loadRuntimeConfig().platformWebOrigin;
    if (!origin) throw new NotFoundException();
    const reads = request.method === 'GET' || request.method === 'HEAD';
    const sent = request.headers.origin;
    if (sent === undefined ? !reads : sent !== origin) {
      throw new ForbiddenException({ code: 'INVALID_ORIGIN' });
    }
    const cookies = parseCookies(request.headers.cookie);
    if (!reads) {
      const header = request.headers[CSRF_HEADER];
      const token = Array.isArray(header) ? header[0] : header;
      if (!this.csrf.matches(cookies.get(PLATFORM_CSRF_COOKIE), token)) {
        throw new ForbiddenException({ code: 'INVALID_CSRF_TOKEN' });
      }
    }
    if (stage === 'anonymous') return;
    const context = await this.session(cookies.get(PLATFORM_SESSION_COOKIE));
    if (!context) throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
    request.platform = context;
    if (stage === 'any') return;
    if (stage === 'pending') {
      if (context.mfaVerifiedAt) throw new ForbiddenException({ code: 'MFA_ALREADY_VERIFIED' });
      return;
    }
    if (!context.mfaVerifiedAt) throw new ForbiddenException({ code: 'MFA_REQUIRED' });
    if (context.passwordChangeRequired && !duringPasswordChange) {
      throw new ForbiddenException({ code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    if (stage === 'sensitive' && Date.now() - context.mfaVerifiedAt.getTime() > STEP_UP_MS) {
      throw new ForbiddenException({ code: 'STEP_UP_REQUIRED' });
    }
  }

  private async session(token: string | undefined): Promise<PlatformContext | null> {
    if (!token) return null;
    const session = await this.prisma.db.platformSession.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { admin: true },
    });
    const now = Date.now();
    if (
      !session ||
      session.revokedAt ||
      session.admin.status !== 'ACTIVE' ||
      now >= session.idleExpiresAt.getTime() ||
      now >= session.absoluteExpiresAt.getTime()
    ) {
      return null;
    }
    // A half-signed-in session is never extended.
    if (session.mfaVerifiedAt) {
      await this.prisma.db.platformSession.update({
        where: { id: session.id },
        data: {
          lastSeenAt: new Date(now),
          idleExpiresAt: new Date(Math.min(now + IDLE_MS, session.absoluteExpiresAt.getTime())),
        },
      });
    }
    return {
      sessionId: session.id,
      adminId: session.admin.id,
      email: session.admin.email,
      displayName: session.admin.displayName,
      mfaVerifiedAt: session.mfaVerifiedAt,
      absoluteExpiresAt: session.absoluteExpiresAt,
      passwordChangeRequired: session.admin.passwordChangeRequired,
      mfaEnrolled: session.admin.totpEnrolledAt !== null,
    };
  }
}
