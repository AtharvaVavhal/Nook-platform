import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  UseGuards,
  Res,
} from '@nestjs/common';
import type { HttpResponse } from '../auth/auth.types.js';
import {
  ResidentPortalEnabledGuard,
  ResidentOriginGuard,
  ResidentCsrfGuard,
} from '../resident-auth/resident-auth.guards.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { RequireResidentPermission } from '../auth/permissions.js';
import { NoticePeriodService } from './notice-period.service.js';

@Controller('me/vacating-notices')
@UseGuards(ResidentPortalEnabledGuard)
export class ResidentNoticeController {
  constructor(@Inject(NoticePeriodService) private readonly notices: NoticePeriodService) {}
  @Get()
  @RequireResidentPermission('resident.self.read')
  async list(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.notices.residentRead(req.residentAuth!) };
  }
  @Post(':bookingId')
  @RequireResidentPermission('resident.notice.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async submit(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('bookingId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.notices.residentSubmit(req.residentAuth!, id, body) };
  }
  @Put(':noticeId/modification')
  @RequireResidentPermission('resident.notice.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async modify(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.notices.residentRequestModification(req.residentAuth!, id, body) };
  }
  @Put(':noticeId/withdrawal')
  @RequireResidentPermission('resident.notice.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async withdraw(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.notices.residentRequestWithdrawal(req.residentAuth!, id, body) };
  }
}
