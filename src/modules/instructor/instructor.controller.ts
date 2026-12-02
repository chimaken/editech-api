import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  Query,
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
import { InstructorService } from './instructor.service.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { InstructorAnalyticsQueryDto } from './dto/analytics-query.dto.js';
import { InstructorPayoutsQueryDto } from './dto/payouts-query.dto.js';
import {
  AttachLessonMaterialDto,
  CompleteVideoUploadDto,
  RequestMaterialUploadUrlDto,
  RequestVideoUploadUrlDto,
} from './dto/lesson-media.dto.js';

@ApiTags('Instructor')
@ApiBearerAuth()
@Controller('instructor')
export class InstructorController {
  constructor(private readonly instructorService: InstructorService) {}

  @Public()
  @Get('health')
  @ApiOperation({ summary: 'Instructor module health check' })
  @ApiResponse({ status: 200, description: 'Instructor module is operational' })
  getHealth() {
    return this.instructorService.getHealth();
  }

  // ==========================================
  // SCRUM-39 & SCRUM-40: REVENUE, PAYOUTS & ANALYTICS
  // ==========================================

  @Get('revenue')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get instructor revenue dashboard: earnings, available balance, recent enrolments, and per-course breakdown (SCRUM-39)',
  })
  @ApiResponse({
    status: 200,
    description: 'Instructor revenue dashboard data returned',
  })
  getRevenueDashboard(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InstructorAnalyticsQueryDto,
  ) {
    return this.instructorService.getRevenueDashboard(user.id, query);
  }

  @Get('payouts')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get instructor payout history with dates, amounts, statuses, and available balance (SCRUM-39)',
  })
  @ApiResponse({ status: 200, description: 'Payout history returned' })
  getPayoutHistory(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InstructorPayoutsQueryDto,
  ) {
    return this.instructorService.getPayoutHistory(user.id, query);
  }

  @Get('analytics')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get instructor analytics dashboard: earnings chart, enrolment trends, and completion rates (SCRUM-40)',
  })
  @ApiResponse({ status: 200, description: 'Instructor analytics returned' })
  getAnalyticsDashboard(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: InstructorAnalyticsQueryDto,
  ) {
    return this.instructorService.getAnalyticsDashboard(user.id, query);
  }

  // ==========================================
  // SCRUM-36 & SCRUM-37: R2 VIDEO UPLOADS, TRANSCODING & MATERIALS
  // ==========================================

  @Post('lessons/:id/upload-url')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Generate pre-signed Cloudflare R2 upload URL for lesson video (SCRUM-36/37)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({ status: 200, description: 'Signed R2 upload URL generated' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  @ApiResponse({ status: 503, description: 'STORAGE_NOT_CONFIGURED' })
  async getLessonUploadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
    @Body() dto: RequestVideoUploadUrlDto,
  ) {
    return this.instructorService.getLessonUploadUrl(
      user.id,
      user.role,
      lessonId,
      dto?.contentType || 'video/mp4',
    );
  }

  @Post('lessons/:id/upload-complete')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Verify direct Cloudflare R2 video upload and enqueue BullMQ HLS transcoding job (SCRUM-36/37)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({
    status: 200,
    description: 'Video verified in R2 and queued for transcoding',
  })
  @ApiResponse({ status: 400, description: 'UPLOAD_NOT_FOUND_IN_STORAGE' })
  @ApiResponse({ status: 403, description: 'FORBIDDEN' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  @ApiResponse({
    status: 503,
    description: 'STORAGE_NOT_CONFIGURED or TRANSCODE_QUEUE_UNAVAILABLE',
  })
  async completeLessonUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
    @Body() dto: CompleteVideoUploadDto,
  ) {
    return this.instructorService.completeLessonUpload(
      user.id,
      user.role,
      lessonId,
      dto.key,
    );
  }

  @Get('lessons/:id/video-status')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get video transcoding status, playable preview URL, and available quality options (SCRUM-36)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({ status: 200, description: 'Lesson video status returned' })
  getLessonVideoStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
  ) {
    return this.instructorService.getLessonVideoStatus(
      user.id,
      user.role,
      lessonId,
    );
  }

  @Post('lessons/:id/materials/upload-url')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Generate pre-signed Cloudflare R2 upload URL for lesson supporting material (PDF/slides) (SCRUM-36)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({ status: 200, description: 'Signed R2 upload URL generated' })
  @ApiResponse({ status: 503, description: 'STORAGE_NOT_CONFIGURED' })
  getMaterialUploadUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
    @Body() dto: RequestMaterialUploadUrlDto,
  ) {
    return this.instructorService.getMaterialUploadUrl(
      user.id,
      user.role,
      lessonId,
      dto,
    );
  }

  @Post('lessons/:id/materials')
  @HttpCode(HttpStatus.CREATED)
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Verify uploaded PDF/slide material in R2 and attach it to a lesson (SCRUM-36)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({ status: 201, description: 'Lesson material attached' })
  attachLessonMaterial(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
    @Body() dto: AttachLessonMaterialDto,
  ) {
    return this.instructorService.attachLessonMaterial(
      user.id,
      user.role,
      lessonId,
      dto,
    );
  }

  @Get('lessons/:id/materials')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary: 'List supporting materials attached to a lesson (SCRUM-36)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiResponse({ status: 200, description: 'Lesson materials returned' })
  listLessonMaterials(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
  ) {
    return this.instructorService.listLessonMaterials(
      user.id,
      user.role,
      lessonId,
    );
  }

  @Delete('lessons/:id/materials/:materialId')
  @Roles(Role.INSTRUCTOR, Role.ADMIN)
  @ApiOperation({
    summary: 'Delete a supporting material from R2 and the lesson (SCRUM-36)',
  })
  @ApiParam({ name: 'id', description: 'Lesson UUID' })
  @ApiParam({ name: 'materialId', description: 'Lesson material UUID' })
  @ApiResponse({ status: 200, description: 'Lesson material deleted' })
  deleteLessonMaterial(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') lessonId: string,
    @Param('materialId') materialId: string,
  ) {
    return this.instructorService.deleteLessonMaterial(
      user.id,
      user.role,
      lessonId,
      materialId,
    );
  }
}
