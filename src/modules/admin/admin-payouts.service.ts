import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PayoutStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { JOB_NAMES, QUEUE_NAMES } from '../queue/queue.constants.js';
import { paystackClient } from '../../common/clients/paystack.client.js';
import type { PaymentQueueJobPayload } from '../../jobs/payout.processor.js';
import type { AdminPayoutsQueryDto } from './dto/admin-payouts-query.dto.js';

@Injectable()
export class AdminPayoutsService {
  private readonly logger = new Logger(AdminPayoutsService.name);

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(QUEUE_NAMES.PAYMENTS)
    private readonly paymentsQueue: Queue<PaymentQueueJobPayload>,
  ) {}

  private formatFullName(firstName: string, lastName: string): string {
    return `${firstName} ${lastName}`.trim() || 'Unknown';
  }

  /**
   * GET /api/v1/admin/payouts (SCRUM-57)
   * Lists instructor withdrawal requests with status counts and pagination.
   */
  async listPayouts(query: AdminPayoutsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const statusFilter = query.status ?? 'PENDING';
    const term = query.search?.trim();

    const where: Prisma.PayoutWhereInput = {
      ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
      ...(term
        ? {
            OR: [
              { paystackTransferCode: { contains: term, mode: 'insensitive' } },
              {
                instructor: {
                  user: {
                    OR: [
                      { firstName: { contains: term, mode: 'insensitive' } },
                      { lastName: { contains: term, mode: 'insensitive' } },
                      { email: { contains: term, mode: 'insensitive' } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };

    const [statusGroups, total, payouts] = await Promise.all([
      this.prisma.payout.groupBy({
        by: ['status'],
        _count: { id: true },
      }),
      this.prisma.payout.count({ where }),
      this.prisma.payout.findMany({
        where,
        skip,
        take: limit,
        orderBy: { requestedAt: 'desc' },
        include: {
          instructor: {
            select: {
              id: true,
              userId: true,
              paystackRecipientCode: true,
              user: {
                select: {
                  firstName: true,
                  lastName: true,
                  email: true,
                },
              },
            },
          },
        },
      }),
    ]);

    const counts = {
      pending: 0,
      processing: 0,
      paid: 0,
      failed: 0,
      total: 0,
    };

    for (const g of statusGroups) {
      counts.total += g._count.id;
      if (g.status === PayoutStatus.PENDING) counts.pending = g._count.id;
      else if (g.status === PayoutStatus.PROCESSING)
        counts.processing = g._count.id;
      else if (g.status === PayoutStatus.PAID) counts.paid = g._count.id;
      else if (g.status === PayoutStatus.FAILED) counts.failed = g._count.id;
    }

    return {
      counts,
      items: payouts.map((p) => ({
        id: p.id,
        amount: Number(p.amount),
        status: p.status,
        paystackTransferCode: p.paystackTransferCode,
        requestedAt: p.requestedAt,
        paidAt: p.paidAt,
        instructor: {
          id: p.instructor.id,
          userId: p.instructor.userId,
          name: this.formatFullName(
            p.instructor.user.firstName,
            p.instructor.user.lastName,
          ),
          email: p.instructor.user.email,
          hasLinkedBankAccount: Boolean(p.instructor.paystackRecipientCode),
        },
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * PATCH /api/v1/admin/payouts/:id/approve (SCRUM-57)
   * Atomically claims a PENDING payout -> PROCESSING and enqueues a BullMQ transfer job.
   */
  async approvePayout(payoutId: string) {
    const payout = await this.prisma.payout.findUnique({
      where: { id: payoutId },
      include: {
        instructor: {
          select: { id: true, paystackRecipientCode: true },
        },
      },
    });

    if (!payout) {
      throw new NotFoundException({
        code: 'PAYOUT_NOT_FOUND',
        message: `Payout '${payoutId}' not found`,
      });
    }

    if (!payout.instructor.paystackRecipientCode) {
      throw new UnprocessableEntityException({
        code: 'BANK_ACCOUNT_NOT_LINKED',
        message:
          'Instructor does not have a linked Paystack bank account recipient.',
      });
    }

    if (!paystackClient.isConfigured()) {
      throw new ServiceUnavailableException({
        code: 'PAYSTACK_NOT_CONFIGURED',
        message: 'Paystack transfer service is not configured on this server.',
      });
    }

    const claimed = await this.prisma.payout.updateMany({
      where: { id: payout.id, status: PayoutStatus.PENDING },
      data: { status: PayoutStatus.PROCESSING },
    });

    if (claimed.count === 0) {
      throw new ConflictException({
        code: 'PAYOUT_NOT_PENDING',
        message: 'Only PENDING payout requests can be approved.',
      });
    }

    try {
      const job = await this.paymentsQueue.add(
        JOB_NAMES.PAYMENTS.PROCESS_PAYOUT,
        { payoutId: payout.id },
        {
          jobId: `payout_${payout.id}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      );

      this.logger.log(
        `Admin approved payout ${payout.id} (${Number(payout.amount)} NGN); enqueued job ${job.id}`,
      );

      return {
        id: payout.id,
        amount: Number(payout.amount),
        status: PayoutStatus.PROCESSING,
        jobId: job.id ? String(job.id) : null,
        message: 'Payout approved and queued for Paystack transfer',
      };
    } catch (err) {
      // Roll back cleanly to PENDING if Redis/BullMQ is unavailable
      await this.prisma.payout.updateMany({
        where: { id: payout.id, status: PayoutStatus.PROCESSING },
        data: { status: PayoutStatus.PENDING },
      });

      this.logger.error(
        `Failed to enqueue payout ${payout.id}: ${err instanceof Error ? err.message : String(err)}`,
      );

      throw new ServiceUnavailableException({
        code: 'PAYOUT_QUEUE_UNAVAILABLE',
        message:
          'Unable to queue Paystack transfer right now. Payout returned to PENDING.',
      });
    }
  }

  /**
   * PATCH /api/v1/admin/payouts/:id/reject (SCRUM-57)
   * Transitions a PENDING payout to FAILED, immediately releasing reserved funds.
   */
  async rejectPayout(payoutId: string, reason?: string) {
    const payout = await this.prisma.payout.findUnique({
      where: { id: payoutId },
    });

    if (!payout) {
      throw new NotFoundException({
        code: 'PAYOUT_NOT_FOUND',
        message: `Payout '${payoutId}' not found`,
      });
    }

    const updated = await this.prisma.payout.updateMany({
      where: { id: payout.id, status: PayoutStatus.PENDING },
      data: { status: PayoutStatus.FAILED },
    });

    if (updated.count === 0) {
      throw new ConflictException({
        code: 'PAYOUT_NOT_PENDING',
        message: 'Only PENDING payout requests can be rejected.',
      });
    }

    this.logger.log(
      `Admin rejected payout ${payout.id}${reason ? ` (reason: ${reason})` : ''}`,
    );

    return {
      id: payout.id,
      amount: Number(payout.amount),
      status: PayoutStatus.FAILED,
      reason: reason?.trim() || null,
      message: 'Payout rejected and balance released',
    };
  }
}
