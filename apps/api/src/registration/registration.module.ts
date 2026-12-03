import { Module } from '@nestjs/common';
import { AdmissionModule } from '../admission/admission.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CsrfService } from '../auth/csrf.service.js';
import { BookingModule } from '../booking/booking.module.js';
import { CheckInModule } from '../checkin/checkin.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { ResidentAuthCoreModule } from '../resident-auth/resident-auth-core.module.js';
import {
  ResidentCsrfGuard,
  ResidentOriginGuard,
  ResidentPortalEnabledGuard,
} from '../resident-auth/resident-auth.guards.js';
import { ApplicantController } from './applicant.controller.js';
import { ApplicantService } from './applicant.service.js';
import { ReviewController } from './review.controller.js';
import { ReviewService } from './review.service.js';

@Module({
  imports: [
    AuthModule,
    DatabaseModule,
    ResidentAuthCoreModule,
    BookingModule,
    AdmissionModule,
    CheckInModule,
    FinanceModule,
  ],
  controllers: [ApplicantController, ReviewController],
  providers: [
    ApplicantService,
    ReviewService,
    CsrfService,
    ResidentPortalEnabledGuard,
    ResidentOriginGuard,
    ResidentCsrfGuard,
  ],
})
export class RegistrationModule {}
