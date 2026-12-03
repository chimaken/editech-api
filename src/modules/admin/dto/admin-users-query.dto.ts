import {
  IsEnum,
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
import { Role } from '@prisma/client';

export const ADMIN_USER_STATUS_FILTERS = [
  'ACTIVE',
  'SUSPENDED',
  'PENDING',
] as const;

export type AdminUserStatusFilter = (typeof ADMIN_USER_STATUS_FILTERS)[number];

export const ADMIN_MUTABLE_USER_STATUSES = ['ACTIVE', 'SUSPENDED'] as const;

export type AdminMutableUserStatus =
  (typeof ADMIN_MUTABLE_USER_STATUSES)[number];

export class AdminUsersQueryDto {
  @ApiPropertyOptional({
    enum: Role,
    description: 'Filter users by role',
  })
  @IsOptional()
  @IsEnum(Role)
  role?: Role;

  @ApiPropertyOptional({
    enum: ADMIN_USER_STATUS_FILTERS,
    description:
      'Filter by status (PENDING includes instructors awaiting approval)',
  })
  @IsOptional()
  @IsIn(ADMIN_USER_STATUS_FILTERS)
  status?: AdminUserStatusFilter;

  @ApiPropertyOptional({
    description: 'Case-insensitive search by first name, last name, or email',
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

export class UpdateUserStatusDto {
  @ApiProperty({
    enum: ADMIN_MUTABLE_USER_STATUSES,
    description: 'Target account status (ACTIVE or SUSPENDED)',
    example: 'SUSPENDED',
  })
  @IsIn(ADMIN_MUTABLE_USER_STATUSES)
  status!: AdminMutableUserStatus;
}
