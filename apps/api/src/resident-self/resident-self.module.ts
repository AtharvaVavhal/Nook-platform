import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { ResidentPortalEnabledGuard } from '../resident-auth/resident-auth.guards.js';
import { StaySummaryModule } from '../stay-summary/stay-summary.module.js';
import { ResidentSelfController } from './resident-self.controller.js';
import { ResidentSelfService } from './resident-self.service.js';
import { ResidentOnboardingController } from './onboarding.controller.js';
import { ResidentOnboardingService } from './onboarding.service.js';
import { ResidentProfileService } from './profile.service.js';
import { PHOTO_STORAGE, photoStorageFromEnv } from './photo.storage.js';
import { ResidentProfileAdminController } from './profile-admin.controller.js';
import { ResidentProfileAdminService } from './profile-admin.service.js';
import { ResidentProfileController } from './profile.controller.js';

@Module({
  imports: [AuthModule, DatabaseModule, StaySummaryModule, FinanceModule],
  controllers: [
    ResidentSelfController,
    ResidentOnboardingController,
    ResidentProfileController,
    ResidentProfileAdminController,
  ],
  providers: [
    ResidentSelfService,
    ResidentOnboardingService,
    ResidentProfileService,
    ResidentProfileAdminService,
    ResidentPortalEnabledGuard,
    { provide: PHOTO_STORAGE, useFactory: () => photoStorageFromEnv() },
  ],
  exports: [PHOTO_STORAGE],
})
export class ResidentSelfModule {}
