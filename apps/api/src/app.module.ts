import { Module } from '@nestjs/common';
import { DatabaseService } from './database/database.service.js';
import { HealthController } from './health.controller.js';
import { AuthModule } from './auth/auth.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { ResidentModule } from './resident/resident.module.js';
import { EnquiryModule } from './enquiry/enquiry.module.js';
import { AgreementModule } from './agreement/agreement.module.js';
import { BookingModule } from './booking/booking.module.js';
import { AdmissionModule } from './admission/admission.module.js';
import { CheckInModule } from './checkin/checkin.module.js';
import { FinanceModule } from './finance/finance.module.js';
import { StaySummaryModule } from './stay-summary/stay-summary.module.js';
import { ResidentHistoryModule } from './resident-history/resident-history.module.js';
import { CorrectionsModule } from './corrections/corrections.module.js';
import { TransferModule } from './transfer/transfer.module.js';
import { PlatformModule } from './platform/platform.module.js';
import { BackupReportingModule } from './backup-reporting/backup-reporting.module.js';
import { DashboardModule } from './dashboard/dashboard.module.js';
import { ResidentAuthModule } from './resident-auth/resident-auth.module.js';
import { LayoutModule } from './layout/layout.module.js';
import { PropertyProfileModule } from './property-profile/property-profile.module.js';
import { RegistrationModule } from './registration/registration.module.js';
import { ResidentAccountModule } from './resident-account/resident-account.module.js';
import { ResidentSelfModule } from './resident-self/resident-self.module.js';

@Module({
  imports: [
    AuthModule,
    InventoryModule,
    ResidentModule,
    EnquiryModule,
    BookingModule,
    AdmissionModule,
    CheckInModule,
    FinanceModule,
    StaySummaryModule,
    ResidentHistoryModule,
    CorrectionsModule,
    TransferModule,
    DashboardModule,
    ResidentAuthModule,
    ResidentAccountModule,
    RegistrationModule,
    LayoutModule,
    PropertyProfileModule,
    ResidentSelfModule,
    AgreementModule,
    PlatformModule,
    BackupReportingModule,
  ],
  controllers: [HealthController],
  providers: [DatabaseService],
})
export class AppModule {}
