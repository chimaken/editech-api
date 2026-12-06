import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Role } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator.js';
import { AdminPayoutsService } from './admin-payouts.service.js';
import { AdminPayoutsQueryDto } from './dto/admin-payouts-query.dto.js';
import { RejectReasonDto } from './dto/admin-courses-query.dto.js';

@ApiTags('Admin — Payouts')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@Controller('admin/payouts')
export class AdminPayoutsController {
  constructor(private readonly adminPayoutsService: AdminPayoutsService) {}

  @Get()
  @ApiOperation({
    summary: 'List instructor payout requests with status counts (SCRUM-57)',
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated payout requests and status counts',
  })
  listPayouts(@Query() query: AdminPayoutsQueryDto) {
    return this.adminPayoutsService.listPayouts(query);
  }

  @Patch(':id/approve')
  @ApiOperation({
    summary:
      'Approve a PENDING payout request and enqueue Paystack transfer (SCRUM-57)',
  })
  @ApiParam({ name: 'id', description: 'Payout UUID' })
  @ApiResponse({ status: 200, description: 'Payout approved and queued' })
  @ApiResponse({ status: 404, description: 'PAYOUT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'PAYOUT_NOT_PENDING' })
  @ApiResponse({ status: 422, description: 'BANK_ACCOUNT_NOT_LINKED' })
  @ApiResponse({
    status: 503,
    description: 'PAYSTACK_NOT_CONFIGURED or PAYOUT_QUEUE_UNAVAILABLE',
  })
  approvePayout(@Param('id') id: string) {
    return this.adminPayoutsService.approvePayout(id);
  }

  @Patch(':id/reject')
  @ApiOperation({
    summary:
      'Reject a PENDING payout request and release reserved funds back to instructor balance',
  })
  @ApiParam({ name: 'id', description: 'Payout UUID' })
  @ApiResponse({
    status: 200,
    description: 'Payout rejected and balance released',
  })
  @ApiResponse({ status: 404, description: 'PAYOUT_NOT_FOUND' })
  @ApiResponse({ status: 409, description: 'PAYOUT_NOT_PENDING' })
  rejectPayout(@Param('id') id: string, @Body() dto: RejectReasonDto) {
    return this.adminPayoutsService.rejectPayout(id, dto?.reason);
  }
}
