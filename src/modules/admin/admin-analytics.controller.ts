import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AdminAnalyticsService } from './admin-analytics.service.js';
import { AdminAnalyticsQueryDto } from './dto/admin-analytics-query.dto.js';

@ApiTags('Admin — Overview & Analytics')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin')
export class AdminAnalyticsController {
  constructor(private readonly adminAnalyticsService: AdminAnalyticsService) {}

  @Get('overview')
  @ApiOperation({
    summary:
      'Platform overview KPIs, pending counts, 12-month growth, and top categories',
  })
  @ApiResponse({ status: 200, description: 'Platform overview metrics' })
  getOverview() {
    return this.adminAnalyticsService.getOverview();
  }

  @Get('analytics')
  @ApiOperation({
    summary:
      'Platform-wide analytics: revenue, enrolments, active learners, top courses, and time-series',
  })
  @ApiResponse({
    status: 200,
    description: 'Platform analytics for selected date range',
  })
  @ApiResponse({ status: 400, description: 'INVALID_DATE_RANGE' })
  getAnalytics(@Query() query: AdminAnalyticsQueryDto) {
    return this.adminAnalyticsService.getAnalytics(query);
  }
}
