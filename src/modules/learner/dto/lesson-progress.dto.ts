import { IsInt, Min } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateLessonProgressDto {
  @ApiProperty({
    description: 'Current playback position in seconds',
    minimum: 0,
    example: 185,
  })
  @IsInt()
  @Min(0)
  watchTime: number;
}
