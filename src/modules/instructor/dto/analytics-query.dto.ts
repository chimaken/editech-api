import { IsOptional, IsString, IsIn, IsISO8601 } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const ANALYTICS_PERIODS = ['7d', '30d', '90d', '12m', 'all'] as const;
export type AnalyticsPeriod = (typeof ANALYTICS_PERIODS)[number];

export class InstructorAnalyticsQueryDto {
  @ApiPropertyOptional({
    description:
      'Filter metrics by a specific course ID owned by the instructor',
  })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiPropertyOptional({
    description: 'Predefined lookback period for chart trends',
    enum: ANALYTICS_PERIODS,
    default: '30d',
  })
  @IsOptional()
  @IsIn(ANALYTICS_PERIODS)
  period?: AnalyticsPeriod = '30d';

  @ApiPropertyOptional({
    description: 'Custom start date (ISO-8601)',
    example: '2026-11-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    description: 'Custom end date (ISO-8601)',
    example: '2026-12-01T23:59:59.999Z',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;
}
