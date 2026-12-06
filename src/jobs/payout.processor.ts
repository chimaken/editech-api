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

      // Keep existing Stripe webhook handling unchanged.
      if (provider === 'stripe') {
        this.logger.log(`Stripe webhook received: ${event}`);
        return { processed: true, provider, event };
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

    if (job.name === JOB_NAMES.PAYMENTS.PROCESS_PAYOUT) {
      this.logger.log(`Processing instructor payout job ${job.id}`);
      return { processed: true, type: 'payout' };
    }

    return { unhandled: true };
  }
}
