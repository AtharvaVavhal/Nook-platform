import { Body, Controller, Get, Header, Inject, Param, Put, Req, UseGuards } from '@nestjs/common';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { parseUuid } from '../inventory/inventory.validation.js';
import { PropertyProfileService } from './property-profile.service.js';

@Controller('properties/:propertyId/profile')
@UseGuards(SessionGuard)
export class PropertyProfileController {
  constructor(@Inject(PropertyProfileService) private readonly profiles: PropertyProfileService) {}

  /** Owner only, like the write below. */
  @RequirePermission('inventory.read')
  @Get()
  @Header('Cache-Control', 'no-store')
  async read(@Req() req: AuthenticatedRequest, @Param('propertyId') propertyId: string) {
    return { data: await this.profiles.read(req.auth!, parseUuid(propertyId, 'propertyId')) };
  }

  /** Owner only: the permission admits managers to inventory, and the service refuses them. */
  @RequirePermission('inventory.write')
  @Put()
  @UseGuards(OriginGuard, CsrfGuard)
  @Header('Cache-Control', 'no-store')
  async save(
    @Req() req: AuthenticatedRequest,
    @Param('propertyId') propertyId: string,
    @Body() body: unknown,
  ) {
    return {
      data: await this.profiles.save(req.auth!, parseUuid(propertyId, 'propertyId'), body),
    };
  }
}
