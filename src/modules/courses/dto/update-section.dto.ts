import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  IsBoolean,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateSectionDto {
  @ApiPropertyOptional({
    example: 'Module 1: Core Product Thinking in Nigeria',
    description:
      'Updated section title (editing inline automatically clears any pending AI review label)',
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

  @ApiPropertyOptional({
    description:
      'Set true to approve an AI-generated section as-is without modifying its text',
    example: true,
  })
  @IsBoolean()
  @IsOptional()
  approveAi?: boolean;
}
