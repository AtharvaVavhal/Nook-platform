import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Post,
  Put,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { HttpResponse } from '../auth/auth.types.js';
import { RequireResidentPermission } from '../auth/permissions.js';
import {
  ResidentCsrfGuard,
  ResidentOriginGuard,
  ResidentPortalEnabledGuard,
} from '../resident-auth/resident-auth.guards.js';
import type { ResidentAuthenticatedRequest } from '../resident-auth/resident-auth.types.js';
import { MAX_INCOMING_BYTES } from './photo.processor.js';
import { ResidentProfileService } from './profile.service.js';
import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';

/** Reads a raw request body, refusing anything over the limit before it is fully buffered. */
export async function readLimitedBody(
  req: ResidentAuthenticatedRequest,
  limit: number,
): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > limit) throw new PayloadTooLargeException({ code: 'PHOTO_TOO_LARGE' });
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req as unknown as AsyncIterable<Buffer>) {
    total += chunk.length;
    if (total > limit) throw new PayloadTooLargeException({ code: 'PHOTO_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (total === 0) throw new BadRequestException({ code: 'PHOTO_EMPTY' });
  return Buffer.concat(chunks);
}

@Controller('me/onboarding')
@UseGuards(ResidentPortalEnabledGuard)
export class ResidentProfileController {
  constructor(@Inject(ResidentProfileService) private readonly profile: ResidentProfileService) {}

  @Put('details')
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async details(@Req() req: ResidentAuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.profile.saveDetails(req.residentAuth!, body) };
  }

  @Put('contacts')
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async contacts(@Req() req: ResidentAuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.profile.saveContacts(req.residentAuth!, body) };
  }

  @Post('guardian-acknowledgement')
  @HttpCode(200)
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async acknowledge(@Req() req: ResidentAuthenticatedRequest) {
    return { data: await this.profile.acknowledgeAsGuardian(req.residentAuth!) };
  }

  @Post('corrections')
  @HttpCode(201)
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async correction(@Req() req: ResidentAuthenticatedRequest, @Body() body: unknown) {
    return { data: await this.profile.requestCorrection(req.residentAuth!, body) };
  }

  /** Raw image bytes (the app sends the cropped picture). Type and size are decided from the bytes, not the headers. */
  @Put('photo')
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async uploadPhoto(@Req() req: ResidentAuthenticatedRequest) {
    const bytes = await readLimitedBody(req, MAX_INCOMING_BYTES);
    return { data: await this.profile.uploadPhoto(req.residentAuth!, bytes) };
  }

  /** Where the resident's photograph stands (own record only; no storage call). Used by My Profile and the dashboard. */
  @Get('photo-status')
  @RequireResidentPermission('resident.self.read')
  async photoStatus(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return { data: await this.profile.photoStatus(req.residentAuth!) };
  }

  @Delete('photo')
  @RequireResidentPermission('resident.onboarding.write')
  @UseGuards(ResidentOriginGuard, ResidentCsrfGuard)
  async removePhoto(@Req() req: ResidentAuthenticatedRequest) {
    return { data: await this.profile.removePhoto(req.residentAuth!) };
  }

  @Get('photo')
  @RequireResidentPermission('resident.self.read')
  async photo(
    @Req() req: ResidentAuthenticatedRequest,
    @Res({ passthrough: true }) res: HttpResponse,
  ) {
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(await this.profile.ownPhoto(req.residentAuth!));
  }
}
