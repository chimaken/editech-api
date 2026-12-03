import {
  Controller,
  Get,
  Put,
  Post,
  Delete,
  Param,
  Body,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiParam,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { QuizzesService } from './quizzes.service.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { SaveLessonQuizDto } from './dto/save-quiz.dto.js';
import { SubmitQuizAttemptDto } from './dto/submit-quiz-attempt.dto.js';

@ApiTags('Quizzes')
@Controller('quizzes')
export class QuizzesController {
  constructor(private readonly quizzesService: QuizzesService) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Quizzes module health check' })
  @ApiResponse({ status: 200, description: 'Quizzes module is operational' })
  getHealth() {
    return this.quizzesService.getHealth();
  }

  @Put('lessons/:lessonId')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Create or replace a lesson quiz with instructor-approved questions (SCRUM-45)',
  })
  @ApiParam({ name: 'lessonId', description: 'Lesson UUID' })
  @ApiResponse({
    status: 200,
    description: 'Quiz and approved questions saved',
  })
  @ApiResponse({ status: 400, description: 'INVALID_CORRECT_OPTION_INDEX' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  saveLessonQuiz(
    @Param('lessonId') lessonId: string,
    @Body() dto: SaveLessonQuizDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.saveLessonQuiz(
      lessonId,
      user.id,
      user.role,
      dto,
    );
  }

  @Post('lessons/:lessonId')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Save instructor-approved quiz questions for a lesson (POST alias for PUT)',
  })
  @ApiParam({ name: 'lessonId', description: 'Lesson UUID' })
  @ApiResponse({
    status: 200,
    description: 'Quiz and approved questions saved',
  })
  saveLessonQuizPost(
    @Param('lessonId') lessonId: string,
    @Body() dto: SaveLessonQuizDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.saveLessonQuiz(
      lessonId,
      user.id,
      user.role,
      dto,
    );
  }

  @Get('lessons/:lessonId')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get quiz questions for a lesson (includes answer key for course owner/admin)',
  })
  @ApiParam({ name: 'lessonId', description: 'Lesson UUID' })
  @ApiResponse({ status: 200, description: 'Lesson quiz details or null' })
  @ApiResponse({ status: 403, description: 'ENROLMENT_REQUIRED' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  getLessonQuiz(
    @Param('lessonId') lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.getLessonQuiz(lessonId, user.id, user.role);
  }

  @Delete(':quizId')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({ summary: 'Soft-delete a quiz (course owner or admin)' })
  @ApiParam({ name: 'quizId', description: 'Quiz UUID' })
  @ApiResponse({ status: 200, description: 'Quiz deleted successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'QUIZ_NOT_FOUND' })
  deleteQuiz(
    @Param('quizId') quizId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.deleteQuiz(quizId, user.id, user.role);
  }

  @Post(':quizId/attempt')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Submit answers for a quiz, get immediate score & explanations, and auto-complete lesson if passed (SCRUM-61/62)',
  })
  @ApiParam({ name: 'quizId', description: 'Quiz UUID' })
  @ApiResponse({
    status: 200,
    description: 'Quiz graded with per-question results and explanations',
  })
  @ApiResponse({ status: 400, description: 'QUIZ_HAS_NO_QUESTIONS' })
  @ApiResponse({ status: 403, description: 'ENROLMENT_REQUIRED' })
  @ApiResponse({ status: 404, description: 'QUIZ_NOT_FOUND' })
  submitAttempt(
    @Param('quizId') quizId: string,
    @Body() dto: SubmitQuizAttemptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.submitAttempt(quizId, user.id, user.role, dto);
  }

  @Get(':quizId/attempts')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get current learner attempt history and best score for a quiz (SCRUM-61)',
  })
  @ApiParam({ name: 'quizId', description: 'Quiz UUID' })
  @ApiResponse({ status: 200, description: 'Quiz attempt history returned' })
  @ApiResponse({ status: 403, description: 'ENROLMENT_REQUIRED' })
  @ApiResponse({ status: 404, description: 'QUIZ_NOT_FOUND' })
  getAttempts(
    @Param('quizId') quizId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.getAttempts(quizId, user.id, user.role);
  }
}
