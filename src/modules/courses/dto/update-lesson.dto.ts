import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  IsEnum,
  IsBoolean,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { LessonType } from '@prisma/client';

export class UpdateLessonDto {
  @ApiPropertyOptional({
    example: '1.1 Understanding Product Discovery in Lagos Fintechs',
    description:
      'Updated lesson title (editing inline automatically clears any pending AI review label)',
  })
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  title?: string;

  @ApiPropertyOptional({ example: 1 })
  @IsInt()
  @Min(1)
  @IsOptional()
  position?: number;

  @ApiPropertyOptional({ enum: LessonType })
  @IsEnum(LessonType)
  @IsOptional()
  type?: LessonType;

  @ApiPropertyOptional({
    example: 'https://pub-xxxx.r2.dev/courses/123/lessons/456/master.m3u8',
  })
  @IsString()
  @IsOptional()
  videoUrl?: string;

  @ApiPropertyOptional({ example: 640, description: 'Duration in seconds' })
  @IsInt()
  @Min(0)
  @IsOptional()
  videoDuration?: number;

  @ApiPropertyOptional({
    example: '# Updated lesson notes...',
    description:
      'Updated lesson markdown/notes (editing inline automatically clears any pending AI review label)',
  })
  @IsString()
  @IsOptional()
  content?: string;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  isPreview?: boolean;

  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  @IsOptional()
  isPublished?: boolean;

  @ApiPropertyOptional({
    description:
      'Set true to approve an AI-generated lesson as-is without modifying its text',
    example: true,
  })
  @IsBoolean()
  @IsOptional()
  approveAi?: boolean;
}
