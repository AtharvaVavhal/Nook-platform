import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Inject, ParseUUIDPipe } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { BookingService } from './booking.service.js';
import { PriceRevisionService } from './price-revision.service.js';
import { parseAvailabilityQuery } from './booking.input.js';
import { RequirePermission } from '../auth/permissions.js';

@ApiTags('Bookings')
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller('bookings')
export class BookingController {
  constructor(
    @Inject(BookingService) private readonly bookingService: BookingService,
    @Inject(PriceRevisionService) private readonly revisions: PriceRevisionService,
  ) {}

  @RequirePermission('booking.write')
  @Post()
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Create a new booking' })
  async create(@Req() req: AuthenticatedRequest, @Body() dto: unknown) {
    const organizationId = req.auth!.organizationId;
    return this.bookingService.create(organizationId, dto, req.auth!.userId);
  }

  @RequirePermission('booking.read')
  @Get()
  @ApiOperation({ summary: 'List bookings with pagination and filters' })
  async findAll(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const organizationId = req.auth!.organizationId;
    return this.bookingService.findAll(organizationId, query);
  }

  @RequirePermission('booking.read')
  @Get(':id')
  @ApiOperation({ summary: 'Get a booking by id' })
  async findOne(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const organizationId = req.auth!.organizationId;
    return this.bookingService.findOne(organizationId, id);
  }

  @RequirePermission('booking.write')
  @Put(':id')
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Update a booking' })
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: unknown,
  ) {
    const organizationId = req.auth!.organizationId;
    const reason = (dto as { depositPendingReason?: unknown } | null)?.depositPendingReason;
    return this.bookingService.update(organizationId, id, dto, req.auth!.userId, reason);
  }

  @RequirePermission('booking.read')
  @Get(':id/price')
  async rent(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.revisions.overview(req.auth!.organizationId, id);
  }

  @RequirePermission('booking.write')
  @Post(':id/price-revisions')
  @UseGuards(OriginGuard, CsrfGuard)
  async reviseRent(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.revisions.create(req.auth!, id, body);
  }

  @RequirePermission('booking.write')
  @Put(':id/financial-setup')
  @UseGuards(OriginGuard, CsrfGuard)
  async configureFinancialSetup(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.bookingService.configureFinancialSetup(req.auth!, id, body);
  }

  @RequirePermission('booking.extend')
  @Post(':id/extend')
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Extend a booking end date (reason required, audited)' })
  async extend(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    const { organizationId, userId, role } = req.auth!;
    return this.bookingService.extend({ organizationId, userId, role }, id, body);
  }

  @RequirePermission('booking.cancel')
  @Delete(':id')
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Cancel a booking' })
  async cancel(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: { depositPendingReason?: unknown } | undefined,
  ) {
    const { organizationId, userId } = req.auth!;
    return this.bookingService.cancel(organizationId, id, userId, body?.depositPendingReason);
  }

  @RequirePermission('booking.read')
  @Get('beds/available')
  @ApiOperation({ summary: 'Get available beds for a date range' })
  async getAvailableBeds(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const organizationId = req.auth!.organizationId;
    const { startDate, endDate, propertyId } = parseAvailabilityQuery(query);
    return this.bookingService.getAvailableBeds(organizationId, startDate, endDate, propertyId);
  }
}
