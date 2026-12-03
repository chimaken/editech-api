import {
  Controller,
  Get,
  Post,
  Patch,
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
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { CoursesService } from './courses.service.js';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { CreateCourseDto } from './dto/create-course.dto.js';
import { UpdateCourseDto } from './dto/update-course.dto.js';
import { CreateSectionDto } from './dto/create-section.dto.js';
import { UpdateSectionDto } from './dto/update-section.dto.js';
import { CreateLessonDto } from './dto/create-lesson.dto.js';
import { UpdateLessonDto } from './dto/update-lesson.dto.js';
import { ApproveAiReviewDto } from './dto/approve-ai-review.dto.js';

@ApiTags('Instructor Courses')
@ApiBearerAuth()
@Roles(Role.INSTRUCTOR, Role.ADMIN)
@Controller('instructor')
export class InstructorCoursesController {
  constructor(private readonly coursesService: CoursesService) {}

  @Get('courses')
  @ApiOperation({
    summary: 'List all courses authored by the authenticated instructor',
  })
  @ApiResponse({ status: 200, description: 'Instructor courses list returned' })
  async listInstructorCourses(@CurrentUser() user: AuthenticatedUser) {
    return this.coursesService.listInstructorCourses(user.id);
  }

  @Get('courses/:id')
  @ApiOperation({
    summary:
      'Get full editable course detail (sections, lessons, media status, materials, quizzes)',
  })
  @ApiResponse({ status: 200, description: 'Course detail returned' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  async getInstructorCourseById(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.coursesService.getInstructorCourseById(id, user.id);
  }

  @Get('courses/:id/preview')
  @ApiOperation({
    summary:
      'Preview a course (including unpublished DRAFT/PENDING) as a learner (SCRUM-38)',
  })
  @ApiResponse({
    status: 200,
    description: 'Learner-facing course preview returned',
  })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  async previewCourseAsLearner(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.coursesService.previewCourseAsLearner(id, user.id);
  }

  @Post('courses')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a new course draft (Section 6.1)',
  })
  @ApiResponse({ status: 201, description: 'Course draft created' })
  @ApiResponse({ status: 403, description: 'INSTRUCTOR_NOT_APPROVED' })
  @ApiResponse({ status: 422, description: 'PRICE_BELOW_MINIMUM' })
  async createCourse(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateCourseDto,
  ) {
    return this.coursesService.createCourse(user.id, dto);
  }

  @Patch('courses/:id')
  @ApiOperation({ summary: 'Update course metadata' })
  @ApiResponse({ status: 200, description: 'Course updated successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  async updateCourse(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateCourseDto,
  ) {
    return this.coursesService.updateCourse(id, user.id, dto);
  }

  @Post('courses/:id/submit')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Submit course for administrative review (Section 6.2)',
  })
  @ApiResponse({ status: 200, description: 'Course submitted for review' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({
    status: 422,
    description:
      'COURSE_MISSING_THUMBNAIL / COURSE_HAS_NO_LESSONS / COURSE_HAS_UNREVIEWED_AI_CONTENT',
  })
  async submitCourse(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.coursesService.submitCourseForReview(id, user.id);
  }

  @Post('courses/:id/ai-review/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Approve specific AI-generated sections, lessons, or quizzes (or all pending items) for a course (SCRUM-47)',
  })
  @ApiResponse({
    status: 200,
    description: 'Pending AI content approved and remaining count returned',
  })
  @ApiResponse({ status: 400, description: 'NO_ITEMS_SELECTED' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  async approveCourseAiContent(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ApproveAiReviewDto,
  ) {
    return this.coursesService.approveCourseAiContent(id, user.id, dto);
  }

  @Post('courses/:id/sections')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a new section/module to course' })
  @ApiResponse({ status: 201, description: 'Section created successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  async addSection(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateSectionDto,
  ) {
    return this.coursesService.addSection(id, user.id, dto);
  }

  @Patch('sections/:id')
  @ApiOperation({
    summary:
      'Edit a section inline (automatically clears AI-pending review label) or approve as-is (SCRUM-47)',
  })
  @ApiResponse({ status: 200, description: 'Section updated successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'SECTION_NOT_FOUND' })
  async updateSection(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateSectionDto,
  ) {
    return this.coursesService.updateSection(id, user.id, dto);
  }

  @Post('sections/:id/lessons')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a new lesson to a course section' })
  @ApiResponse({ status: 201, description: 'Lesson created successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  async addLesson(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateLessonDto,
  ) {
    return this.coursesService.addLesson(id, user.id, dto);
  }

  @Patch('lessons/:id')
  @ApiOperation({
    summary:
      'Edit a lesson inline (automatically clears AI-pending review label) or approve as-is (SCRUM-47)',
  })
  @ApiResponse({ status: 200, description: 'Lesson updated successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  @ApiResponse({ status: 404, description: 'LESSON_NOT_FOUND' })
  async updateLesson(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpdateLessonDto,
  ) {
    return this.coursesService.updateLesson(id, user.id, dto);
  }

  @Delete('courses/:id')
  @ApiOperation({ summary: 'Soft-delete course' })
  @ApiResponse({ status: 200, description: 'Course deleted successfully' })
  @ApiResponse({ status: 403, description: 'NOT_COURSE_OWNER' })
  async deleteCourse(
    @Param('id') id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.coursesService.deleteCourse(id, user.id);
  }
}
