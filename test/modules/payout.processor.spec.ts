import { jest } from '@jest/globals';
import type { Job } from 'bullmq';
import {
  PayoutProcessor,
  type PaymentWebhookJobPayload,
} from '../../src/jobs/payout.processor.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { LearnerService } from '../../src/modules/learner/learner.service.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';
import { stripeClient } from '../../src/common/clients/stripe.client.js';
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

describe('PayoutProcessor — Stripe Payment Verification & Enrolment', () => {
  let processor: PayoutProcessor;

  const mockTxFindUnique = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockEnrollInCourse =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const makeJob = (
    data: PaymentWebhookJobPayload,
  ): Job<PaymentWebhookJobPayload, unknown, string> =>
    ({
      id: 'stripe-job-1',
      name: JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK,
      data,
    }) as unknown as Job<PaymentWebhookJobPayload, unknown, string>;

  const makeSession = (overrides: Record<string, unknown> = {}) =>
    ({
      id: 'cs_test_123',
      status: 'complete',
      payment_status: 'paid',
      client_reference_id: 'stripe_ref_123',
      currency: 'usd',
      amount_total: 25000,
      metadata: {
        transactionReference: 'stripe_ref_123',
        learnerId: 'learner-1',
        courseId: 'course-1',
      },
      ...overrides,
    }) as unknown as Awaited<
      ReturnType<typeof stripeClient.retrieveCheckoutSession>
    >;

  beforeEach(() => {
    jest.clearAllMocks();

    processor = new PayoutProcessor(
      {
        transaction: {
          findUnique: mockTxFindUnique,
          update: mockTxUpdate,
        },
      } as unknown as PrismaService,
      {
        enrollInCourse: mockEnrollInCourse,
      } as unknown as LearnerService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retrieves and verifies a paid Stripe session, marks the transaction SUCCESS, and enrolls the learner', async () => {
    const sessionSpy = jest
      .spyOn(stripeClient, 'retrieveCheckoutSession')
      .mockResolvedValueOnce(makeSession());

    mockTxFindUnique.mockResolvedValueOnce({
      id: 'tx-1',
      learnerId: 'learner-1',
      courseId: 'course-1',
      amount: 250,
      paymentProvider: 'STRIPE',
      providerRef: 'stripe_ref_123',
      status: 'PENDING',
    });

    mockTxUpdate.mockResolvedValueOnce({
      id: 'tx-1',
      status: 'SUCCESS',
    });
    mockEnrollInCourse.mockResolvedValueOnce({ message: 'Enrolled' });

    const result = await processor.process(
      makeJob({
        provider: 'stripe',
        event: 'checkout.session.completed',
        data: { id: 'cs_test_123' },
        reference: 'cs_test_123',
      }),
    );

    expect(sessionSpy).toHaveBeenCalledWith('cs_test_123');
    expect(mockTxFindUnique).toHaveBeenCalledWith({
      where: { providerRef: 'stripe_ref_123' },
    });
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { providerRef: 'stripe_ref_123' },
      data: { status: 'SUCCESS' },
    });
    expect(mockEnrollInCourse).toHaveBeenCalledWith('learner-1', 'course-1');
    expect(result).toMatchObject({
      processed: true,
      provider: 'stripe',
      event: 'checkout.session.completed',
      reference: 'stripe_ref_123',
      sessionId: 'cs_test_123',
    });
  });

  it('does not update a transaction or enroll when the Stripe session is not paid', async () => {
    jest.spyOn(stripeClient, 'retrieveCheckoutSession').mockResolvedValueOnce(
      makeSession({
        payment_status: 'unpaid',
      }),
    );

    const result = await processor.process(
      makeJob({
        provider: 'stripe',
        event: 'checkout.session.completed',
        data: { id: 'cs_test_123' },
        reference: 'cs_test_123',
      }),
    );

    expect(result).toMatchObject({
      processed: true,
      ignored: true,
      sessionId: 'cs_test_123',
    });
    expect(mockTxFindUnique).not.toHaveBeenCalled();
    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockEnrollInCourse).not.toHaveBeenCalled();
  });

  it('rejects a Stripe session whose amount does not match the transaction', async () => {
    jest.spyOn(stripeClient, 'retrieveCheckoutSession').mockResolvedValueOnce(
      makeSession({
        amount_total: 10000,
      }),
    );

    mockTxFindUnique.mockResolvedValueOnce({
      id: 'tx-1',
      learnerId: 'learner-1',
      courseId: 'course-1',
      amount: 250,
      paymentProvider: 'STRIPE',
      providerRef: 'stripe_ref_123',
      status: 'PENDING',
    });

    await expect(
      processor.process(
        makeJob({
          provider: 'stripe',
          event: 'checkout.session.completed',
          data: { id: 'cs_test_123' },
          reference: 'cs_test_123',
        }),
      ),
    ).rejects.toThrow('Stripe payment amount or currency does not match');

    expect(mockTxUpdate).not.toHaveBeenCalled();
    expect(mockEnrollInCourse).not.toHaveBeenCalled();
  });
});
