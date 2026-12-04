import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { HostelsController } from './hostels.controller.js';
import { HostelsService } from './hostels.service.js';
import { PlatformController } from './platform.controller.js';
import { PlatformService } from './platform.service.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PlatformController, HostelsController],
  providers: [PlatformService, HostelsService],
})
export class PlatformModule {}
