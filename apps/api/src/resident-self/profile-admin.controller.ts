import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest, HttpResponse } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { ResidentProfileAdminService } from './profile-admin.service.js';

@UseGuards(SessionGuard)
@Controller('residents/:id')
export class ResidentProfileAdminController {
  constructor(
    @Inject(ResidentProfileAdminService) private readonly admin: ResidentProfileAdminService,
  ) {}

  @RequirePermission('resident.read')
  @Get('onboarding-profile')
  async read(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.admin.read(req.auth!.organizationId, id) };
  }

  @RequirePermission('resident.write')
  @Post('onboarding-profile/:section/verify')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async verify(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('section') section: string,
  ) {
    return { data: await this.admin.verify(req.auth!, id, section) };
  }

  @RequirePermission('resident.write')
  @Post('onboarding-profile/:section/reopen')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async reopen(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('section') section: string,
  ) {
    return { data: await this.admin.reopen(req.auth!, id, section) };
  }

  @RequirePermission('resident.write')
  @Post('onboarding-corrections/:correctionId/resolve')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async resolve(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('correctionId', ParseUUIDPipe) correctionId: string,
  ) {
    return { data: await this.admin.resolveCorrection(req.auth!, id, correctionId) };
  }

  @RequirePermission('resident.write')
  @Post('guardian-consent')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async recordConsent(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { reference?: unknown },
  ) {
    return { data: await this.admin.recordGuardianConsent(req.auth!, id, body?.reference) };
  }

  @RequirePermission('resident.write')
  @Post('guardian-consent/revoke')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async revokeConsent(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.admin.revokeGuardianConsent(req.auth!, id) };
  }

  @RequirePermission('resident.write')
  @Post('photo/remove')
  @HttpCode(200)
  @UseGuards(OriginGuard, CsrfGuard)
  async removePhoto(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.admin.removePhoto(req.auth!, id) };
  }

  /** The photograph, only to signed-in staff of the resident's own hostel. Never cacheable by shared caches. */
  @RequirePermission('resident.read')
  @Get('photo')
  async photo(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('size') size: string | undefined,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    const body = await this.admin.photo(
      req.auth!.organizationId,
      id,
      size === 'full' ? 'full' : 'thumb',
    );
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=60');
    return new StreamableFile(body);
  }
}
