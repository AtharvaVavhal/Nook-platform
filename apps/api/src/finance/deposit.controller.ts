import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SessionGuard, OriginGuard, CsrfGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { DepositService } from './deposit.service.js';

@ApiTags('Security deposits')
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller()
export class DepositController {
  constructor(@Inject(DepositService) private readonly deposits: DepositService) {}

  @Get('deposits')
  @RequirePermission('finance.read')
  report(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.deposits.report(req.auth!, query);
  }

  @Get('residents/:residentId/deposits')
  @RequirePermission('finance.read')
  forResident(@Req() req: AuthenticatedRequest, @Param('residentId', ParseUUIDPipe) id: string) {
    return this.deposits.forResident(req.auth!, id);
  }

  @Get('bookings/:bookingId/deposit')
  @RequirePermission('finance.read')
  read(@Req() req: AuthenticatedRequest, @Param('bookingId', ParseUUIDPipe) id: string) {
    return this.deposits.read(req.auth!, id);
  }

  @Put('bookings/:bookingId/deposit')
  @RequirePermission('finance.payment.record')
  @UseGuards(OriginGuard, CsrfGuard)
  configure(
    @Req() req: AuthenticatedRequest,
    @Param('bookingId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.deposits.configure(req.auth!, id, body);
  }

  @Post('deposits/:depositId/collections')
  @RequirePermission('finance.payment.record')
  @UseGuards(OriginGuard, CsrfGuard)
  collect(
    @Req() req: AuthenticatedRequest,
    @Param('depositId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.deposits.record(req.auth!, id, 'COLLECTION', body, key);
  }

  @Post('deposits/:depositId/deductions')
  @RequirePermission('finance.adjust')
  @UseGuards(OriginGuard, CsrfGuard)
  deduct(
    @Req() req: AuthenticatedRequest,
    @Param('depositId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.deposits.record(req.auth!, id, 'DEDUCTION', body, key);
  }

  @Post('deposits/:depositId/refunds')
  @RequirePermission('finance.adjust')
  @UseGuards(OriginGuard, CsrfGuard)
  refund(
    @Req() req: AuthenticatedRequest,
    @Param('depositId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.deposits.record(req.auth!, id, 'REFUND', body, key);
  }

  @Post('deposits/:depositId/reversals')
  @RequirePermission('finance.adjust')
  @UseGuards(OriginGuard, CsrfGuard)
  reverse(
    @Req() req: AuthenticatedRequest,
    @Param('depositId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.deposits.reverse(req.auth!, id, body, key);
  }

  @Post('deposits/:depositId/opening-balance')
  @RequirePermission('finance.adjust')
  @UseGuards(OriginGuard, CsrfGuard)
  openingBalance(
    @Req() req: AuthenticatedRequest,
    @Param('depositId', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: string | undefined,
  ) {
    return this.deposits.openingBalance(req.auth!, id, body, key);
  }
}
