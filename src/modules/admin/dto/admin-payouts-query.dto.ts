import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const ADMIN_PAYOUT_STATUS_FILTERS = [
  'PENDING',
  'PROCESSING',
  'PAID',
  'FAILED',
  'ALL',
] as const;

export type AdminPayoutStatusFilter =
  (typeof ADMIN_PAYOUT_STATUS_FILTERS)[number];

export class AdminPayoutsQueryDto {
  @ApiPropertyOptional({
    enum: ADMIN_PAYOUT_STATUS_FILTERS,
    default: 'PENDING',
    description: 'Filter payout requests by status (default PENDING)',
  })
  @IsOptional()
  @IsIn(ADMIN_PAYOUT_STATUS_FILTERS)
  status?: AdminPayoutStatusFilter = 'PENDING';

  @ApiPropertyOptional({
    description: 'Search by instructor name, email, or Paystack transfer code',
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
