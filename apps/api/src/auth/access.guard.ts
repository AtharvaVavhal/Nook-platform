import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { loadRuntimeConfig } from '../config.js';
import { log } from '../observability/json-logger.js';
import { authenticateRequest, parseCookies } from './auth.guards.js';
import { RESIDENT_SESSION_COOKIE } from '../resident-auth/policy.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { ResidentSessionService } from '../resident-auth/resident-session.service.js';
import type { AuthenticatedRequest } from './auth.types.js';
import {
  PERMISSION_MODULE,
  PLATFORM_MANAGEMENT_KEY,
  RESIDENT_PERMISSION_MODULE,
  ROUTE_ACCESS_KEY,
  residentHasPermission,
  roleHasPermission,
  type RouteAccess,
} from './permissions.js';
import { PlatformAccess } from '../platform/platform-access.js';
import { ModuleAccessService } from '../controls/limits.service.js';
import { SessionService } from './session.service.js';

/**
 * Global default-deny guard (registered once, as APP_GUARD). Runs before any controller-level guard.
 *
 *  - no declaration              -> 403 ROUTE_NOT_DECLARED (a new route is closed until someone decides who may use it)
 *  - @Public()                   -> allowed without a session
 *  - @SelfService()              -> any role with a valid session
 *  - @RequirePermission(p)       -> valid session AND the role holds p, otherwise 403 INSUFFICIENT_ROLE
 *  - @ResidentSessionOnly() / @RequireResidentPermission(p)
 *                                -> a valid RESIDENT session (its own cookie and table); a staff session is not accepted here
 *  - a resident session on any staff route -> 403 INSUFFICIENT_ROLE (the principal is known and holds no staff permission)
 *  - @Platform(stage)            -> the Superadmin principal only (platform/platform-access.ts)
 *
 * Existing controller guards (SessionGuard, Origin/CSRF, RoleGuard) and in-service role rules still run after
 * this guard; nothing is removed.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionService) private readonly sessions: SessionService,
    // Optional so a bare AccessGuard (tests, probes) still works without the resident module.
    @Optional()
    @Inject(ResidentSessionService)
    private readonly residentSessions?: ResidentSessionService,
    @Optional()
    @Inject(PlatformAccess)
    private readonly platform?: PlatformAccess,
    @Optional()
    @Inject(ModuleAccessService)
    private readonly modules?: ModuleAccessService,
  ) {}

  private residentSecret(request: ResidentAuthenticatedRequest): string {
    return parseCookies(request.headers.cookie).get(RESIDENT_SESSION_COOKIE) ?? '';
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') throw new ForbiddenException({ code: 'ROUTE_NOT_DECLARED' });
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const access = this.reflector.getAllAndOverride<RouteAccess | undefined>(ROUTE_ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!access) {
      log.warn('route has no access declaration', {
        context: 'access',
        route: `${context.getClass().name}.${context.getHandler().name}`,
      });
      throw new ForbiddenException({ code: 'ROUTE_NOT_DECLARED' });
    }
    if (access.kind === 'public') return true;
    if (access.kind === 'platform') {
      // Only the platform cookie is ever read here; staff and resident sessions mean nothing on these routes.
      if (!this.platform) throw new ForbiddenException({ code: 'ROUTE_NOT_DECLARED' });
      const management = this.reflector.getAllAndOverride<boolean | undefined>(
        PLATFORM_MANAGEMENT_KEY,
        [context.getHandler(), context.getClass()],
      );
      // Before the origin, CSRF or session checks: a switched-off management route reveals nothing, even to an administrator.
      if (management && !loadRuntimeConfig().platformManagementEnabled) {
        throw new NotFoundException();
      }
      await this.platform.authorize(request, access.stage, access.duringPasswordChange);
      return true;
    }
    if (access.kind === 'resident') {
      const resident = await this.residentSessions?.authenticate(this.residentSecret(request));
      if (!resident) throw new UnauthorizedException({ code: 'UNAUTHENTICATED' });
      (request as ResidentAuthenticatedRequest).residentAuth = resident;
      // A suspended hostel's residents may read and sign out, nothing else. Covers resident routes added later too.
      const method = (request as { method?: string }).method;
      const path = (request.originalUrl ?? '').split('?')[0] ?? '';
      if (
        resident.serviceRestricted &&
        method !== 'GET' &&
        method !== 'HEAD' &&
        !path.endsWith('/resident-auth/logout')
      ) {
        throw new ForbiddenException({ code: 'HOSTEL_SERVICE_RESTRICTED' });
      }
      if (access.permission && !residentHasPermission(access.permission)) {
        throw new ForbiddenException({ code: 'INSUFFICIENT_ROLE' });
      }
      // The Resident portal module itself is part of portal eligibility (session and sign-in); a further module may be needed.
      const needed = access.permission && RESIDENT_PERMISSION_MODULE[access.permission];
      if (needed) await this.modules?.assertEnabled(resident.organizationId, needed);
      return true;
    }
    let auth;
    try {
      auth = await authenticateRequest(this.sessions, request);
    } catch (error) {
      // No staff session. If the caller holds a valid RESIDENT session they are a known principal without staff rights: 403, not 401.
      if (error instanceof UnauthorizedException && this.residentSessions) {
        const resident = await this.residentSessions.identify(this.residentSecret(request));
        if (resident) {
          log.warn('resident principal refused on a staff route', {
            context: 'access',
            route: `${context.getClass().name}.${context.getHandler().name}`,
          });
          throw new ForbiddenException({ code: 'INSUFFICIENT_ROLE' });
        }
      }
      throw error;
    }
    if (access.kind === 'self') return true;
    if (access.kind === 'permission' && roleHasPermission(auth.role, access.permission)) {
      // Module entitlement, after authentication and the role check and before any controller code runs.
      const needed = PERMISSION_MODULE[access.permission];
      if (needed) await this.modules?.assertEnabled(auth.organizationId, needed);
      return true;
    }
    log.warn('permission denied', {
      context: 'access',
      permission: access.kind === 'permission' ? access.permission : 'unknown',
      role: String(auth.role),
      route: `${context.getClass().name}.${context.getHandler().name}`,
    });
    throw new ForbiddenException({ code: 'INSUFFICIENT_ROLE' });
  }
}
