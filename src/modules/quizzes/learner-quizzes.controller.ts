import {
  Controller,
  Get,
  Post,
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
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { SubmitQuizAttemptDto } from './dto/submit-quiz-attempt.dto.js';

@ApiTags('Learner')
@ApiBearerAuth()
@Controller('learner/quizzes')
export class LearnerQuizzesController {
  constructor(private readonly quizzesService: QuizzesService) {}

  @Post(':quizId/attempt')
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Submit answers for a quiz (alias for POST /quizzes/:quizId/attempt) (SCRUM-61/62)',
  })
  @ApiParam({ name: 'quizId', description: 'Quiz UUID' })
  @ApiResponse({
    status: 200,
    description: 'Quiz graded with per-question results and explanations',
  })
  submitAttempt(
    @Param('quizId') quizId: string,
    @Body() dto: SubmitQuizAttemptDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.submitAttempt(quizId, user.id, user.role, dto);
  }

  @Get(':quizId/attempts')
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get current learner attempt history for a quiz (alias for GET /quizzes/:quizId/attempts) (SCRUM-61)',
  })
  @ApiParam({ name: 'quizId', description: 'Quiz UUID' })
  @ApiResponse({ status: 200, description: 'Quiz attempt history returned' })
  getAttempts(
    @Param('quizId') quizId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.quizzesService.getAttempts(quizId, user.id, user.role);
  }
}
