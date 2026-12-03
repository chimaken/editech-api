import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  Min,
  IsBoolean,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateSectionDto {
  @ApiProperty({ example: 'Module 1: Foundations of Product Thinking' })
  @IsString()
  @IsNotEmpty()
  title: string;

  @ApiPropertyOptional({ example: 1 })
  @IsInt()
  @Min(1)
  @IsOptional()
  position?: number;

  @ApiPropertyOptional({
    description:
      'Set true when saving an unreviewed AI-generated section (marks it "AI-Generated — Pending Review")',
    default: false,
  })
  @IsBoolean()
  @IsOptional()
  aiGenerated?: boolean;
}
