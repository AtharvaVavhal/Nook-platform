import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { PropertyProfileController } from './property-profile.controller.js';
import { PropertyProfileService } from './property-profile.service.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [PropertyProfileController],
  providers: [PropertyProfileService],
})
export class PropertyProfileModule {}
