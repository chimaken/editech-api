import { jest } from '@jest/globals';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { PaymentsService } from '../../src/modules/payments/payments.service.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import type { PaymentWebhookJobPayload } from '../../src/jobs/payout.processor.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';
import { stripeClient } from '../../src/common/clients/stripe.client.js';
import { JOB_NAMES } from '../../src/modules/queue/queue.constants.js';

describe('PaymentsService — Paystack NGN Checkout & Webhook Queue', () => {
  let service: PaymentsService;

  const mockQueueAdd = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseFindFirst =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(() => {
    jest.clearAllMocks();

    const mockQueue = {
      add: mockQueueAdd,
    } as unknown as Queue<PaymentWebhookJobPayload>;

    const mockPrisma = {
      course: {
        findFirst: mockCourseFindFirst,
      },
      transaction: {
        create: mockTxCreate,
        update: mockTxUpdate,
      },
    } as unknown as PrismaService;

    service = new PaymentsService(mockQueue, mockPrisma);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates a PENDING transaction in NGN and initializes Paystack in kobo', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-1',
      price: 25000,
      isFree: false,
      instructorId: 'inst-1',
      enrolments: [],
    });
    mockTxCreate.mockResolvedValueOnce({ id: 'tx-1' });

    const initSpy = jest
      .spyOn(paystackClient, 'initializeTransaction')
      .mockResolvedValueOnce({
        authorization_url: 'https://checkout.paystack.com/xyz123',
        access_code: 'acc_xyz123',
        reference: 'cd_ref_123',
      });

    const result = await service.initiatePayment({
      userId: 'learner-1',
      courseId: 'course-1',
      currency: 'NGN',
      email: 'ada@editech.com',
      amount: 1, // ignored; server uses authoritative DB course.price
    });

    expect(result).toEqual({
      provider: 'paystack',
      checkoutUrl: 'https://checkout.paystack.com/xyz123',
      reference: 'cd_ref_123',
    });

    expect(mockTxCreate).toHaveBeenCalledTimes(1);
    const createdTx = mockTxCreate.mock.calls[0]?.[0] as {
      data: {
        learnerId: string;
        courseId: string;
        instructorId: string;
        amount: number;
        platformFee: number;
        instructorShare: number;
        currency: string;
        paymentProvider: string;
        providerRef: string;
        status: string;
      };
    };
    expect(createdTx.data.learnerId).toBe('learner-1');
    expect(createdTx.data.courseId).toBe('course-1');
    expect(createdTx.data.amount).toBe(25000);
    expect(createdTx.data.instructorShare).toBe(17500);
    expect(createdTx.data.platformFee).toBe(7500);
    expect(createdTx.data.currency).toBe('NGN');
    expect(createdTx.data.paymentProvider).toBe('PAYSTACK');
    expect(createdTx.data.status).toBe('PENDING');

    expect(initSpy).toHaveBeenCalledWith({
      email: 'ada@editech.com',
      amount: 2500000, // 25,000 NGN -> 2,500,000 kobo
      reference: createdTx.data.providerRef,
    });
  });

  it('marks the pending transaction FAILED and rethrows if Paystack initialization fails', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-1',
      price: 15000,
      isFree: false,
      instructorId: 'inst-1',
      enrolments: [],
    });
    mockTxCreate.mockResolvedValueOnce({ id: 'tx-1' });
    mockTxUpdate.mockResolvedValueOnce({ id: 'tx-1', status: 'FAILED' });

    jest
      .spyOn(paystackClient, 'initializeTransaction')
      .mockRejectedValueOnce(new Error('Paystack API timeout'));

    await expect(
      service.initiatePayment({
        userId: 'learner-1',
        courseId: 'course-1',
        currency: 'NGN',
        email: 'ada@editech.com',
        amount: 15000,
      }),
    ).rejects.toThrow('Paystack API timeout');

    const createdTx = mockTxCreate.mock.calls[0]?.[0] as {
      data: { providerRef: string };
    };
    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { providerRef: createdTx.data.providerRef },
      data: { status: 'FAILED' },
    });
  });

  it('throws NotFoundException when published course does not exist', async () => {
    mockCourseFindFirst.mockResolvedValueOnce(null);

    await expect(
      service.initiatePayment({
        userId: 'learner-1',
        courseId: 'missing-course',
        currency: 'NGN',
        email: 'ada@editech.com',
        amount: 10000,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it('throws ConflictException when learner is already enrolled in the course', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-1',
      price: 20000,
      isFree: false,
      instructorId: 'inst-1',
      enrolments: [{ id: 'enr-existing' }],
    });

    await expect(
      service.initiatePayment({
        userId: 'learner-1',
        courseId: 'course-1',
        currency: 'NGN',
        email: 'ada@editech.com',
        amount: 20000,
      }),
    ).rejects.toThrow(ConflictException);
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it('throws BadRequestException when course is free or zero-priced', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-free',
      price: 0,
      isFree: true,
      instructorId: 'inst-1',
      enrolments: [],
    });

    await expect(
      service.initiatePayment({
        userId: 'learner-1',
        courseId: 'course-free',
        currency: 'NGN',
        email: 'ada@editech.com',
        amount: 0,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(mockTxCreate).not.toHaveBeenCalled();
  });

  it('enqueues Paystack webhooks with retry/backoff and propagates queue failures', async () => {
    const payload: PaymentWebhookJobPayload = {
      provider: 'paystack',
      event: 'charge.success',
      data: { reference: 'cd_ref_123' },
      reference: 'cd_ref_123',
    };
    mockQueueAdd.mockResolvedValueOnce({ id: 'job-1' });

    const ack = await service.queueWebhook(payload);
    expect(ack).toEqual({ received: true, queued: true });
    expect(mockQueueAdd).toHaveBeenCalledWith(
      JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK,
      payload,
      {
        attempts: 5,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: true,
        removeOnFail: 50,
      },
    );

    mockQueueAdd.mockRejectedValueOnce(new Error('Redis down'));
    await expect(service.queueWebhook(payload)).rejects.toThrow('Redis down');
  });
});

describe('PaymentsService — Stripe USD Checkout', () => {
  let service: PaymentsService;

  const mockQueueAdd = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockCourseFindFirst =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(() => {
    jest.clearAllMocks();

    service = new PaymentsService(
      { add: mockQueueAdd } as unknown as Queue<PaymentWebhookJobPayload>,
      {
        course: { findFirst: mockCourseFindFirst },
        transaction: {
          create: mockTxCreate,
          update: mockTxUpdate,
        },
      } as unknown as PrismaService,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('creates a PENDING Stripe transaction and uses the database course price in cents', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-1',
      title: 'React Fundamentals',
      price: 250,
      isFree: false,
      instructorId: 'inst-1',
      enrolments: [],
    });
    mockTxCreate.mockResolvedValueOnce({ id: 'tx-1' });

    const checkoutSpy = jest
      .spyOn(stripeClient, 'createCheckoutSession')
      .mockResolvedValueOnce({
        id: 'cs_test_123',
        url: 'https://checkout.stripe.com/c/pay/cs_test_123',
      });

    const result = await service.initiatePayment({
      userId: 'learner-1',
      courseId: 'course-1',
      currency: 'USD',
      email: 'ada@editech.com',
      amount: 1,
    });

    expect(result).toMatchObject({
      provider: 'stripe',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_123',
      sessionId: 'cs_test_123',
    });

    const createdTx = mockTxCreate.mock.calls[0]?.[0] as {
      data: {
        learnerId: string;
        courseId: string;
        amount: number;
        currency: string;
        paymentProvider: string;
        providerRef: string;
        status: string;
      };
    };

    expect(createdTx.data).toMatchObject({
      learnerId: 'learner-1',
      courseId: 'course-1',
      amount: 250,
      currency: 'USD',
      paymentProvider: 'STRIPE',
      status: 'PENDING',
    });
    expect(createdTx.data.providerRef).toMatch(/^stripe_/);

    expect(checkoutSpy).toHaveBeenCalledWith({
      amount: 25000,
      currency: 'usd',
      courseId: 'course-1',
      courseTitle: 'React Fundamentals',
      learnerId: 'learner-1',
      email: 'ada@editech.com',
      reference: createdTx.data.providerRef,
    });
  });

  it('marks the pending Stripe transaction FAILED when Checkout Session creation fails', async () => {
    mockCourseFindFirst.mockResolvedValueOnce({
      id: 'course-1',
      title: 'React Fundamentals',
      price: 250,
      isFree: false,
      instructorId: 'inst-1',
      enrolments: [],
    });
    mockTxCreate.mockResolvedValueOnce({ id: 'tx-1' });
    mockTxUpdate.mockResolvedValueOnce({ id: 'tx-1', status: 'FAILED' });

    jest
      .spyOn(stripeClient, 'createCheckoutSession')
      .mockRejectedValueOnce(new Error('Stripe API unavailable'));

    await expect(
      service.initiatePayment({
        userId: 'learner-1',
        courseId: 'course-1',
        currency: 'USD',
        email: 'ada@editech.com',
      }),
    ).rejects.toThrow('Stripe API unavailable');

    const createdTx = mockTxCreate.mock.calls[0]?.[0] as {
      data: { providerRef: string };
    };

    expect(mockTxUpdate).toHaveBeenCalledWith({
      where: { providerRef: createdTx.data.providerRef },
      data: { status: 'FAILED' },
    });
  });
});
