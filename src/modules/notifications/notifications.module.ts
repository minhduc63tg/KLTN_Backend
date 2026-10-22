import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { AuthModule } from '../auth/auth.module.js';
import { NotificationsController } from './notifications.controller.js';
import { NotificationsService } from './notifications.service.js';
import { NotificationWorkerService } from './notification-worker.service.js';
import { GuestDocumentsModule } from '../guest-documents/guest-documents.module.js';

@Module({
  imports: [AuthModule, PassportModule.register({ defaultStrategy: 'jwt' }), GuestDocumentsModule],
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationWorkerService, JwtAuthGuard],
})
export class NotificationsModule {}
