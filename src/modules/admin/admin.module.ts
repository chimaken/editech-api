import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller.js';
import { AdminService } from './admin.service.js';
import { AdminCoursesController } from './admin-courses.controller.js';
import { AdminCoursesService } from './admin-courses.service.js';

@Module({
  controllers: [AdminController, AdminCoursesController],
  providers: [AdminService, AdminCoursesService],
  exports: [AdminService, AdminCoursesService],
})
export class AdminModule {}
