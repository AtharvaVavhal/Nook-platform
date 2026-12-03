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
  Req,
  UseGuards,
} from '@nestjs/common';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { requireObject } from '../common/input.js';
import { LayoutService } from './layout.service.js';

@Controller('properties/:propertyId/floors/:floorId/layout')
@UseGuards(SessionGuard)
export class LayoutController {
  constructor(@Inject(LayoutService) private readonly layouts: LayoutService) {}

  @RequirePermission('inventory.read')
  @Get()
  async read(
    @Req() req: AuthenticatedRequest,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('floorId', ParseUUIDPipe) floorId: string,
  ) {
    return { data: await this.layouts.read(req.auth!, propertyId, floorId) };
  }

  @RequirePermission('inventory.write')
  @Put()
  @UseGuards(OriginGuard, CsrfGuard)
  async save(
    @Req() req: AuthenticatedRequest,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('floorId', ParseUUIDPipe) floorId: string,
    @Body() body: unknown,
  ) {
    const input = requireObject(body);
    return {
      data: await this.layouts.save(req.auth!, propertyId, floorId, input.layout, input.version),
    };
  }

  @RequirePermission('inventory.write')
  @Post('publish')
  @UseGuards(OriginGuard, CsrfGuard)
  @HttpCode(HttpStatus.OK)
  async publish(
    @Req() req: AuthenticatedRequest,
    @Param('propertyId', ParseUUIDPipe) propertyId: string,
    @Param('floorId', ParseUUIDPipe) floorId: string,
    @Body() body: unknown,
  ) {
    const input = requireObject(body);
    return { data: await this.layouts.publish(req.auth!, propertyId, floorId, input.version) };
  }
}
