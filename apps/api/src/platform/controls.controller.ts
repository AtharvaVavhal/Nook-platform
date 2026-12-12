import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { Platform, PlatformManagement } from '../auth/permissions.js';
import { ControlsService } from './controls.service.js';
import type { Body as Input } from './hostel.input.js';
import type { PlatformRequest } from './platform-access.js';

/**
 * Module access, feature flags and capacity limits (V2.5c). They are customer management, so every route is gone while
 * PLATFORM_MANAGEMENT_ENABLED is off. Reads need a full session; every change needs a second factor confirmed in the last
 * few minutes, a valid CSRF token and origin (all enforced by the platform guard), and a written reason.
 */
@PlatformManagement()
@Controller('platform')
export class ControlsController {
  constructor(@Inject(ControlsService) private readonly controls: ControlsService) {}

  @Platform('active')
  @Get('hostels/:id/controls')
  async hostel(@Param('id') id: string) {
    return { data: await this.controls.hostelControls(id) };
  }

  @Platform('sensitive')
  @Post('hostels/:id/modules')
  @HttpCode(204)
  async module(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.controls.setModule(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/limits')
  @HttpCode(204)
  async limits(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.controls.setLimits(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/features/:key')
  @HttpCode(204)
  async override(
    @Param('id') id: string,
    @Param('key') key: string,
    @Body() body: Input,
    @Req() request: PlatformRequest,
  ) {
    await this.controls.setOverride(request.platform!, id, key, body);
  }

  @Platform('active')
  @Get('controls/features')
  async features() {
    return { data: await this.controls.features() };
  }

  @Platform('sensitive')
  @Post('controls/features/:key')
  @HttpCode(204)
  async feature(@Param('key') key: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.controls.setFeature(request.platform!, key, body);
  }

  @Platform('active')
  @Get('controls/limits')
  async table() {
    return { data: await this.controls.limitsTable() };
  }
}
