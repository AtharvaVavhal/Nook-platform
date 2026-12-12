import { ControlsModule } from '../controls/controls.module.js';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './access.guard.js';
import { DatabaseModule } from '../database/database.module.js';
import { AuthController } from './auth.controller.js';
import { AUTH_REPOSITORY, PrismaAuthRepository } from './auth.repository.js';
import { AuthService } from './auth.service.js';
import { CsrfService } from './csrf.service.js';
import { CsrfGuard, OriginGuard, RoleGuard, SessionGuard } from './auth.guards.js';
import { PlatformAccess } from '../platform/platform-access.js';
import { PasswordHasher } from './password-hasher.js';
import { SessionService } from './session.service.js';
import { AuthAuditService } from './auth-audit.service.js';
import { LoginThrottleService } from './throttle.service.js';
import { ResidentAuthCoreModule } from '../resident-auth/resident-auth-core.module.js';

@Module({
  imports: [DatabaseModule, ResidentAuthCoreModule, ControlsModule],
  controllers: [AuthController],
  providers: [
    PrismaAuthRepository,
    { provide: AUTH_REPOSITORY, useExisting: PrismaAuthRepository },
    PasswordHasher,
    SessionService,
    LoginThrottleService,
    AuthAuditService,
    AuthService,
    CsrfService,
    SessionGuard,
    OriginGuard,
    RoleGuard,
    CsrfGuard,
    PlatformAccess,
    // Global default-deny: every route must declare who may use it (see permissions.ts).
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
  exports: [
    PlatformAccess,
    PasswordHasher,
    LoginThrottleService,
    AuthService,
    SessionService,
    SessionGuard,
    OriginGuard,
    RoleGuard,
    CsrfGuard,
    CsrfService,
  ],
})
export class AuthModule {}
