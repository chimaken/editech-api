import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { QUEUE_NAMES, JOB_NAMES } from '../queue/queue.constants.js';
import { paystackClient } from '../../common/clients/paystack.client.js';
import { stripeClient } from '../../common/clients/stripe.client.js';
import type { PaymentWebhookJobPayload } from '../../jobs/payout.processor.js';
import { PrismaService } from '../prisma/prisma.service.js';

export const INSTRUCTOR_SHARE_RATE = 0.7;
export const PLATFORM_FEE_RATE = 0.3;

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.PAYMENTS)
    private readonly paymentsQueue: Queue<PaymentWebhookJobPayload>,
    private readonly prisma: PrismaService,
  ) {}

  getHealth() {
    return { status: 'ok', module: 'payments' };
  }

  async initiatePayment(params: {
    userId: string;
    courseId: string;
    currency: 'NGN' | 'USD';
    email: string;
    amount: number;
  }) {
    this.logger.log(
      `Initiating checkout for user ${params.userId}, course ${params.courseId} in ${params.currency}`,
    );

    if (params.currency === 'NGN') {
      const course = await this.prisma.course.findFirst({
        where: {
          id: params.courseId,
          status: 'PUBLISHED',
          deletedAt: null,
        },
        select: {
          id: true,
          price: true,
          isFree: true,
          instructorId: true,
          enrolments: {
            where: { learnerId: params.userId },
            select: { id: true },
            take: 1,
          },
        },
      });

      if (!course) {
        throw new NotFoundException('Published course not found.');
      }

      if (course.enrolments.length > 0) {
        throw new ConflictException('You are already enrolled in this course.');
      }

      const coursePrice = Number(course.price);

      if (course.isFree || coursePrice <= 0) {
        throw new BadRequestException('This course does not require payment.');
      }

      const amountInKobo = Math.round(coursePrice * 100);

      if (!Number.isSafeInteger(amountInKobo) || amountInKobo <= 0) {
        throw new BadRequestException('Invalid course price.');
      }

      const reference = `cd_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
      const instructorShare = Number(
        (coursePrice * INSTRUCTOR_SHARE_RATE).toFixed(2),
      );
      const platformFee = Number((coursePrice - instructorShare).toFixed(2));

      await this.prisma.transaction.create({
        data: {
          learnerId: params.userId,
          courseId: course.id,
          instructorId: course.instructorId,
          amount: course.price,
          platformFee,
          instructorShare,
          currency: 'NGN',
          paymentProvider: 'PAYSTACK',
          providerRef: reference,
          status: 'PENDING',
        },
      });

      try {
        const paystackRes = await paystackClient.initializeTransaction({
          email: params.email,
          amount: amountInKobo,
          reference,
        });

        return {
          provider: 'paystack',
          checkoutUrl: paystackRes.authorization_url,
          reference: paystackRes.reference,
        };
      } catch (err) {
        await this.prisma.transaction.update({
          where: { providerRef: reference },
          data: { status: 'FAILED' },
        });

        this.logger.error(
          `Paystack initialization failed: ${err instanceof Error ? err.message : String(err)}`,
        );

        throw err;
      }
    }

    // Existing Stripe flow intentionally left unchanged.
    try {
      const stripeRes = await stripeClient.createCheckoutSession({
        amount: params.amount,
        currency: 'usd',
        courseId: params.courseId,
      });

      return {
        provider: 'stripe',
        checkoutUrl: stripeRes.url,
      };
    } catch (err) {
      this.logger.warn(
        `Stripe stub fallback: ${err instanceof Error ? err.message : String(err)}`,
      );

      return {
        provider: 'stripe',
        checkoutUrl: `https://checkout.stripe.com/pay/stub_${params.courseId}`,
        mode: 'stub',
      };
    }
  }

  async queueWebhook(payload: PaymentWebhookJobPayload) {
    this.logger.log(`Enqueuing payment webhook from ${payload.provider}`);

    try {
      await this.paymentsQueue.add(
        JOB_NAMES.PAYMENTS.PROCESS_WEBHOOK,
        payload,
        {
          attempts: 5,
          backoff: {
            type: 'exponential',
            delay: 3000,
          },
          removeOnComplete: true,
          removeOnFail: 50,
        },
      );

      return { received: true, queued: true };
    } catch (err) {
      this.logger.error(
        `Failed to enqueue payment webhook: ${err instanceof Error ? err.message : String(err)}`,
      );

      // Do not acknowledge a webhook that was not queued.
      // Paystack can retry when the endpoint returns an error.
      throw err;
    }
  }
}
