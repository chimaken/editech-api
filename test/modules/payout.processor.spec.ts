import { jest } from '@jest/globals';
import type { Job } from 'bullmq';
import { PayoutStatus } from '@prisma/client';
import {
  PayoutProcessor,
  type PaymentQueueJobPayload,
} from '../../src/jobs/payout.processor.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { LearnerService } from '../../src/modules/learner/learner.service.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';
import { JOB_NAMES } from '../../src/modules/queue/queue.constants.js';

describe('PayoutProcessor — Paystack Checkout Webhooks & Instructor Transfers', () => {
  let processor: PayoutProcessor;

  const mockTxFindUnique = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutFindFirst =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrollInCourse =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const makeJob = (
    name: string,
    data: PaymentQueueJobPayload,
  ): Job<PaymentQueueJobPayload, unknown, string> =>
    ({
      id: 'job-1',
      name,
      data,
    }) as unknown as Job<PaymentQueueJobPayload, unknown, string>;

  beforeEach(() => {
    jest.clearAllMocks();

    const mockPrisma = {
      transaction: {
        findUnique: mockTxFindUnique,
        update: mockTxUpdate,
      },
      payout: {
        findUnique: mockPayoutFindUnique,
        findFirst: mockPayoutFindFirst,
        update: mockPayoutUpdate,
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
      amount: 100000,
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

  it('ignores non-charge/non-transfer Paystack events without querying Paystack or DB', async () => {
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

  it('dispatches a Paystack transfer in kobo on PROCESS_PAYOUT and saves transfer_code', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PROCESSING,
      paystackTransferCode: null,
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_abc123' },
    });

    const transferSpy = jest
      .spyOn(paystackClient, 'initiateTransfer')
      .mockResolvedValueOnce({
        transfer_code: 'TRF_999',
        reference: 'payout_payout-1',
        amount: 5000000,
        currency: 'NGN',
        status: 'pending',
      });
    mockPayoutUpdate.mockResolvedValueOnce({});

    const res = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_PAYOUT, { payoutId: 'payout-1' }),
    );

    expect(transferSpy).toHaveBeenCalledWith({
      amount: 5000000,
      recipient: 'RCP_abc123',
      reference: 'payout_payout-1',
      reason: 'Createch instructor payout',
    });
    expect(mockPayoutUpdate).toHaveBeenCalledWith({
      where: { id: 'payout-1' },
      data: { paystackTransferCode: 'TRF_999' },
    });
    expect(res).toEqual({
      processed: true,
      payoutId: 'payout-1',
      transferCode: 'TRF_999',
      status: PayoutStatus.PROCESSING,
    });
  });

  it('skips duplicate PROCESS_PAYOUT jobs when transfer_code already exists and marks FAILED on Paystack rejection', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-dup',
      amount: 50000,
      status: PayoutStatus.PROCESSING,
      paystackTransferCode: 'TRF_existing',
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_abc123' },
    });
    const transferSpy = jest.spyOn(paystackClient, 'initiateTransfer');

    const skipped = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_PAYOUT, { payoutId: 'payout-dup' }),
    );
    expect(skipped).toMatchObject({ skipped: true, payoutId: 'payout-dup' });
    expect(transferSpy).not.toHaveBeenCalled();

    // Rejection flips status to FAILED to release reserved balance
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-fail',
      amount: 50000,
      status: PayoutStatus.PROCESSING,
      paystackTransferCode: null,
      instructor: { id: 'inst-1', paystackRecipientCode: 'RCP_abc123' },
    });
    transferSpy.mockRejectedValueOnce(
      new Error('Insufficient Paystack balance'),
    );
    mockPayoutUpdate.mockResolvedValueOnce({});

    const failed = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_PAYOUT, { payoutId: 'payout-fail' }),
    );
    expect(failed).toMatchObject({
      failed: true,
      payoutId: 'payout-fail',
      status: PayoutStatus.FAILED,
    });
    expect(mockPayoutUpdate).toHaveBeenCalledWith({
      where: { id: 'payout-fail' },
      data: { status: PayoutStatus.FAILED },
    });
  });

  it('settles transfer.success to PAID and transfer.failed to FAILED after Paystack verification', async () => {
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PROCESSING,
      paystackTransferCode: 'TRF_999',
      paidAt: null,
    });
    jest.spyOn(paystackClient, 'verifyTransfer').mockResolvedValueOnce({
      status: 'success',
      reference: 'payout_payout-1',
      transfer_code: 'TRF_999',
      amount: 5000000,
      currency: 'NGN',
    });
    mockPayoutUpdate.mockResolvedValueOnce({});

    const paidRes = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
        provider: 'paystack',
        event: 'transfer.success',
        data: { reference: 'payout_payout-1', transfer_code: 'TRF_999' },
        reference: 'payout_payout-1',
      }),
    );

    expect(paidRes).toMatchObject({
      processed: true,
      payoutId: 'payout-1',
      status: PayoutStatus.PAID,
    });
    const paidUpdate = mockPayoutUpdate.mock.calls[0]?.[0] as {
      data: { status: PayoutStatus; paidAt: Date };
    };
    expect(paidUpdate.data.status).toBe(PayoutStatus.PAID);
    expect(paidUpdate.data.paidAt).toBeInstanceOf(Date);

    // transfer.failed releases funds
    mockPayoutFindUnique.mockResolvedValueOnce({
      id: 'payout-2',
      amount: 20000,
      status: PayoutStatus.PROCESSING,
      paystackTransferCode: 'TRF_888',
      paidAt: null,
    });
    jest.spyOn(paystackClient, 'verifyTransfer').mockResolvedValueOnce({
      status: 'failed',
      reference: 'payout_payout-2',
      transfer_code: 'TRF_888',
      amount: 2000000,
      currency: 'NGN',
    });
    mockPayoutUpdate.mockResolvedValueOnce({});

    const failedRes = await processor.process(
      makeJob(JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK, {
        provider: 'paystack',
        event: 'transfer.failed',
        data: { reference: 'payout_payout-2', transfer_code: 'TRF_888' },
        reference: 'payout_payout-2',
      }),
    );

    expect(failedRes).toMatchObject({
      processed: true,
      payoutId: 'payout-2',
      status: PayoutStatus.FAILED,
    });
  });
});
