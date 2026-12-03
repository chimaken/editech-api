import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AdminCoursesService } from './admin-courses.service.js';
import {
  AdminCoursesQueryDto,
  RejectReasonDto,
  ToggleFeaturedCourseDto,
} from './dto/admin-courses-query.dto.js';

@ApiTags('Admin — Courses')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/courses')
export class AdminCoursesController {
  constructor(private readonly adminCoursesService: AdminCoursesService) {}

  @Get()
  @ApiOperation({
    summary:
      'List courses for moderation (default status=PENDING) with automated quality checklists',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated courses and status counts',
  })
  listCourses(@Query() query: AdminCoursesQueryDto) {
    return this.adminCoursesService.listCourses(query);
  }

  @Get(':id')
  @ApiOperation({
    summary:
      'Inspect full course curriculum and quality checklist (any status)',
  })
  @ApiParam({ name: 'id', description: 'Course UUID' })
  @ApiResponse({
    status: 200,
    description: 'Full admin course inspection view',
  })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  getCourseDetail(@Param('id') id: string) {
    return this.adminCoursesService.getCourseDetail(id);
  }

  @Patch(':id/approve')
  @ApiOperation({
    summary: 'Approve and publish a course (indexes in Meilisearch)',
  })
  @ApiParam({ name: 'id', description: 'Course UUID' })
  @ApiResponse({ status: 200, description: 'Course approved and published' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  approveCourse(@Param('id') id: string) {
    return this.adminCoursesService.approveCourse(id);
  }

  @Patch(':id/reject')
  @ApiOperation({
    summary: 'Reject a submitted course and return it to the instructor',
  })
  @ApiParam({ name: 'id', description: 'Course UUID' })
  @ApiResponse({ status: 200, description: 'Course rejected' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  rejectCourse(@Param('id') id: string, @Body() dto: RejectReasonDto) {
    return this.adminCoursesService.rejectCourse(id, dto?.reason);
  }

  @Patch(':id/unpublish')
  @ApiOperation({
    summary: 'Unpublish a live course back to DRAFT and remove from search',
  })
  @ApiParam({ name: 'id', description: 'Course UUID' })
  @ApiResponse({ status: 200, description: 'Course unpublished' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  unpublishCourse(@Param('id') id: string) {
    return this.adminCoursesService.unpublishCourse(id);
  }

  @Patch(':id/feature')
  @ApiOperation({ summary: 'Toggle featured flag for a course' })
  @ApiParam({ name: 'id', description: 'Course UUID' })
  @ApiResponse({ status: 200, description: 'Course featured flag updated' })
  @ApiResponse({ status: 404, description: 'COURSE_NOT_FOUND' })
  toggleFeaturedCourse(
    @Param('id') id: string,
    @Body() dto: ToggleFeaturedCourseDto,
  ) {
    return this.adminCoursesService.toggleFeaturedCourse(id, dto.isFeatured);
  }
}
