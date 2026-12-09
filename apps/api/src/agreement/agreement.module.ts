import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ResidentPortalEnabledGuard } from '../resident-auth/resident-auth.guards.js';
import { ResidentSelfModule } from '../resident-self/resident-self.module.js';
import { AgreementTemplateService } from './agreement-template.service.js';
import { AgreementController } from './agreement.controller.js';
import { AgreementService } from './agreement.service.js';
import { ResidentAgreementController } from './resident-agreement.controller.js';

/** Digital resident agreements. Documents use the same private bucket as photographs, under their own `agreements/` prefix. */
@Module({
  imports: [AuthModule, DatabaseModule, ResidentSelfModule],
  controllers: [AgreementController, ResidentAgreementController],
  providers: [AgreementService, AgreementTemplateService, ResidentPortalEnabledGuard],
})
export class AgreementModule {}
