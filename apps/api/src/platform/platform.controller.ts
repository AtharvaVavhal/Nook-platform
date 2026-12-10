import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { CsrfService } from '../auth/csrf.service.js';
import type { HttpResponse } from '../auth/auth.types.js';
import { parseCookies } from '../auth/auth.guards.js';
import { Platform } from '../auth/permissions.js';
import { loadRuntimeConfig } from '../config.js';
import {
  ABSOLUTE_MS,
  DEVICE_MS,
  PLATFORM_DEVICE_COOKIE,
  PLATFORM_CSRF_COOKIE,
  PLATFORM_SESSION_COOKIE,
  type PlatformContext,
  type PlatformRequest,
} from './platform-access.js';
import { PlatformService } from './platform.service.js';
import { clientAddress } from '../auth/client-address.js';

type Input = Record<string, unknown> | undefined;
type Client = PlatformRequest & { ip?: string };

/** Host-only, never readable by script, never sent cross-site, and only sent to platform routes. Secure in production. */
export const platformCookieOptions = (maxAge: number, config = loadRuntimeConfig()) => ({
  httpOnly: true,
  secure: config.secureCookies,
  sameSite: 'strict' as const,
  path: '/api/v1/platform',
  maxAge,
});
const cookie = (maxAge: number) => platformCookieOptions(maxAge);

const publicContext = (c: PlatformContext) => ({
  email: c.email,
  displayName: c.displayName,
  mfaVerified: c.mfaVerifiedAt !== null,
  passwordChangeRequired: c.passwordChangeRequired,
  /** Lets the app show customer-management sections only when the API will answer them. */
  management: loadRuntimeConfig().platformManagementEnabled === true,
});

@Controller('platform')
export class PlatformController {
  constructor(
    @Inject(PlatformService) private readonly platform: PlatformService,
    @Inject(CsrfService) private readonly csrf: CsrfService,
  ) {}

  @Platform('anonymous')
  @Get('auth/csrf')
  token(@Res({ passthrough: true }) response: HttpResponse) {
    const csrfToken = this.csrf.createToken();
    response.cookie(PLATFORM_CSRF_COOKIE, csrfToken, cookie(ABSOLUTE_MS));
    response.setHeader('Cache-Control', 'no-store');
    return { data: { csrfToken } };
  }

  private setSession(response: HttpResponse, token: string, expires: Date) {
    response.cookie(PLATFORM_SESSION_COOKIE, token, cookie(expires.getTime() - Date.now()));
    response.setHeader('Cache-Control', 'no-store');
  }

  @Platform('anonymous')
  @Post('auth/login')
  @HttpCode(200)
  async login(
    @Body() body: Input,
    @Req() request: Client,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const result = await this.platform.login(
      body?.email,
      body?.password,
      clientAddress(request.ip),
      parseCookies(request.headers.cookie).get(PLATFORM_DEVICE_COOKIE),
    );
    this.setSession(response, result.token, result.absoluteExpiresAt);
    return { data: { next: result.next } };
  }

  @Platform('pending')
  @Post('auth/mfa/enroll')
  @HttpCode(200)
  async enroll(@Req() request: Client, @Res({ passthrough: true }) response: HttpResponse) {
    response.setHeader('Cache-Control', 'no-store');
    return { data: await this.platform.enroll(request.platform!) };
  }

  @Platform('pending')
  @Post('auth/mfa/verify')
  @HttpCode(200)
  async verify(
    @Body() body: Input,
    @Req() request: Client,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    const result = await this.platform.verify(request.platform!, body?.code, body?.recoveryCode);
    this.setSession(response, result.token, result.absoluteExpiresAt);
    // Set only after BOTH factors.
    response.cookie(
      PLATFORM_DEVICE_COOKIE,
      this.platform.deviceFor(request.platform!.email),
      cookie(DEVICE_MS),
    );
    return { data: { recoveryCodes: result.recoveryCodes ?? null } };
  }

  @Platform('active', true)
  @Get('auth/me')
  me(@Req() request: Client) {
    return { data: publicContext(request.platform!) };
  }

  @Platform('any')
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() request: Client, @Res({ passthrough: true }) response: HttpResponse) {
    await this.platform.logout(request.platform!);
    response.cookie(PLATFORM_SESSION_COOKIE, '', cookie(0));
  }

  @Platform('active', true)
  @Post('auth/step-up')
  @HttpCode(204)
  async stepUp(@Body() body: Input, @Req() request: Client) {
    await this.platform.stepUp(request.platform!, body?.code);
  }

  @Platform('sensitive', true)
  @Post('auth/password')
  @HttpCode(204)
  async password(@Body() body: Input, @Req() request: Client) {
    await this.platform.changePassword(request.platform!, body?.currentPassword, body?.newPassword);
  }

  @Platform('active')
  @Get('sessions')
  async sessions(@Req() request: Client) {
    return { data: await this.platform.sessions(request.platform!) };
  }

  @Platform('sensitive')
  @Post('sessions/:id/revoke')
  @HttpCode(204)
  async revoke(@Param('id') id: string, @Req() request: Client) {
    await this.platform.revokeSession(request.platform!, id);
  }

  @Platform('sensitive')
  @Post('recovery-codes')
  @HttpCode(200)
  async recoveryCodes(@Req() request: Client, @Res({ passthrough: true }) response: HttpResponse) {
    response.setHeader('Cache-Control', 'no-store');
    return {
      data: { recoveryCodes: await this.platform.regenerateRecoveryCodes(request.platform!) },
    };
  }

  @Platform('active')
  @Get('audit-events')
  async audit(@Query('before') before: unknown) {
    return { data: await this.platform.auditEvents(before) };
  }
}
