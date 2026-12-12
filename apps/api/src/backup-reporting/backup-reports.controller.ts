import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Post,
  Req,
} from '@nestjs/common';
import { clientAddress } from '../auth/client-address.js';
import type { HttpRequest } from '../auth/auth.types.js';
import { Public } from '../auth/permissions.js';
import { log } from '../observability/json-logger.js';
import { ReportRejected } from './backup-report.input.js';
import { BackupReportsService } from './backup-reports.service.js';

/**
 * The one route the backup jobs call. It is not a platform route and not a staff route: it has its own bearer token per job,
 * it only writes, and it answers with nothing but whether the report was accepted. There is no read route for backup history.
 */
@Controller('internal')
export class BackupReportsController {
  constructor(@Inject(BackupReportsService) private readonly reports: BackupReportsService) {}

  @Public()
  @Post('backup-reports')
  @HttpCode(200)
  async report(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
    @Req() request: HttpRequest,
  ) {
    const address = clientAddress((request as { ip?: string }).ip);
    if (!this.reports.allowAttempt(address)) throw new HttpException({ code: 'RATE_LIMITED' }, 429);
    const type = this.reports.authenticate(authorization);
    if (!type) throw new HttpException({ code: 'INVALID_REPORT_CREDENTIAL' }, 401);
    if (!this.reports.allowReport(type)) throw new HttpException({ code: 'RATE_LIMITED' }, 429);
    try {
      const result = await this.reports.submit(type, body);
      log.info('backup report accepted', {
        context: 'backup-report',
        type,
        duplicate: result.duplicate,
      });
      return { data: { accepted: true, duplicate: result.duplicate } };
    } catch (error) {
      if (error instanceof ReportRejected) {
        log.warn('backup report rejected', { context: 'backup-report', type, code: error.code });
        throw new HttpException({ code: error.code }, error.status);
      }
      throw error;
    }
  }
}
