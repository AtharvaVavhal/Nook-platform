import { Controller, Get, Inject, Param, Query, Res } from '@nestjs/common';
import type { HttpResponse } from '../auth/auth.types.js';
import { Platform } from '../auth/permissions.js';
import { BackupsService } from './backups.service.js';
import { InsightsService } from './insights.service.js';
import { SystemHealthService } from './system-health.service.js';

const fresh = (response: HttpResponse) => response.setHeader('Cache-Control', 'no-store');

/**
 * V2.5a: read-only organization, property and platform figures. A full MFA session is enough; nothing here changes anything,
 * and nothing here is a management route, so these keep working while PLATFORM_MANAGEMENT_ENABLED is off.
 */
@Controller('platform')
export class InsightsController {
  constructor(
    @Inject(InsightsService) private readonly insights: InsightsService,
    @Inject(SystemHealthService) private readonly systemHealth: SystemHealthService,
    @Inject(BackupsService) private readonly backups: BackupsService,
  ) {}

  @Platform('active')
  @Get('overview')
  async overview(@Res({ passthrough: true }) response: HttpResponse) {
    fresh(response);
    return { data: await this.insights.overview() };
  }

  @Platform('active')
  @Get('organizations')
  async organizations(
    @Query('query') query: unknown,
    @Query('status') status: unknown,
    @Query('page') page: unknown,
    @Query('pageSize') pageSize: unknown,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    fresh(response);
    return { data: await this.insights.organizations(query, status, page, pageSize) };
  }

  @Platform('active')
  @Get('organizations/:id')
  async organization(@Param('id') id: string, @Res({ passthrough: true }) response: HttpResponse) {
    fresh(response);
    return { data: await this.insights.organization(id) };
  }

  @Platform('active')
  @Get('properties')
  async properties(
    @Query('query') query: unknown,
    @Query('organizationId') organizationId: unknown,
    @Query('page') page: unknown,
    @Query('pageSize') pageSize: unknown,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    fresh(response);
    return { data: await this.insights.properties(query, organizationId, page, pageSize) };
  }

  @Platform('active')
  @Get('health')
  async health(
    @Query('refresh') refresh: unknown,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    fresh(response);
    return { data: await this.systemHealth.check(refresh === '1') };
  }

  @Platform('active')
  @Get('backups')
  async backupStatus(
    @Query() query: Record<string, unknown>,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    fresh(response);
    return { data: await this.backups.report(query) };
  }
}
