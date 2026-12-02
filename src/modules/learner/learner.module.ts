import { Module } from '@nestjs/common';
import { LearnerController } from './learner.controller.js';
import { LearnerService } from './learner.service.js';
import { S3Module } from '../s3/s3.module.js';

@Module({
  imports: [S3Module],
  controllers: [LearnerController],
  providers: [LearnerService],
  exports: [LearnerService],
})
export class LearnerModule {}
