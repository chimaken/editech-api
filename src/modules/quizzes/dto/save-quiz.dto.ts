import {
  IsString,
  IsNotEmpty,
  IsOptional,
  IsInt,
  IsBoolean,
  Min,
  Max,
  IsArray,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class QuizQuestionInputDto {
  @ApiProperty({
    description: 'The multiple-choice question prompt',
    example:
      'Why should semantic color tokens be separated from raw hex values?',
  })
  @IsString()
  @IsNotEmpty()
  questionText: string;

  @ApiProperty({
    description: 'Answer choices (2 to 5 options)',
    example: [
      'To decouple UI intent from theme palettes',
      'To increase CSS bundle size',
      'To disable dark mode support',
      'To avoid using Figma styles',
    ],
    type: [String],
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  options: string[];

  @ApiProperty({
    description: 'Zero-based index of the correct answer in options',
    minimum: 0,
    maximum: 4,
    example: 0,
  })
  @IsInt()
  @Min(0)
  @Max(4)
  correctOptionIndex: number;

  @ApiPropertyOptional({
    description: 'Explanation shown after answering',
    example:
      'Semantic tokens map roles like surface-primary to theme-specific palette values so themes can switch cleanly.',
  })
  @IsOptional()
  @IsString()
  explanation?: string;

  @ApiPropertyOptional({
    description: 'Optional display order (1-based)',
    example: 1,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  position?: number;
}

export class SaveLessonQuizDto {
  @ApiPropertyOptional({
    description: 'Quiz title',
    example: 'Design Tokens Knowledge Check',
  })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({
    description: 'Minimum percentage score required to pass (1-100)',
    minimum: 1,
    maximum: 100,
    default: 70,
    example: 70,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  passMark?: number = 70;

  @ApiProperty({
    description: 'Approved quiz questions to persist for this lesson',
    type: [QuizQuestionInputDto],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => QuizQuestionInputDto)
  questions: QuizQuestionInputDto[];

  @ApiPropertyOptional({
    description:
      'Set true only when saving unreviewed AI-generated questions as a draft pending review (defaults to false, marking saved quiz as reviewed/approved)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  aiPendingReview?: boolean;
}
