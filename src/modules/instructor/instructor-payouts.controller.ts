import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { InstructorPayoutsService } from './instructor-payouts.service.js';
import {
  LinkBankAccountDto,
  RequestWithdrawalDto,
} from './dto/payout-actions.dto.js';

@ApiTags('Instructor — Payouts')
@ApiBearerAuth()
@Roles(Role.INSTRUCTOR, Role.ADMIN)
@Controller('instructor/payouts')
export class InstructorPayoutsController {
  constructor(
    private readonly instructorPayoutsService: InstructorPayoutsService,
  ) {}

  @Get('banks')
  @ApiOperation({
    summary: 'List active Nigerian banks supported by Paystack Transfers',
  })
  @ApiResponse({ status: 200, description: 'Nigerian bank list returned' })
  @ApiResponse({ status: 503, description: 'PAYSTACK_NOT_CONFIGURED' })
  listBanks() {
    return this.instructorPayoutsService.listBanks();
  }

  @Get('bank-account')
  @ApiOperation({
    summary: 'Get masked summary of the instructor linked payout bank account',
  })
  @ApiResponse({
    status: 200,
    description: 'Linked bank account summary or linked: false',
  })
  getBankAccount(@CurrentUser() user: AuthenticatedUser) {
    return this.instructorPayoutsService.getBankAccount(user.id);
  }

  @Post('bank-account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Verify a Nigerian NUBAN account with Paystack and link as Transfer Recipient',
  })
  @ApiResponse({
    status: 200,
    description: 'Bank account verified and Paystack recipient linked',
  })
  @ApiResponse({ status: 400, description: 'INVALID_BANK_ACCOUNT' })
  @ApiResponse({ status: 503, description: 'PAYSTACK_NOT_CONFIGURED' })
  linkBankAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: LinkBankAccountDto,
  ) {
    return this.instructorPayoutsService.linkBankAccount(user.id, dto);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Submit a Naira withdrawal request (minimum 10,000 NGN, reserves balance for admin review)',
  })
  @ApiResponse({ status: 201, description: 'Withdrawal request created' })
  @ApiResponse({ status: 403, description: 'INSTRUCTOR_NOT_APPROVED' })
  @ApiResponse({
    status: 422,
    description:
      'BANK_ACCOUNT_NOT_LINKED, BELOW_MINIMUM_WITHDRAWAL, or INSUFFICIENT_BALANCE',
  })
  requestWithdrawal(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RequestWithdrawalDto,
  ) {
    return this.instructorPayoutsService.requestWithdrawal(user.id, dto.amount);
  }
}
