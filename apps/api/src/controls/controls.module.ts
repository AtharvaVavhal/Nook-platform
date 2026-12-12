import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { LimitsService, ModuleAccessService } from './limits.service.js';

@Module({
  imports: [DatabaseModule],
  providers: [LimitsService, ModuleAccessService],
  exports: [LimitsService, ModuleAccessService],
})
export class ControlsModule {}
