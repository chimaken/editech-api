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
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { AdminUsersService } from './admin-users.service.js';
import {
  AdminUsersQueryDto,
  UpdateUserStatusDto,
} from './dto/admin-users-query.dto.js';
import { RejectReasonDto } from './dto/admin-courses-query.dto.js';

@ApiTags('Admin — Users & Instructors')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminUsersController {
  constructor(private readonly adminUsersService: AdminUsersService) {}

  @Get('users')
  @ApiOperation({
    summary:
      'List platform users with role, status (including pending instructors), and search filters',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated user list and role/status counts',
  })
  listUsers(@Query() query: AdminUsersQueryDto) {
    return this.adminUsersService.listUsers(query);
  }

  @Patch('users/:id/status')
  @ApiOperation({
    summary: 'Suspend or reactivate a user account and sync Clerk metadata',
  })
  @ApiParam({ name: 'id', description: 'User UUID' })
  @ApiResponse({ status: 200, description: 'User status updated' })
  @ApiResponse({ status: 400, description: 'CANNOT_SUSPEND_SELF' })
  @ApiResponse({ status: 404, description: 'USER_NOT_FOUND' })
  updateUserStatus(
    @Param('id') id: string,
    @Body() dto: UpdateUserStatusDto,
    @CurrentUser() admin: AuthenticatedUser,
  ) {
    return this.adminUsersService.updateUserStatus(id, admin.id, dto.status);
  }

  @Patch('instructors/:id/approve')
  @ApiOperation({
    summary:
      'Approve a pending instructor application (accepts userId or instructorProfileId)',
  })
  @ApiParam({ name: 'id', description: 'User UUID or InstructorProfile UUID' })
  @ApiResponse({ status: 200, description: 'Instructor approved' })
  @ApiResponse({ status: 404, description: 'INSTRUCTOR_NOT_FOUND' })
  approveInstructor(@Param('id') id: string) {
    return this.adminUsersService.approveInstructor(id);
  }

  @Patch('instructors/:id/reject')
  @ApiOperation({
    summary:
      'Reject or suspend an instructor application (accepts userId or instructorProfileId)',
  })
  @ApiParam({ name: 'id', description: 'User UUID or InstructorProfile UUID' })
  @ApiResponse({ status: 200, description: 'Instructor application rejected' })
  @ApiResponse({ status: 404, description: 'INSTRUCTOR_NOT_FOUND' })
  rejectInstructor(@Param('id') id: string, @Body() dto: RejectReasonDto) {
    return this.adminUsersService.rejectInstructor(id, dto?.reason);
  }
}
