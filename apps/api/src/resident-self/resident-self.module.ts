import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { ResidentPortalEnabledGuard } from '../resident-auth/resident-auth.guards.js';
import { StaySummaryModule } from '../stay-summary/stay-summary.module.js';
import { ResidentSelfController } from './resident-self.controller.js';
import { ResidentSelfService } from './resident-self.service.js';
import { ResidentOnboardingController } from './onboarding.controller.js';
import { ResidentOnboardingService } from './onboarding.service.js';

@Module({
  imports: [DatabaseModule, StaySummaryModule, FinanceModule],
  controllers: [ResidentSelfController, ResidentOnboardingController],
  providers: [ResidentSelfService, ResidentOnboardingService, ResidentPortalEnabledGuard],
})
export class ResidentSelfModule {}
