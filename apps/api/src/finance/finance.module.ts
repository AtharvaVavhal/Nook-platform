import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { DepositController } from './deposit.controller.js';
import { DepositService } from './deposit.service.js';
import { ResidentDepositController } from './resident-deposit.controller.js';
import { NoticePeriodController } from './notice-period.controller.js';
import { ResidentNoticeController } from './resident-notice.controller.js';
import { NoticePeriodService } from './notice-period.service.js';
import { ResidentPortalEnabledGuard } from '../resident-auth/resident-auth.guards.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [
    FinanceController,
    DepositController,
    ResidentDepositController,
    NoticePeriodController,
    ResidentNoticeController,
  ],
  providers: [FinanceService, DepositService, NoticePeriodService, ResidentPortalEnabledGuard],
  exports: [FinanceService, DepositService, NoticePeriodService],
})
export class FinanceModule {}
