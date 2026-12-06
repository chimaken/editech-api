import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { AdminCoursesController } from './admin-courses.controller.js';
import { AdminCoursesService } from './admin-courses.service.js';
import { AdminUsersController } from './admin-users.controller.js';
import { AdminUsersService } from './admin-users.service.js';
import { AdminAnalyticsController } from './admin-analytics.controller.js';
import { AdminAnalyticsService } from './admin-analytics.service.js';
import { AdminPayoutsController } from './admin-payouts.controller.js';
import { AdminPayoutsService } from './admin-payouts.service.js';

@Module({
  imports: [AuthModule],
  controllers: [
    AdminController,
    AdminCoursesController,
    AdminUsersController,
    AdminAnalyticsController,
    AdminPayoutsController,
  ],
  providers: [
    AdminService,
    AdminCoursesService,
    AdminUsersService,
    AdminAnalyticsService,
    AdminPayoutsService,
  ],
  exports: [
    AdminService,
    AdminCoursesService,
    AdminUsersService,
    AdminAnalyticsService,
    AdminPayoutsService,
  ],
})
export class AdminModule {}
