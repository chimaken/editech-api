import {
  IsArray,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class QuizAnswerInputDto {
  @ApiProperty({
    description: 'QuizQuestion UUID being answered',
    example: '018f3a72-8812-7000-8000-000000000050',
  })
  @IsString()
  @IsNotEmpty()
  questionId: string;

  @ApiProperty({
    description: 'Zero-based index of the option selected by the learner',
    minimum: 0,
    maximum: 4,
    example: 0,
  })
  @IsInt()
  @Min(0)
  @Max(4)
  selectedOptionIndex: number;
}

export class SubmitQuizAttemptDto {
  @ApiProperty({
    description: 'List of learner answers for the quiz questions',
    type: [QuizAnswerInputDto],
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => QuizAnswerInputDto)
  answers: QuizAnswerInputDto[];
}
