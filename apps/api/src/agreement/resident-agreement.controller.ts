import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { HttpResponse } from '../auth/auth.types.js';
import { RequireResidentPermission } from '../auth/permissions.js';
import {
  ResidentCsrfGuard,
  ResidentOriginGuard,
  ResidentPortalEnabledGuard,
} from '../resident-auth/resident-auth.guards.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { PDF_TYPE, AgreementService } from './agreement.service.js';

const uuid = new ParseUUIDPipe();

/** The resident's own agreements. The resident and hostel come from the session; no route accepts either as input. */
@ApiTags('Resident agreements')
@UseGuards(ResidentPortalEnabledGuard)
@Controller('me/agreements')
export class ResidentAgreementController {
  constructor(@Inject(AgreementService) private readonly agreements: AgreementService) {}

  @RequireResidentPermission('resident.self.read')
  @Get()
  async list(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.agreements.residentList(req.residentAuth!) };
  }

  @RequireResidentPermission('resident.self.read')
  @Get(':id')
  async get(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.agreements.residentGet(req.residentAuth!, id) };
  }

  @RequireResidentPermission('resident.self.read')
  @Get(':id/document')
  async document(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    const { bytes, filename } = await this.agreements.residentDocument(req.residentAuth!, id);
    res.setHeader('Content-Type', PDF_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(bytes);
  }

  @RequireResidentPermission('resident.agreement.accept')
  @Post(':id/accept')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async accept(
    @Req() req: ResidentAuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.agreements.accept(req.residentAuth!, id, body) };
  }
}
