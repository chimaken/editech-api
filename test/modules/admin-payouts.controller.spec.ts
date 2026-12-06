import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PayoutStatus } from '@prisma/client';
import { AdminPayoutsController } from '../../src/modules/admin/admin-payouts.controller.js';
import { AdminPayoutsService } from '../../src/modules/admin/admin-payouts.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import {
  JOB_NAMES,
  QUEUE_NAMES,
} from '../../src/modules/queue/queue.constants.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';

describe('AdminPayoutsController (SCRUM-57)', () => {
  let controller: AdminPayoutsController;

  const mockPayoutGroupBy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockPayoutFindMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQueueAdd = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminPayoutsController],
      providers: [
        AdminPayoutsService,
        {
          provide: PrismaService,
          useValue: {
            payout: {
              groupBy: mockPayoutGroupBy,
              count: mockPayoutCount,
              findMany: mockPayoutFindMany,
              findUnique: mockPayoutFindUnique,
              updateMany: mockPayoutUpdateMany,
            },
          },
        },
        {
          provide: getQueueToken(QUEUE_NAMES.PAYMENTS),
          useValue: {
            add: mockQueueAdd,
          },
        },
      ],
    }).compile();

    controller = module.get<AdminPayoutsController>(AdminPayoutsController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists pending payouts with status counts and instructor metadata', async () => {
    mockPayoutGroupBy.mockResolvedValueOnce([
      { status: PayoutStatus.PENDING, _count: { id: 2 } },
      { status: PayoutStatus.PAID, _count: { id: 5 } },
    ]);
    mockPayoutCount.mockResolvedValueOnce(1);
    mockPayoutFindMany.mockResolvedValueOnce([
      {
        id: 'payout-1',
        amount: 50000,
        status: PayoutStatus.PENDING,
        paystackTransferCode: null,
        requestedAt: new Date('2026-12-06T01:00:00.000Z'),
        paidAt: null,
        instructor: {
          id: 'inst-1',
          userId: 'user-1',
          paystackRecipientCode: 'RCP_123',
          user: {
            firstName: 'Chidi',
            lastName: 'Eze',
            email: 'chidi@createch.ng',
          },
        },
      },
    ]);

    const res = await controller.listPayouts({ status: 'PENDING' });

    expect(res.counts).toEqual({
      pending: 2,
      processing: 0,
      paid: 5,
      failed: 0,
      total: 7,
    });
    expect(res.items[0]?.instructor).toEqual({
      id: 'inst-1',
      userId: 'user-1',
      name: 'Chidi Eze',
      email: 'chidi@createch.ng',
      hasLinkedBankAccount: true,
    });
  });

  it('atomically approves a PENDING payout and enqueues PROCESS_PAYOUT job', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PENDING,
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_123' },
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    mockPayoutUpdateMany.mockResolvedValueOnce({ count: 1 });
    mockQueueAdd.mockResolvedValueOnce({ id: 'job-42' });

    const res = await controller.approvePayout('payout-1');

    expect(res.status).toBe(PayoutStatus.PROCESSING);
    expect(res.jobId).toBe('job-42');
    expect(mockQueueAdd).toHaveBeenCalledWith(
      JOB_NAMES.PAYMENTS.PROCESS_PAYOUT,
      { payoutId: 'payout-1' },
      {
        jobId: 'payout_payout-1',
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );
  });

  it('rolls payout back to PENDING when BullMQ enqueue fails', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PENDING,
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_123' },
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    mockPayoutUpdateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 });
    mockQueueAdd.mockRejectedValueOnce(new Error('Redis quota exceeded'));

    await expect(controller.approvePayout('payout-1')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(mockPayoutUpdateMany).toHaveBeenLastCalledWith({
      where: { id: 'payout-1', status: PayoutStatus.PROCESSING },
      data: { status: PayoutStatus.PENDING },
    });
  });

  it('blocks double-approval, missing recipient, and missing payout', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce(null);
    await expect(controller.approvePayout('missing')).rejects.toThrow(
      NotFoundException,
    );

    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-no-bank',
      amount: 20000,
      status: PayoutStatus.PENDING,
      instructor: { id: 'inst-1', paystackRecipientCode: null },
    });
    await expect(controller.approvePayout('payout-no-bank')).rejects.toThrow(
      UnprocessableEntityException,
    );

    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-race',
      amount: 20000,
      status: PayoutStatus.PROCESSING,
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_1' },
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    mockPayoutUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(controller.approvePayout('payout-race')).rejects.toThrow(
      ConflictException,
    );
  });

  it('rejects a PENDING payout by setting FAILED (releasing reserved balance)', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PENDING,
    });
    mockPayoutUpdateMany.mockResolvedValueOnce({ count: 1 });

    const res = await controller.rejectPayout('payout-1', {
      reason: 'Bank name mismatch',
    });

    expect(res.status).toBe(PayoutStatus.FAILED);
    expect(res.reason).toBe('Bank name mismatch');
  });
});
