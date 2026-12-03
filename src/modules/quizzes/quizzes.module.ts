import { Module } from '@nestjs/common';
import { QuizzesController } from './quizzes.controller.js';
import { LearnerQuizzesController } from './learner-quizzes.controller.js';
import { QuizzesService } from './quizzes.service.js';
import { LearnerModule } from '../learner/learner.module.js';

@Module({
  imports: [LearnerModule],
  controllers: [QuizzesController, LearnerQuizzesController],
  providers: [QuizzesService],
  exports: [QuizzesService],
})
export class QuizzesModule {}
