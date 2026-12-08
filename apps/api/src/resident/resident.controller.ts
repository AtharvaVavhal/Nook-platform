import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
  Header,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { ResidentService } from './resident.service.js';
import { CreateResidentDto, UpdateResidentDto } from './resident.dto.js';
import { RequirePermission } from '../auth/permissions.js';

@ApiTags('Residents')
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller('residents')
export class ResidentController {
  constructor(@Inject(ResidentService) private readonly residentService: ResidentService) {}

  @RequirePermission('resident.write')
  @Post()
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Create a new resident' })
  async create(@Req() req: AuthenticatedRequest, @Body() dto: CreateResidentDto) {
    const organizationId = req.auth!.organizationId;
    return this.residentService.create(organizationId, dto);
  }

  @RequirePermission('resident.read')
  @Get()
  @ApiOperation({ summary: 'List residents with pagination and filters' })
  async findAll(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    const organizationId = req.auth!.organizationId;
    return this.residentService.findAll(organizationId, query);
  }

  // Declared before ':id', which only accepts a UUID.
  @RequirePermission('resident.read')
  @Get('onboarding-summary')
  @ApiOperation({
    summary: 'Onboarding counts for eligible residents (optionally one property or floor)',
  })
  async onboardingSummary(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.residentService.onboardingSummary(req.auth!.organizationId, query);
  }

  @RequirePermission('finance.read')
  @Get('financial-setup')
  @ApiOperation({ summary: 'Financial setup tracker for current stays (owner only)' })
  async financialSetupTracker(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return this.residentService.financialSetupTracker(req.auth!, query);
  }

  @RequirePermission('finance.read')
  @Get('financial-setup-sheet')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Blank setup spreadsheet for pending residents (owner only)' })
  async financialSetupSheet(@Req() req: AuthenticatedRequest) {
    return this.residentService.financialSetupSheet(req.auth!);
  }

  @RequirePermission('resident.read')
  @Get(':id')
  @ApiOperation({ summary: 'Get a resident by id' })
  async findOne(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const organizationId = req.auth!.organizationId;
    return this.residentService.findOneForDisplay(organizationId, id);
  }

  @RequirePermission('resident.write')
  @Put(':id')
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Update a resident' })
  async update(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResidentDto,
  ) {
    const organizationId = req.auth!.organizationId;
    return this.residentService.update(organizationId, id, dto);
  }

  @RequirePermission('resident.delete')
  @Delete(':id')
  @UseGuards(OriginGuard, CsrfGuard)
  @ApiOperation({ summary: 'Archive a resident' })
  async delete(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    const organizationId = req.auth!.organizationId;
    return this.residentService.archive(organizationId, id);
  }
}
