import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ADMIN_COURSE_STATUS_FILTERS = [
  'PENDING',
  'PUBLISHED',
  'REJECTED',
  'DRAFT',
  'ALL',
] as const;

export type AdminCourseStatusFilter =
  (typeof ADMIN_COURSE_STATUS_FILTERS)[number];

export class AdminCoursesQueryDto {
  @ApiPropertyOptional({
    enum: ADMIN_COURSE_STATUS_FILTERS,
    default: 'PENDING',
    description: 'Filter courses by moderation status (default PENDING)',
  })
  @IsOptional()
  @IsIn(ADMIN_COURSE_STATUS_FILTERS)
  status?: AdminCourseStatusFilter = 'PENDING';

  @ApiPropertyOptional({
    description: 'Search by course title, category, or instructor name/email',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

export class RejectReasonDto {
  @ApiPropertyOptional({
    description: 'Optional review feedback explaining the rejection',
    example: 'Lesson 3 video failed transcoding; please re-upload in 720p+.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}

export class ToggleFeaturedCourseDto {
  @ApiProperty({
    description: 'Whether to feature this course on the public homepage',
    example: true,
  })
  @IsBoolean()
  isFeatured!: boolean;
}
