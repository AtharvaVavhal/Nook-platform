import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SessionGuard, OriginGuard, CsrfGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { NoticePeriodService } from './notice-period.service.js';

@ApiTags('Notice period')
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller()
export class NoticePeriodController {
  constructor(@Inject(NoticePeriodService) private readonly notices: NoticePeriodService) {}

  @Post('bookings/:bookingId/vacating-notice')
  @RequirePermission('resident.write')
  @UseGuards(OriginGuard, CsrfGuard)
  async residentSubmit(
    @Req() req: AuthenticatedRequest,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: unknown,
  ) {
    return this.notices.staffSubmit(req.auth!, bookingId, body);
  }

  @Get('vacating-notices')
  @RequirePermission('resident.read')
  async ownerList(@Req() req: AuthenticatedRequest, @Query() query: Record<string, unknown>) {
    return this.notices.ownerList(req.auth!, query);
  }

  @Get('vacating-notices/:noticeId')
  @RequirePermission('resident.read')
  async ownerRead(
    @Req() req: AuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
  ) {
    return this.notices.ownerRead(req.auth!, noticeId);
  }

  @Post('bookings/:bookingId/vacating-notice/offline')
  @RequirePermission('resident.write')
  @UseGuards(OriginGuard, CsrfGuard)
  async ownerRecordOffline(
    @Req() req: AuthenticatedRequest,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() body: unknown,
  ) {
    return this.notices.ownerRecordOffline(req.auth!, bookingId, body);
  }

  @Put('vacating-notices/:noticeId/modification/approve')
  @RequirePermission('resident.write')
  @UseGuards(OriginGuard, CsrfGuard)
  async ownerApproveModification(
    @Req() req: AuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @Body() body: unknown,
  ) {
    return this.notices.ownerApproveModification(req.auth!, noticeId, body);
  }

  @Put('vacating-notices/:noticeId/withdrawal/approve')
  @RequirePermission('resident.write')
  @UseGuards(OriginGuard, CsrfGuard)
  async ownerApproveWithdrawal(
    @Req() req: AuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @Body() body: unknown,
  ) {
    return this.notices.ownerApproveWithdrawal(req.auth!, noticeId, body);
  }

  @Put('vacating-notices/:noticeId/waive')
  @RequirePermission('finance.adjust')
  @UseGuards(OriginGuard, CsrfGuard)
  async ownerWaive(
    @Req() req: AuthenticatedRequest,
    @Param('noticeId', ParseUUIDPipe) noticeId: string,
    @Body() body: unknown,
  ) {
    return this.notices.ownerWaive(req.auth!, noticeId, body);
  }

  @Get('bookings/:bookingId/checkout-settlement')
  @RequirePermission('finance.read')
  async checkoutSettlement(
    @Req() req: AuthenticatedRequest,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
  ) {
    return this.notices.checkoutSettlement(req.auth!, bookingId);
  }
}
