import { Injectable, Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { PayoutStatus } from '@prisma/client';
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

export interface PayoutDispatchJobPayload {
  payoutId: string;
}

export type PaymentQueueJobPayload =
  PaymentWebhookJobPayload | PayoutDispatchJobPayload;

const PAYOUT_REFERENCE_PREFIX = 'payout_';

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
    job: Job<PaymentQueueJobPayload, unknown, string>,
  ): Promise<unknown> {
    if (job.name === JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK) {
      return this.processWebhookJob(
        job.id,
        job.data as PaymentWebhookJobPayload,
      );
    }

    if (job.name === JOB_NAMES.PAYMENTS.PROCESS_PAYOUT) {
      return this.processPayoutDispatchJob(
        job.id,
        job.data as PayoutDispatchJobPayload,
      );
    }

    return { unhandled: true };
  }

  private async processWebhookJob(
    jobId: string | undefined,
    payload: PaymentWebhookJobPayload,
  ) {
    const { provider, event, data } = payload;
    this.logger.log(
      `Processing payment job ${jobId} [${JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK}] for provider: ${provider}`,
    );

    
    if (provider === 'stripe') {
      this.logger.log(`Stripe webhook received: ${event}`);
      return this.processStripeWebhook(payload);
    }
      
    if (
      event === 'transfer.success' ||
      event === 'transfer.failed' ||
      event === 'transfer.reversed'
    ) {
      return this.handlePaystackTransferWebhook(event, payload);
    }

    if (event !== 'charge.success') {
      this.logger.log(`Ignoring Paystack event: ${event}`);
      return { processed: true, ignored: true, event };
    }

    const reference =
      payload.reference ??
      (typeof data.reference === 'string' ? data.reference : undefined);

    if (!reference) {
      throw new Error('Paystack webhook is missing its transaction reference.');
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

    // Never trust the webhook payload alone. Verify directly with Paystack.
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

    // The enrollment service is idempotent: existing enrollments are returned
    // without incrementing course or instructor student counts again.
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

  private async handlePaystackTransferWebhook(
    event: 'transfer.success' | 'transfer.failed' | 'transfer.reversed',
    payload: PaymentWebhookJobPayload,
  ) {
    const data = payload.data ?? {};
    const reference =
      payload.reference ??
      (typeof data.reference === 'string' ? data.reference : undefined);
    const transferCode =
      typeof data.transfer_code === 'string' ? data.transfer_code : undefined;

    if (!reference) {
      throw new Error('Paystack transfer webhook is missing its reference.');
    }

    const payoutIdFromRef = reference.startsWith(PAYOUT_REFERENCE_PREFIX)
      ? reference.slice(PAYOUT_REFERENCE_PREFIX.length)
      : undefined;

    const payout = payoutIdFromRef
      ? await this.prisma.payout.findUnique({ where: { id: payoutIdFromRef } })
      : transferCode
        ? await this.prisma.payout.findFirst({
            where: { paystackTransferCode: transferCode },
          })
        : null;

    if (!payout) {
      this.logger.warn(
        `No matching Payout found for Paystack transfer reference ${reference}`,
      );
      return { processed: true, ignored: true, event, reference };
    }

    const verified = await paystackClient.verifyTransfer(reference);

    if (event === 'transfer.success') {
      const expectedKobo = Math.round(Number(payout.amount) * 100);
      if (
        verified.status !== 'success' ||
        verified.currency !== 'NGN' ||
        verified.amount !== expectedKobo
      ) {
        throw new Error(
          `Paystack transfer verification mismatch for payout ${payout.id}`,
        );
      }

      await this.prisma.payout.update({
        where: { id: payout.id },
        data: {
          status: PayoutStatus.PAID,
          paystackTransferCode:
            verified.transfer_code ||
            transferCode ||
            payout.paystackTransferCode,
          paidAt: payout.paidAt ?? new Date(),
        },
      });

      this.logger.log(`Payout ${payout.id} settled as PAID (${reference})`);
      return {
        processed: true,
        event,
        payoutId: payout.id,
        status: PayoutStatus.PAID,
      };
    }

    // transfer.failed or transfer.reversed -> release reserved balance back to instructor
    if (verified.status !== 'failed' && verified.status !== 'reversed') {
      throw new Error(
        `Paystack transfer failure verification mismatch for payout ${payout.id}: status=${verified.status}`,
      );
    }

    await this.prisma.payout.update({
      where: { id: payout.id },
      data: {
        status: PayoutStatus.FAILED,
        paystackTransferCode:
          verified.transfer_code || transferCode || payout.paystackTransferCode,
      },
    });

    this.logger.warn(
      `Payout ${payout.id} marked FAILED after ${event}; reserved balance released`,
    );

    return {
      processed: true,
      event,
      payoutId: payout.id,
      status: PayoutStatus.FAILED,
    };
  }

  private async processPayoutDispatchJob(
    jobId: string | undefined,
    payload: PayoutDispatchJobPayload,
  ) {
    const { payoutId } = payload;
    this.logger.log(
      `Processing instructor payout job ${jobId} for payout ${payoutId}`,
    );

    const payout = await this.prisma.payout.findUnique({
      where: { id: payoutId },
      include: {
        instructor: {
          select: { id: true, paystackRecipientCode: true },
        },
      },
    });

    if (!payout) {
      this.logger.warn(`Payout ${payoutId} not found; skipping job ${jobId}`);
      return { skipped: true, reason: 'NOT_FOUND', payoutId };
    }

    if (
      payout.status !== PayoutStatus.PROCESSING ||
      payout.paystackTransferCode
    ) {
      this.logger.log(
        `Payout ${payoutId} already processed or dispatched (status=${payout.status}); skipping`,
      );
      return { skipped: true, status: payout.status, payoutId };
    }

    if (!payout.instructor.paystackRecipientCode) {
      await this.prisma.payout.update({
        where: { id: payout.id },
        data: { status: PayoutStatus.FAILED },
      });
      return { failed: true, reason: 'BANK_ACCOUNT_NOT_LINKED', payoutId };
    }

    const reference = `${PAYOUT_REFERENCE_PREFIX}${payout.id}`;
    const amountKobo = Math.round(Number(payout.amount) * 100);

    try {
      const transfer = await paystackClient.initiateTransfer({
        amount: amountKobo,
        recipient: payout.instructor.paystackRecipientCode,
        reference,
        reason: 'Createch instructor payout',
      });

      const settledImmediately = transfer.status === 'success';
      await this.prisma.payout.update({
        where: { id: payout.id },
        data: {
          paystackTransferCode: transfer.transfer_code,
          ...(settledImmediately
            ? { status: PayoutStatus.PAID, paidAt: new Date() }
            : {}),
        },
      });

      this.logger.log(
        `Dispatched Paystack transfer ${transfer.transfer_code} for payout ${payout.id} (status=${transfer.status})`,
      );

      return {
        processed: true,
        payoutId: payout.id,
        transferCode: transfer.transfer_code,
        status: settledImmediately
          ? PayoutStatus.PAID
          : PayoutStatus.PROCESSING,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Paystack transfer initiation failed for payout ${payout.id}: ${message}`,
      );

      await this.prisma.payout.update({
        where: { id: payout.id },
        data: { status: PayoutStatus.FAILED },
      });

      return {
        failed: true,
        payoutId: payout.id,
        status: PayoutStatus.FAILED,
        error: message,
      };
    }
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
      // #23 Option B (paid session wins) with Option A as the safety net:
      // the session was just re-verified directly with Stripe above
      // (status=complete, payment_status=paid, amount/currency/metadata
      // all matched), so a learner who paid as the session expired/expiry
      // raced us must recover FAILED -> SUCCESS instead of being rejected.
      // Throwing here would only burn BullMQ retries against a state that
      // never changes on its own. Any verification doubt falls through to
      // the structured alert + ignored return (no retry, manual reconcile).
      const verifiedPaid =
        session.status === 'complete' && session.payment_status === 'paid';
      if (!verifiedPaid) {
        this.logger.error(
          {
            transactionReference,
            sessionId,
            transactionStatus: transaction.status,
            sessionStatus: session.status,
            paymentStatus: session.payment_status,
          },
          'Stripe payment succeeded for a FAILED transaction but re-verification did not confirm paid; ignoring for manual reconciliation',
        );
        return {
          processed: true,
          ignored: true,
          reason: 'Transaction already marked failed',
          reference: transactionReference,
          sessionId,
        };
      }
      this.logger.warn(
        {
          transactionReference,
          sessionId,
          learnerId,
          courseId,
        },
        'Recovering FAILED transaction: Stripe confirms paid session; FAILED -> SUCCESS (late webhook after expiry/failure race)',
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
