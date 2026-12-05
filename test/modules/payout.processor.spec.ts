import { jest } from '@jest/globals';
import type { Job } from 'bullmq';
import {
  PayoutProcessor,
  type PaymentWebhookJobPayload,
} from '../../src/jobs/payout.processor.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { LearnerService } from '../../src/modules/learner/learner.service.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';
import { JOB_NAMES } from '../../src/modules/queue/queue.constants.js';

describe('PayoutProcessor — Paystack Webhook Verification & Enrolment', () => {
  let processor: PayoutProcessor;

  const mockTxFindUnique = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrollInCourse =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const makeJob = (
    name: string,
    data: PaymentWebhookJobPayload,
  ): Job<PaymentWebhookJobPayload, unknown, string> =>
    ({
      id: 'job-1',
      name,
      data,
    }) as unknown as Job<PaymentWebhookJobPayload, unknown, string>;

  beforeEach(() => {
    jest.clearAllMocks();

    const mockPrisma = {
      transaction: {
        findUnique: mockTxFindUnique,
        update: mockTxUpdate,
      },
    } as unknown as PrismaService;

    const mockLearnerService = {
      enrollInCourse: mockEnrollInCourse,
    } as unknown as LearnerService;

    processor = new PayoutProcessor(mockPrisma, mockLearnerService);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('verifies charge.success directly with Paystack, marks transaction SUCCESS, and enrolls learner', async () => {
    mockTxFindUnique.mockResolvedValueOnce({
      id: 'tx-1',
      learnerId: 'learner-1',
      courseId: 'course-1',
      amount: 25000,
      paymentProvider: 'PAYSTACK',
      providerRef: 'cd_ref_123',
      status: 'PENDING',
    });

    const verifySpy = jest
      .spyOn(paystackClient, 'verifyTransaction')
      .mockResolvedValueOnce({
        status: 'success',
        reference: 'cd_ref_123',
        amount: 2500000,
        currency: 'NGN',
      });

    mockTxUpdate.mockResolvedValueOnce({ id: 'tx-1', status: 'SUCCESS' });
    mockEnrollInCourse.mockResolvedValueOnce({ message: 'Enrolled' });

    const result = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
        provider: 'paystack',
        event: 'charge.success',
        data: { reference: 'cd_ref_123' },
        reference: 'cd_ref_123',
      }),
    );

    expect(verifySpy).toHaveBeenCalledWith('cd_ref_123');
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { providerRef: 'cd_ref_123' },
      data: { status: 'SUCCESS' },
    });
    expect(mockEnrollInCourse).toHaveBeenCalledWith('learner-1', 'course-1');
    expect(result).toMatchObject({
      processed: true,
      provider: 'paystack',
      event: 'charge.success',
      reference: 'cd_ref_123',
    });
  });

  it('rejects tampered/mismatched Paystack verification amount without updating DB or enrolling', async () => {
    mockTxFindUnique.mockResolvedValueOnce({
      id: 'tx-1',
      learnerId: 'learner-1',
      courseId: 'course-1',
      amount: 25000,
      paymentProvider: 'PAYSTACK',
      providerRef: 'cd_ref_123',
      status: 'PENDING',
    });

    jest.spyOn(paystackClient, 'verifyTransaction').mockResolvedValueOnce({
      status: 'success',
      reference: 'cd_ref_123',
      amount: 100000, // 1,000 NGN instead of 25,000 NGN
      currency: 'NGN',
    });

    await expect(
      processor.process(
        makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
          provider: 'paystack',
          event: 'charge.success',
          data: { reference: 'cd_ref_123' },
          reference: 'cd_ref_123',
        }),
      ),
    ).rejects.toThrow('Paystack verification failed');

    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockEnrollInCourse).not.toHaveBeenCalled();
  });

  it('throws when transaction reference is missing or unknown in database', async () => {
    await expect(
      processor.process(
        makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
          provider: 'paystack',
          event: 'charge.success',
          data: {},
        }),
      ),
    ).rejects.toThrow('missing its transaction reference');

    mockTxFindUnique.mockResolvedValueOnce(null);
    await expect(
      processor.process(
        makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
          provider: 'paystack',
          event: 'charge.success',
          data: { reference: 'unknown_ref' },
          reference: 'unknown_ref',
        }),
      ),
    ).rejects.toThrow('Paystack transaction not found');
  });

  it('ignores non-charge.success Paystack events without querying Paystack or DB', async () => {
    const verifySpy = jest.spyOn(paystackClient, 'verifyTransaction');

    const res = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
        provider: 'paystack',
        event: 'charge.dispute.create',
        data: { reference: 'cd_ref_123' },
        reference: 'cd_ref_123',
      }),
    );

    expect(res).toEqual({
      processed: true,
      ignored: true,
      event: 'charge.dispute.create',
    });
    expect(mockTxFindUnique).not.toHaveBeenCalled();
    expect(verifySpy).not.toHaveBeenCalled();
  });
});
