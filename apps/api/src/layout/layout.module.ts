import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DatabaseModule } from '../database/database.module.js';
import { LayoutController } from './layout.controller.js';
import { LayoutService } from './layout.service.js';

@Module({
  imports: [AuthModule, DatabaseModule],
  controllers: [LayoutController],
  providers: [LayoutService],
})
export class LayoutModule {}
