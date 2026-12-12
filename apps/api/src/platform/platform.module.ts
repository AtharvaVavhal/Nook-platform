import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ControlsModule } from '../controls/controls.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { ControlsController } from './controls.controller.js';
import { ControlsService } from './controls.service.js';
import { BackupsService } from './backups.service.js';
import { SystemHealthService } from './system-health.service.js';
import { ResidentSelfModule } from '../resident-self/resident-self.module.js';
import { HostelsController } from './hostels.controller.js';
import { HostelsService } from './hostels.service.js';
import { InsightsController } from './insights.controller.js';
import { InsightsService } from './insights.service.js';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';

@Module({
  imports: [AuthModule, DatabaseModule, ControlsModule, ResidentSelfModule],
  controllers: [PlatformController, HostelsController, InsightsController, ControlsController],
  providers: [
    PlatformService,
    HostelsService,
    InsightsService,
    ControlsService,
    SystemHealthService,
    BackupsService,
  ],
})
export class PlatformModule {}
