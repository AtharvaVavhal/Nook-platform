import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FinanceController } from './finance.controller.js';
import { FinanceService } from './finance.service.js';
import { DepositController } from './deposit.controller.js';
import { DepositService } from './deposit.service.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [FinanceController, DepositController],
  providers: [FinanceService, DepositService],
  exports: [FinanceService, DepositService],
})
export class FinanceModule {}
