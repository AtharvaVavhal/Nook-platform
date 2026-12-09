import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CsrfGuard, OriginGuard, SessionGuard } from '../auth/auth.guards.js';
import type { AuthenticatedRequest, HttpResponse } from '../auth/auth.types.js';
import { RequirePermission } from '../auth/permissions.js';
import { AgreementTemplateService } from './agreement-template.service.js';
import { PDF_TYPE, AgreementService } from './agreement.service.js';

const uuid = new ParseUUIDPipe();

/** Staff side of resident agreements. Every route is scoped to the signed-in hostel. */
@ApiTags('Agreements')
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller('agreements')
export class AgreementController {
  constructor(
    @Inject(AgreementService) private readonly agreements: AgreementService,
    @Inject(AgreementTemplateService) private readonly templates: AgreementTemplateService,
  ) {}

  @RequirePermission('agreement.read')
  @Get('templates')
  async listTemplates(@Req() req: AuthenticatedRequest) {
    return this.templates.list(req.auth!.organizationId);
  }

  @RequirePermission('agreement.write')
  @Post('templates/draft')
  @UseGuards(OriginGuard, CsrfGuard)
  async createDraft(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.templates.createDraft(req.auth!, body);
  }

  @RequirePermission('agreement.write')
  @Put('templates/:id')
  @UseGuards(OriginGuard, CsrfGuard)
  async updateDraft(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Body() body: unknown,
  ) {
    return this.templates.updateDraft(req.auth!, id, body);
  }

  @RequirePermission('agreement.write')
  @Post('templates/:id/approve')
  @UseGuards(OriginGuard, CsrfGuard)
  async approve(@Req() req: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.templates.approve(req.auth!, id);
  }

  @RequirePermission('agreement.read')
  @Get('tracker')
  async tracker(@Req() req: AuthenticatedRequest) {
    return this.agreements.tracker(req.auth!.organizationId);
  }

  @RequirePermission('agreement.read')
  @Get('preview')
  async preview(
    @Req() req: AuthenticatedRequest,
    @Query('bookingId', uuid) bookingId: string,
    @Query('templateId') templateId?: string,
  ) {
    return this.agreements.preview(
      req.auth!.organizationId,
      bookingId,
      templateId ? ((await uuid.transform(templateId, { type: 'query' })) as string) : null,
    );
  }

  @RequirePermission('agreement.read')
  @Get('booking/:bookingId')
  async forBooking(@Req() req: AuthenticatedRequest, @Param('bookingId', uuid) bookingId: string) {
    return this.agreements.forBooking(req.auth!.organizationId, bookingId);
  }

  @RequirePermission('agreement.write')
  @Post('issue')
  @UseGuards(OriginGuard, CsrfGuard)
  async issue(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    return this.agreements.issue(req.auth!, body);
  }

  @RequirePermission('agreement.read')
  @Get(':id')
  async get(@Req() req: AuthenticatedRequest, @Param('id', uuid) id: string) {
    return this.agreements.get(req.auth!.organizationId, id);
  }

  /** The issued PDF, only to signed-in staff of the hostel that owns it. Never cacheable. */
  @RequirePermission('agreement.read')
  @Get(':id/document')
  async document(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    const { bytes, filename } = await this.agreements.staffDocument(req.auth!.organizationId, id);
    res.setHeader('Content-Type', PDF_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(bytes);
  }

  @RequirePermission('agreement.write')
  @Post(':id/withdraw')
  @UseGuards(OriginGuard, CsrfGuard)
  async withdraw(
    @Req() req: AuthenticatedRequest,
    @Param('id', uuid) id: string,
    @Body() body: unknown,
  ) {
    return this.agreements.withdraw(req.auth!, id, body);
  }
}
