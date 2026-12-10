import { Module } from '@nestjs/common';
import { InstructorController } from './instructor.controller.js';
import { InstructorService } from './instructor.service.js';
import { InstructorPayoutsController } from './instructor-payouts.controller.js';
import { InstructorPayoutsService } from './instructor-payouts.service.js';
import { S3Module } from '../s3/s3.module.js';

@Module({
  imports: [S3Module],
  controllers: [InstructorController, InstructorPayoutsController],
  providers: [InstructorService, InstructorPayoutsService],
  exports: [InstructorService, InstructorPayoutsService],
})
export class InstructorModule {}
