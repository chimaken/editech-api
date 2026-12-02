import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  IsEnum,
  MinLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { CourseLevel } from '@prisma/client';
import { z } from 'zod';

export class GenerateQuizDto {
  @ApiPropertyOptional({
    description: 'Lesson UUID to load lesson title and content from database',
    example: '018f3a72-8812-7000-8000-000000000010',
  })
  @IsOptional()
  @IsString()
  lessonId?: string;

  @ApiPropertyOptional({
    description:
      'Optional lesson title (required if lessonId is not provided, or overrides DB title)',
    example: '1.2 Design System Principles & Semantic Color Tokens',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  lessonTitle?: string;

  @ApiPropertyOptional({
    description:
      'Lesson text, transcript, or notes used to generate lesson-specific questions (supplements or overrides DB lesson content)',
    example:
      'Semantic color tokens decouple raw hex palette values from UI intent such as surface-primary, text-muted, and border-danger...',
  })
  @IsOptional()
  @IsString()
  @MinLength(20)
  lessonContent?: string;

  @ApiPropertyOptional({
    description: 'Number of multiple-choice questions to generate (5 to 10)',
    minimum: 5,
    maximum: 10,
    default: 5,
    example: 7,
  })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(10)
  questionCount?: number = 5;

  @ApiPropertyOptional({
    enum: CourseLevel,
    description: 'Target question difficulty level',
    example: CourseLevel.INTERMEDIATE,
  })
  @IsOptional()
  @IsEnum(CourseLevel)
  difficulty?: CourseLevel;
}

export const GeneratedQuizQuestionSchema = z.object({
  questionText: z
    .string()
    .min(10)
    .describe('Clear multiple-choice question grounded in the lesson content'),
  options: z
    .array(z.string().min(1))
    .length(4)
    .describe('Exactly 4 distinct, plausible answer options'),
  correctOptionIndex: z
    .number()
    .int()
    .min(0)
    .max(3)
    .describe('Zero-based index (0-3) of the single correct option'),
  explanation: z
    .string()
    .min(10)
    .describe(
      'Clear explanation of why the correct option is right and why key distractors are wrong',
    ),
});

export const GeneratedQuizSchema = z.object({
  title: z
    .string()
    .min(3)
    .describe('Short descriptive title for the generated lesson quiz'),
  questions: z
    .array(GeneratedQuizQuestionSchema)
    .min(5)
    .max(10)
    .describe('5 to 10 lesson-grounded multiple-choice questions'),
});

export type GeneratedQuiz = z.infer<typeof GeneratedQuizSchema>;
export type GeneratedQuizQuestion = z.infer<typeof GeneratedQuizQuestionSchema>;
