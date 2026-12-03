import { IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class ApproveAiReviewDto {
  @ApiPropertyOptional({
    description: 'Specific AI-generated section IDs to approve',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  sectionIds?: string[];

  @ApiPropertyOptional({
    description: 'Specific AI-generated lesson IDs to approve',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  lessonIds?: string[];

  @ApiPropertyOptional({
    description: 'Specific AI-generated quiz IDs to approve',
    type: [String],
  })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  quizIds?: string[];

  @ApiPropertyOptional({
    description:
      'When true, approves all pending AI-generated sections, lessons, and quizzes in this course',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  approveAll?: boolean;
}
