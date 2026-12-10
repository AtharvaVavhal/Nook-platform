import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { HttpResponse } from '../auth/auth.types.js';
import { Platform, PlatformManagement } from '../auth/permissions.js';
import type { Body as Input } from './hostel.input.js';
import { HostelsService } from './hostels.service.js';
import type { PlatformRequest } from './platform-access.js';

const noStore = (response: HttpResponse) => response.setHeader('Cache-Control', 'no-store');

/**
 * Customer management (V2.5b). Switched off by default: every route here answers 404 until PLATFORM_MANAGEMENT_ENABLED=true.
 * Reads need a full session; every change needs a second factor confirmed in the last few minutes.
 */
@PlatformManagement()
@Controller('platform')
export class HostelsController {
  constructor(@Inject(HostelsService) private readonly hostels: HostelsService) {}

  @Platform('active')
  @Get('hostels')
  async list(@Query('query') query: unknown, @Query('state') state: unknown) {
    return { data: await this.hostels.list(query, state) };
  }

  @Platform('active')
  @Get('hostels/:id')
  async detail(@Param('id') id: string) {
    return { data: await this.hostels.detail(id) };
  }

  @Platform('sensitive')
  @Post('hostels')
  async create(
    @Body() body: Input,
    @Req() request: PlatformRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    noStore(response);
    return { data: await this.hostels.create(request.platform!, body) };
  }

  @Platform('sensitive')
  @Post('hostels/:id/profile')
  @HttpCode(204)
  async update(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.hostels.update(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/activate')
  @HttpCode(204)
  async activate(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.hostels.activate(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/suspend')
  @HttpCode(204)
  async suspend(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.hostels.suspend(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/reactivate')
  @HttpCode(204)
  async reactivate(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    await this.hostels.reactivate(request.platform!, id, body);
  }

  @Platform('sensitive')
  @Post('hostels/:id/owners')
  async owner(
    @Param('id') id: string,
    @Body() body: Input,
    @Req() request: PlatformRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    noStore(response);
    return { data: await this.hostels.provisionAccount(request.platform!, id, 'OWNER', body) };
  }

  /** An organization-wide manager: works across this one hostel's properties, but the staff app's owner-only actions stay owner-only. */
  @Platform('sensitive')
  @Post('hostels/:id/managers')
  async manager(
    @Param('id') id: string,
    @Body() body: Input,
    @Req() request: PlatformRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    noStore(response);
    const role = 'PROPERTY_MANAGER';
    return { data: await this.hostels.provisionAccount(request.platform!, id, role, body) };
  }

  @Platform('sensitive')
  @Post('hostels/:id/properties')
  async property(@Param('id') id: string, @Body() body: Input, @Req() request: PlatformRequest) {
    return { data: await this.hostels.createProperty(request.platform!, id, body) };
  }

  @Platform('active')
  @Get('hostels/:id/history')
  async history(@Param('id') id: string, @Query('before') before: unknown) {
    return { data: await this.hostels.history(id, before) };
  }

  @Platform('active')
  @Get('accounts')
  async accounts(@Query('query') query: unknown, @Query('hostelId') hostelId: unknown) {
    return { data: await this.hostels.accounts(query, hostelId) };
  }

  @Platform('sensitive')
  @Post('accounts/:id/reset-access')
  @HttpCode(200)
  async reset(
    @Param('id') id: string,
    @Req() request: PlatformRequest,
    @Res({ passthrough: true }) response: HttpResponse,
  ) {
    noStore(response);
    return { data: await this.hostels.resetAccess(request.platform!, id) };
  }

  @Platform('sensitive')
  @Post('accounts/:id/disable')
  @HttpCode(204)
  async disable(@Param('id') id: string, @Req() request: PlatformRequest) {
    await this.hostels.setAccountStatus(request.platform!, id, 'DISABLED');
  }

  @Platform('sensitive')
  @Post('accounts/:id/enable')
  @HttpCode(204)
  async enable(@Param('id') id: string, @Req() request: PlatformRequest) {
    await this.hostels.setAccountStatus(request.platform!, id, 'ACTIVE');
  }

  @Platform('sensitive')
  @Post('accounts/:id/revoke-sessions')
  @HttpCode(200)
  async revoke(@Param('id') id: string, @Req() request: PlatformRequest) {
    return { data: await this.hostels.revokeSessions(request.platform!, id) };
  }
}
