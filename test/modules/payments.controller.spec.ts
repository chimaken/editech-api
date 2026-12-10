import { jest } from '@jest/globals';
import crypto from 'crypto';
import type { Request } from 'express';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { PaymentsController } from '../../src/modules/payments/payments.controller.js';
import { PaymentsService } from '../../src/modules/payments/payments.service.js';
import { stripeClient } from '../../src/common/clients/stripe.client.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('PaymentsController', () => {
  let controller: PaymentsController;
  const prevSecret = process.env.PAYSTACK_SECRET_KEY;

  const mockInitiatePayment =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQueueWebhook = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const learnerUser: AuthenticatedUser = {
    id: 'learner-1',
    clerkId: 'clerk_learner_1',
    email: 'ada@editech.com',
    firstName: 'Ada',
    lastName: 'Obi',
    role: Role.LEARNER,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_real_paystack_secret_key';

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        {
          provide: PaymentsService,
          useValue: {
            getHealth: () => ({ status: 'ok', module: 'payments' }),
            initiatePayment: mockInitiatePayment,
            queueWebhook: mockQueueWebhook,
          },
        },
      ],
    }).compile();

    controller = module.get<PaymentsController>(PaymentsController);
  });

  afterAll(() => {
    if (prevSecret === undefined) delete process.env.PAYSTACK_SECRET_KEY;
    else process.env.PAYSTACK_SECRET_KEY = prevSecret;
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return health status', () => {
    expect(controller.getHealth()).toEqual({
      status: 'ok',
      module: 'payments',
    });
  });

  it('initiates a Paystack NGN checkout by default with authenticated user details', async () => {
    mockInitiatePayment.mockResolvedValueOnce({
      provider: 'paystack',
      checkoutUrl: 'https://checkout.paystack.com/abc',
      reference: 'cd_123_abc',
    });

    const result = await controller.initiate(learnerUser, {
      courseId: 'course-1',
      amount: 25000,
    });

    expect(mockInitiatePayment).toHaveBeenCalledWith({
      userId: 'learner-1',
      courseId: 'course-1',
      currency: 'NGN',
      email: 'ada@editech.com',
      amount: 25000,
    });
    expect(result).toEqual({
      provider: 'paystack',
      checkoutUrl: 'https://checkout.paystack.com/abc',
      reference: 'cd_123_abc',
    });
  });

  it('verifies a valid HMAC-SHA512 Paystack webhook signature and queues the event', async () => {
    const body = {
      event: 'charge.success',
      data: { reference: 'cd_123_abc', amount: 2500000, currency: 'NGN' },
    };
    const rawBody = Buffer.from(JSON.stringify(body), 'utf-8');
    const signature = crypto
      .createHmac('sha512', process.env.PAYSTACK_SECRET_KEY!)
      .update(rawBody)
      .digest('hex');

    mockQueueWebhook.mockResolvedValueOnce({ received: true, queued: true });

    const req = { body, rawBody } as unknown as Request;
    const res = await controller.handlePaystackWebhook(req, signature);

    expect(res).toEqual({ received: true, queued: true });
    expect(mockQueueWebhook).toHaveBeenCalledWith({
      provider: 'paystack',
      event: 'charge.success',
      data: body.data,
      reference: 'cd_123_abc',
    });
  });

  it('rejects a Paystack webhook with missing or forged signature', async () => {
    const body = { event: 'charge.success', data: { reference: 'cd_123' } };
    const rawBody = Buffer.from(JSON.stringify(body), 'utf-8');
    const forgedSignature = 'a'.repeat(128);
    const req = { body, rawBody } as unknown as Request;

    await expect(
      controller.handlePaystackWebhook(req, undefined),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.handlePaystackWebhook(req, 'not-a-valid-hex-sig'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.handlePaystackWebhook(req, forgedSignature),
    ).rejects.toThrow(BadRequestException);

    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });

  it('rejects Paystack webhooks when PAYSTACK_SECRET_KEY is missing or placeholder', async () => {
    process.env.PAYSTACK_SECRET_KEY = 'sk_test_placeholder_key';
    const body = { event: 'charge.success', data: { reference: 'cd_123' } };
    const req = { body } as unknown as Request;

    await expect(
      controller.handlePaystackWebhook(req, 'b'.repeat(128)),
    ).rejects.toThrow(BadRequestException);
    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });
});

describe('PaymentsController — Stripe Webhook Verification', () => {
  let controller: PaymentsController;

  const mockInitiatePayment =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockQueueWebhook = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [PaymentsController],
      providers: [
        {
          provide: PaymentsService,
          useValue: {
            getHealth: () => ({ status: 'ok', module: 'payments' }),
            initiatePayment: mockInitiatePayment,
            queueWebhook: mockQueueWebhook,
          },
        },
      ],
    }).compile();

    controller = module.get<PaymentsController>(PaymentsController);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('rejects a Stripe webhook when the signature is missing', async () => {
    const req = {
      rawBody: Buffer.from('{}'),
      body: {},
    } as unknown as Request;

    await expect(
      controller.handleStripeWebhook(req, undefined),
    ).rejects.toThrow('MISSING_STRIPE_SIGNATURE');

    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });

  it('rejects a Stripe webhook when the raw request body is unavailable', async () => {
    const req = {
      body: {},
    } as unknown as Request;

    await expect(
      controller.handleStripeWebhook(req, 't=123,v1=signature'),
    ).rejects.toThrow('STRIPE_WEBHOOK_RAW_BODY_UNAVAILABLE');

    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });

  it('rejects an invalid Stripe signature without queuing the event', async () => {
    const verifySpy = jest
      .spyOn(stripeClient, 'constructWebhookEvent')
      .mockImplementation(() => {
        throw new Error('Invalid signature');
      });

    const req = {
      rawBody: Buffer.from('{}'),
      body: {},
    } as unknown as Request;

    await expect(
      controller.handleStripeWebhook(req, 'invalid-signature'),
    ).rejects.toThrow('INVALID_STRIPE_SIGNATURE');

    expect(verifySpy).toHaveBeenCalledWith(req.rawBody, 'invalid-signature');
    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });

  it('queues a verified Checkout Session completion event', async () => {
    const session = { id: 'cs_test_123' };

    jest.spyOn(stripeClient, 'constructWebhookEvent').mockReturnValue({
      id: 'evt_test_123',
      object: 'event',
      api_version: null,
      created: 0,
      data: { object: session },
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type: 'checkout.session.completed',
    } as unknown as ReturnType<typeof stripeClient.constructWebhookEvent>);

    mockQueueWebhook.mockResolvedValueOnce({
      received: true,
      queued: true,
    });

    const req = {
      rawBody: Buffer.from('{}'),
      body: {},
    } as unknown as Request;

    const result = await controller.handleStripeWebhook(req, 'valid-signature');

    expect(result).toEqual({ received: true, queued: true });
    expect(mockQueueWebhook).toHaveBeenCalledWith({
      provider: 'stripe',
      event: 'checkout.session.completed',
      data: session,
      reference: 'cs_test_123',
    });
  });

  it('ignores verified Stripe events unrelated to Checkout completion', async () => {
    jest.spyOn(stripeClient, 'constructWebhookEvent').mockReturnValue({
      id: 'evt_test_456',
      object: 'event',
      api_version: null,
      created: 0,
      data: { object: {} },
      livemode: false,
      pending_webhooks: 1,
      request: { id: null, idempotency_key: null },
      type: 'customer.created',
    } as unknown as ReturnType<typeof stripeClient.constructWebhookEvent>);

    const req = {
      rawBody: Buffer.from('{}'),
      body: {},
    } as unknown as Request;

    const result = await controller.handleStripeWebhook(req, 'valid-signature');

    expect(result).toEqual({
      received: true,
      queued: false,
      ignored: true,
      event: 'customer.created',
    });
    expect(mockQueueWebhook).not.toHaveBeenCalled();
  });
});
