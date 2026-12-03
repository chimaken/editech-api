import { IsIn, IsISO8601, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const ADMIN_ANALYTICS_PERIODS = [
  'today',
  '1d',
  '7d',
  '30d',
  '90d',
  '3m',
  '1y',
  'all',
] as const;

export type AdminAnalyticsPeriod = (typeof ADMIN_ANALYTICS_PERIODS)[number];

export class AdminAnalyticsQueryDto {
  @ApiPropertyOptional({
    enum: ADMIN_ANALYTICS_PERIODS,
    default: '30d',
    description: 'Preset date range for analytics aggregation',
  })
  @IsOptional()
  @IsIn(ADMIN_ANALYTICS_PERIODS)
  period?: AdminAnalyticsPeriod = '30d';

  @ApiPropertyOptional({
    description: 'Custom range start (ISO 8601 date string)',
    example: '2026-11-01T00:00:00.000Z',
  })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({
    description: 'Custom range end (ISO 8601 date string)',
    example: '2026-12-01T23:59:59.999Z',
  })
  @IsOptional()
  @IsISO8601()
  to?: string;
}
