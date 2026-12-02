import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsIn,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export const ALLOWED_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
] as const;

export const ALLOWED_MATERIAL_MIME_TYPES = [
  'application/pdf',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'application/zip',
  'image/png',
  'image/jpeg',
] as const;

export class RequestVideoUploadUrlDto {
  @ApiPropertyOptional({
    description: 'MIME type of the video file to upload',
    enum: ALLOWED_VIDEO_MIME_TYPES,
    default: 'video/mp4',
  })
  @IsOptional()
  @IsIn(ALLOWED_VIDEO_MIME_TYPES)
  contentType?: string = 'video/mp4';

  @ApiPropertyOptional({
    description: 'Original filename (optional)',
    example: 'module-1-intro.mp4',
  })
  @IsOptional()
  @IsString()
  fileName?: string;
}

export class CompleteVideoUploadDto {
  @ApiProperty({
    description: 'R2 object key returned from the upload-url endpoint',
    example: 'courses/course-id/lessons/lesson-id/raw/1733180000000.mp4',
  })
  @IsString()
  @IsNotEmpty()
  key: string;
}

export class RequestMaterialUploadUrlDto {
  @ApiProperty({
    description: 'Filename of the supporting material (PDF, slide deck, etc.)',
    example: 'module-1-slides.pdf',
  })
  @IsString()
  @IsNotEmpty()
  fileName: string;

  @ApiProperty({
    description: 'MIME type of the supporting material',
    enum: ALLOWED_MATERIAL_MIME_TYPES,
    example: 'application/pdf',
  })
  @IsIn(ALLOWED_MATERIAL_MIME_TYPES)
  contentType: string;

  @ApiPropertyOptional({
    description: 'File size in bytes (max 50MB)',
    maximum: 52428800,
    example: 2450120,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(52428800)
  fileSize?: number;
}

export class AttachLessonMaterialDto {
  @ApiProperty({
    description: 'Display title for the downloadable lesson resource',
    example: 'Module 1 Slides & Figma Cheat Sheet',
  })
  @IsString()
  @IsNotEmpty()
  title: string;

  @ApiProperty({
    description: 'Original file name',
    example: 'module-1-slides.pdf',
  })
  @IsString()
  @IsNotEmpty()
  fileName: string;

  @ApiProperty({
    description: 'R2 object key returned from materials/upload-url',
  })
  @IsString()
  @IsNotEmpty()
  key: string;

  @ApiProperty({
    description: 'MIME type of the uploaded material',
    enum: ALLOWED_MATERIAL_MIME_TYPES,
    example: 'application/pdf',
  })
  @IsIn(ALLOWED_MATERIAL_MIME_TYPES)
  mimeType: string;

  @ApiPropertyOptional({
    description: 'File size in bytes',
    example: 2450120,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(52428800)
  fileSize?: number;
}
