import {
  IsNotEmpty,
  IsNumber,
  IsPositive,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';

export class LinkBankAccountDto {
  @ApiProperty({
    description: 'Nigerian bank code from GET /instructor/payouts/banks',
    example: '058',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  bankCode!: string;

  @ApiProperty({
    description: '10-digit Nigerian NUBAN account number',
    example: '0123456789',
  })
  @IsString()
  @Matches(/^\d{10}$/, {
    message: 'accountNumber must be a 10-digit Nigerian NUBAN account number',
  })
  accountNumber!: string;
}

export class RequestWithdrawalDto {
  @ApiProperty({
    description: 'Withdrawal amount in NGN (minimum 10,000 NGN)',
    example: 50000,
    minimum: 10000,
  })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  amount!: number;
}
