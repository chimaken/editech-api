import { Injectable, Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import {
  BULLMQ_WORKER_OPTIONS,
  JOB_NAMES,
  QUEUE_NAMES,
} from '../modules/queue/queue.constants.js';
import { PrismaService } from '../modules/prisma/prisma.service.js';
import { LearnerService } from '../modules/learner/learner.service.js';
import { paystackClient } from '../common/clients/paystack.client.js';
import { stripeClient } from '../common/clients/stripe.client.js';
import {
  handleBullWorkerError,
  type WorkerErrorThrottleState,
} from './worker-error.util.js';

export interface PaymentWebhookJobPayload {
  provider: 'paystack' | 'stripe';
  event: string;
  data: Record<string, unknown>;
  reference?: string;
}

@Injectable()
@Processor(QUEUE_NAMES.PAYMENTS, BULLMQ_WORKER_OPTIONS)
export class PayoutProcessor extends WorkerHost {
  private readonly logger = new Logger(PayoutProcessor.name);
  private readonly errorState: WorkerErrorThrottleState = {
    lastLoggedAt: 0,
    pausedForQuota: false,
  };

  constructor(
    private readonly prisma: PrismaService,
    private readonly learnerService: LearnerService,
  ) {
    super();
  }

  @OnWorkerEvent('error')
  onWorkerError(err: Error) {
    handleBullWorkerError(
      this.logger,
      QUEUE_NAMES.PAYMENTS,
      err,
      this.errorState,
      this.worker,
    );
  }

  async process(
    job: Job<PaymentWebhookJobPayload, unknown, string>,
  ): Promise<unknown> {
    this.logger.log(
      `Processing payment job ${job.id} [${job.name}] for provider: ${job.data?.provider}`,
    );

    if (job.name === JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK) {
      const { provider, event, data } = job.data;

      if (provider === 'stripe') {
        return this.processStripeWebhook(job.data);
      }

      if (event !== 'charge.success') {
        this.logger.log(`Ignoring Paystack event: ${event}`);
        return { processed: true, ignored: true, event };
      }

      const reference =
        job.data.reference ??
        (typeof data.reference === 'string' ? data.reference : undefined);

      if (!reference) {
        throw new Error(
          'Paystack webhook is missing its transaction reference.',
        );
      }

      const transaction = await this.prisma.transaction.findUnique({
        where: { providerRef: reference },
      });

      if (!transaction || transaction.paymentProvider !== 'PAYSTACK') {
        throw new Error(`Paystack transaction not found: ${reference}`);
      }

      if (!transaction.courseId) {
        throw new Error(`Transaction ${reference} has no associated course.`);
      }

      const verified = await paystackClient.verifyTransaction(reference);

      if (
        verified.status !== 'success' ||
        verified.reference !== reference ||
        verified.currency !== 'NGN' ||
        verified.amount !== Math.round(Number(transaction.amount) * 100)
      ) {
        throw new Error(
          `Paystack verification failed or payment details do not match: ${reference}`,
        );
      }

      await this.prisma.transaction.update({
        where: { providerRef: reference },
        data: { status: 'SUCCESS' },
      });

      await this.learnerService.enrollInCourse(
        transaction.learnerId,
        transaction.courseId,
      );

      this.logger.log(`Payment verified and learner enrolled: ${reference}`);

      return {
        processed: true,
        provider,
        event,
        reference,
        completedAt: new Date().toISOString(),
      };
    }

    if (job.name === JOB_NAMES.PAYMENTS.PROCESS_PAYOUT) {
      this.logger.log(`Processing instructor payout job ${job.id}`);
      return { processed: true, type: 'payout' };
    }

    return { unhandled: true };
  }

  private async processStripeWebhook(
    payload: PaymentWebhookJobPayload,
  ): Promise<unknown> {
    const { event } = payload;

    const supportedEvents = [
      'checkout.session.completed',
      'checkout.session.async_payment_succeeded',
    ];

    if (!supportedEvents.includes(event)) {
      this.logger.log(`Ignoring Stripe event: ${event}`);
      return { processed: true, ignored: true, event };
    }

    const sessionId =
      payload.reference ??
      (typeof payload.data.id === 'string' ? payload.data.id : undefined);

    if (!sessionId) {
      throw new Error('Stripe webhook is missing its Checkout Session ID.');
    }

    // Retrieve the session directly from Stripe instead of trusting the
    // webhook's session data as proof of payment.
    const session = await stripeClient.retrieveCheckoutSession(sessionId);

    if (session.id !== sessionId) {
      throw new Error(`Stripe Checkout Session ID mismatch: ${sessionId}`);
    }

    if (session.status !== 'complete' || session.payment_status !== 'paid') {
      this.logger.log(`Stripe Checkout Session is not paid yet: ${sessionId}`);

      return {
        processed: true,
        ignored: true,
        reason: 'Payment is not complete and paid.',
        sessionId,
      };
    }

    const metadata = session.metadata;

    const transactionReference = metadata?.transactionReference;
    const learnerId = metadata?.learnerId;
    const courseId = metadata?.courseId;

    if (!transactionReference || !learnerId || !courseId) {
      throw new Error(
        `Stripe Checkout Session is missing required metadata: ${sessionId}`,
      );
    }

    if (session.client_reference_id !== transactionReference) {
      throw new Error(
        `Stripe client reference does not match transaction metadata: ${sessionId}`,
      );
    }

    const transaction = await this.prisma.transaction.findUnique({
      where: { providerRef: transactionReference },
    });

    if (!transaction || transaction.paymentProvider !== 'STRIPE') {
      throw new Error(`Stripe transaction not found: ${transactionReference}`);
    }

    if (
      transaction.learnerId !== learnerId ||
      transaction.courseId !== courseId ||
      !transaction.courseId
    ) {
      throw new Error(
        `Stripe transaction metadata does not match the database: ${transactionReference}`,
      );
    }

    const expectedAmountInCents = Math.round(Number(transaction.amount) * 100);

    if (
      session.currency !== 'usd' ||
      session.amount_total !== expectedAmountInCents
    ) {
      throw new Error(
        `Stripe payment amount or currency does not match transaction: ${transactionReference}`,
      );
    }

    if (transaction.status === 'FAILED') {
      throw new Error(
        `Stripe payment succeeded for a transaction already marked failed: ${transactionReference}`,
      );
    }

    if (transaction.status !== 'SUCCESS') {
      await this.prisma.transaction.update({
        where: { providerRef: transactionReference },
        data: { status: 'SUCCESS' },
      });
    }

    // Safe to retry: the enrollment service handles existing enrollments.
    await this.learnerService.enrollInCourse(
      transaction.learnerId,
      transaction.courseId,
    );

    this.logger.log(
      `Stripe payment verified and learner enrolled: ${transactionReference}`,
    );

    return {
      processed: true,
      provider: 'stripe',
      event,
      reference: transactionReference,
      sessionId,
      completedAt: new Date().toISOString(),
    };
  }
}
