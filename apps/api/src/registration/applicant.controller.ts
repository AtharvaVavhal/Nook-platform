import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { parseCookies } from '../auth/auth.guards.js';
import type { HttpRequest, HttpResponse } from '../auth/auth.types.js';
import { CsrfService } from '../auth/csrf.service.js';
import { Public } from '../auth/permissions.js';
import { requireObject } from '../common/input.js';
import { loadRuntimeConfig } from '../config.js';
import {
  RESIDENT_CSRF_COOKIE,
  RESIDENT_SESSION_ABSOLUTE_MS,
  RESIDENT_SESSION_COOKIE,
} from '../resident-auth/policy.js';
import {
  ResidentCsrfGuard,
  ResidentOriginGuard,
  ResidentPortalEnabledGuard,
} from '../resident-auth/resident-auth.guards.js';
import { ApplicantService, REGISTRATION_SESSION_MS } from './applicant.service.js';
import { clientAddress } from '../auth/client-address.js';

export const REGISTRATION_COOKIE = 'nook_registration_session';

const cookie = () => ({
  httpOnly: true,
  secure: loadRuntimeConfig().secureCookies,
  sameSite: 'strict' as const,
  path: '/',
});

/**
 * Applicant routes. Public to the access guard because an applicant is neither staff nor resident: each one that reads or
 * changes an application authenticates the applicant's own session first.
 */
@ApiTags('Resident registration')
@UseGuards(ResidentPortalEnabledGuard)
@Controller('resident-auth/registration')
export class ApplicantController {
  constructor(
    @Inject(ApplicantService) private readonly applicants: ApplicantService,
    @Inject(CsrfService) private readonly csrf: CsrfService,
  ) {}

  private token(request: HttpRequest): string {
    return parseCookies(request.headers.cookie).get(REGISTRATION_COOKIE) ?? '';
  }

  private applicant(request: HttpRequest) {
    return this.applicants.authenticate(this.token(request));
  }

  @Public()
  @Post('otp/request')
  @UseGuards(ResidentOriginGuard)
  @HttpCode(HttpStatus.OK)
  async requestCode(@Req() request: HttpRequest) {
    const body = requireObject(request.body);
    return {
      data: await this.applicants.requestCode(body.hostel, body.phone, clientAddress(request.ip)),
    };
  }

  @Public()
  @Post('otp/verify')
  @UseGuards(ResidentOriginGuard)
  @HttpCode(HttpStatus.OK)
  async verify(@Req() request: HttpRequest, @Res({ passthrough: true }) response: HttpResponse) {
    const body = requireObject(request.body);
    const result = await this.applicants.verifyCode(
      body.hostel,
      body.phone,
      body.code,
      clientAddress(request.ip),
    );
    if (result.state === 'SIGNED_IN') {
      response.cookie(RESIDENT_SESSION_COOKIE, result.residentSecret, {
        ...cookie(),
        maxAge: RESIDENT_SESSION_ABSOLUTE_MS,
      });
    } else if (result.state === 'APPLICATION') {
      response.cookie(REGISTRATION_COOKIE, result.registrationToken, {
        ...cookie(),
        maxAge: REGISTRATION_SESSION_MS,
      });
    }
    if (result.state === 'SIGNED_IN' || result.state === 'APPLICATION') {
      response.cookie(RESIDENT_CSRF_COOKIE, this.csrf.createToken(), {
        ...cookie(),
        maxAge: RESIDENT_SESSION_ABSOLUTE_MS,
      });
    }
    return { data: { state: result.state } };
  }

  @Public()
  @Get('application')
  async read(@Req() request: HttpRequest) {
    return { data: await this.applicants.view(await this.applicant(request)) };
  }

  @Public()
  @Put('application')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async save(@Req() request: HttpRequest) {
    const applicant = await this.applicant(request);
    const body = requireObject(request.body);
    return { data: await this.applicants.save(applicant, body.details, body.version) };
  }

  @Public()
  @Post('application/submit')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  @HttpCode(HttpStatus.OK)
  async submit(@Req() request: HttpRequest) {
    const applicant = await this.applicant(request);
    const body = requireObject(request.body);
    return { data: await this.applicants.submit(applicant, body.version) };
  }

  @Public()
  @Post('end')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  @HttpCode(HttpStatus.OK)
  async end(@Req() request: HttpRequest, @Res({ passthrough: true }) response: HttpResponse) {
    await this.applicants.end(this.token(request));
    response.clearCookie(REGISTRATION_COOKIE, cookie());
    return { data: { ended: true } };
  }
}
