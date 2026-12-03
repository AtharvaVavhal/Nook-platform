import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { ReviewService } from './review.service.js';

/** Registrations for the signed-in hostel. Owner and property manager (warden). */
@ApiTags('Registrations')
@UseGuards(SessionGuard)
@Controller('registrations')
export class ReviewController {
  constructor(@Inject(ReviewService) private readonly review: ReviewService) {}

  @RequirePermission('registration.read')
  @Get()
  async list(@Req() req: AuthenticatedRequest, @Query() query: unknown) {
    return { data: await this.review.list(req.auth!.organizationId, query) };
  }

  @RequirePermission('registration.read')
  @Get('settings')
  async settings(@Req() req: AuthenticatedRequest) {
    return { data: await this.review.settings(req.auth!.organizationId) };
  }

  @RequirePermission('registration.review')
  @Put('settings')
  @UseGuards(OriginGuard, CsrfGuard)
  async updateSettings(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.review.updateSettings(req.auth!, body) };
  }

  @RequirePermission('registration.read')
  @Get(':id')
  async findOne(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return { data: await this.review.findOne(req.auth!.organizationId, id) };
  }

  @RequirePermission('registration.review')
  @Post(':id/request-correction')
  @UseGuards(OriginGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async requestCorrection(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.review.decide(req.auth!, id, 'CORRECTION_REQUIRED', body) };
  }

  @RequirePermission('registration.review')
  @Post(':id/reject')
  @UseGuards(OriginGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async reject(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.review.decide(req.auth!, id, 'REJECTED', body) };
  }

  @RequirePermission('registration.review')
  @Post(':id/approve')
  @UseGuards(OriginGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async approve(
    @Req() req: AuthenticatedRequest,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return { data: await this.review.approve(req.auth!, id, body) };
  }
}
