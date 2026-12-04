import { Controller, Get, Inject, Req, Res, UseGuards } from '@nestjs/common';
import { RequireResidentPermission } from '../auth/permissions.js';
import type { HttpResponse } from '../auth/auth.types.js';
import { ResidentPortalEnabledGuard } from '../resident-auth/resident-auth.guards.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { DepositService } from './deposit.service.js';

@Controller('me/deposits')
@UseGuards(ResidentPortalEnabledGuard)
export class ResidentDepositController {
  constructor(@Inject(DepositService) private readonly deposits: DepositService) {}
  @Get()
  @RequireResidentPermission('resident.self.read')
  async read(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.deposits.residentRead(req.residentAuth!) };
  }
}
