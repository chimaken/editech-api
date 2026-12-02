import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Query,
  Res,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiBearerAuth,
  ApiQuery,
  ApiParam,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { AiService } from './ai.service.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { GenerateCourseDto } from './dto/generate-course.dto.js';
import { GenerateQuizDto } from './dto/generate-quiz.dto.js';
import { TutorChatDto } from './dto/tutor-chat.dto.js';
import { TodayUsageResponseDto } from './dto/today-usage.dto.js';
import type { Response } from 'express';

@ApiTags('AI')
@Controller('ai')
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'AI module health check' })
  @ApiResponse({ status: 200, description: 'AI module is operational' })
  getHealth() {
    return this.aiService.getHealth();
  }

  @Post('course-scaffold')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate structured curriculum outline with Nigerian domain templates (SCRUM-42/43/44)',
  })
  @ApiResponse({
    status: 200,
    description: 'Structured course syllabus generated successfully',
  })
  @ApiResponse({
    status: 429,
    description:
      'AI_RATE_LIMIT_EXCEEDED: Daily instructor AI generation quota reached',
  })
  @ApiResponse({
    status: 503,
    description: 'AI_PROVIDER_NOT_CONFIGURED or AI_GENERATION_FAILED',
  })
  async generateCourseScaffold(
    @Body() dto: GenerateCourseDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.aiService.generateCourseScaffold(dto, user?.id, user?.role);
  }

  @Post('lessons/:lessonId/quiz')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate 5–10 lesson-grounded MCQ quiz questions with explanations for an existing lesson (SCRUM-45/46)',
  })
  @ApiParam({ name: 'lessonId', description: 'Lesson UUID' })
  @ApiResponse({
    status: 200,
    description:
      'Generated 5–10 MCQ questions with explanations pending instructor review',
  })
  @ApiResponse({ status: 400, description: 'LESSON_CONTENT_REQUIRED' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  @ApiResponse({ status: 429, description: 'AI_RATE_LIMIT_EXCEEDED' })
  @ApiResponse({
    status: 503,
    description: 'AI_PROVIDER_NOT_CONFIGURED or AI_GENERATION_FAILED',
  })
  async generateQuizForLesson(
    @Param('lessonId') lessonId: string,
    @Body() dto: GenerateQuizDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.aiService.generateLessonQuiz(user.id, user.role, {
      ...dto,
      lessonId,
    });
  }

  @Post('quiz')
  @ApiBearerAuth()
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Generate 5–10 MCQ quiz questions with explanations from lessonId or lesson notes (SCRUM-45/46)',
  })
  @ApiResponse({
    status: 200,
    description:
      'Generated 5–10 MCQ questions with explanations pending instructor review',
  })
  @ApiResponse({
    status: 400,
    description: 'LESSON_TITLE_REQUIRED or LESSON_CONTENT_REQUIRED',
  })
  @ApiResponse({ status: 429, description: 'AI_RATE_LIMIT_EXCEEDED' })
  @ApiResponse({
    status: 503,
    description: 'AI_PROVIDER_NOT_CONFIGURED or AI_GENERATION_FAILED',
  })
  async generateQuiz(
    @Body() dto: GenerateQuizDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.aiService.generateLessonQuiz(user.id, user.role, dto);
  }

  @Post('tutor/chat')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary: 'Stream conversational tutoring response with Aria',
  })
  @ApiResponse({
    status: 200,
    description: 'Streaming token chunk response',
  })
  @ApiResponse({
    status: 429,
    description:
      'DAILY_LIMIT_REACHED: Daily learner AI tutor exchange limit reached',
  })
  @ApiResponse({
    status: 503,
    description: 'AI_PROVIDER_NOT_CONFIGURED',
  })
  async streamTutorChat(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: TutorChatDto,
    @Res() res: Response,
  ) {
    return this.aiService.streamTutorChat(user.id, dto, res, user.role);
  }

  @Get('usage/today')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      "Get current user's AI token and exchange usage with remaining quota for today (SCRUM-48)",
  })
  @ApiResponse({
    status: 200,
    description: "Today's AI usage and quota returned",
    type: TodayUsageResponseDto,
  })
  async getTodayUsage(@CurrentUser() user: AuthenticatedUser) {
    return this.aiService.getTodayUsage(user.id, user.role);
  }

  @Get('conversations')
  @ApiBearerAuth()
  @Roles(Role.LEARNER, Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({ summary: 'Get previous chat history with Aria' })
  @ApiQuery({ name: 'lessonId', required: false })
  async getConversations(
    @CurrentUser() user: AuthenticatedUser,
    @Query('lessonId') lessonId?: string,
  ) {
    return this.aiService.getConversations(user.id, lessonId);
  }
}
