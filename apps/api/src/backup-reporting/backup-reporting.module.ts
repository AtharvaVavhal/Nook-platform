import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { BackupReportsController } from './backup-reports.controller.js';
import { BackupReportsService } from './backup-reports.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [BackupReportsController],
  providers: [BackupReportsService],
})
export class BackupReportingModule {}
