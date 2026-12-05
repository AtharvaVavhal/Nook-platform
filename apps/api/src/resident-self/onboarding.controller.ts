import { Body, Controller, Get, Inject, Put, Req, Res, UseGuards } from '@nestjs/common';
import type { HttpResponse } from '../auth/auth.types.js';
import { RequireResidentPermission } from '../auth/permissions.js';
import {
  ResidentCsrfGuard,
  ResidentOriginGuard,
  ResidentPortalEnabledGuard,
} from '../resident-auth/resident-auth.guards.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { ResidentOnboardingService } from './onboarding.service.js';

@Controller('me/onboarding')
@UseGuards(ResidentPortalEnabledGuard)
export class ResidentOnboardingController {
  constructor(
    @Inject(ResidentOnboardingService) private readonly onboarding: ResidentOnboardingService,
  ) {}

  @Get()
  @RequireResidentPermission('resident.self.read')
  async read(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.onboarding.read(req.residentAuth!) };
  }

  @Put()
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async update(
    @Req() req: ResidentAuthenticatedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.onboarding.update(req.residentAuth!, body) };
  }
}
