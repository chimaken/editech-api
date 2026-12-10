import Stripe from 'stripe';

/**
 * Stripe Client Wrapper (USD / International Checkout)
 */
export class StripeClientWrapper {
  private client: Stripe | null = null;

  constructor() {
    const apiKey = process.env.STRIPE_SECRET_KEY;

    if (apiKey && !apiKey.includes('placeholder')) {
      this.client = new Stripe(apiKey, {
        apiVersion: '2026-07-29.dahlia',
      });
    }
  }

  private getClient(): Stripe {
    if (!this.client) {
      throw new Error('Stripe client is not configured.');
    }

    return this.client;
  }

  async createCheckoutSession(params: {
    amount: number;
    currency: string;
    courseId: string;
    courseTitle: string;
    learnerId: string;
    email: string;
    reference: string;
  }): Promise<{ id: string; url: string }> {
    if (!Number.isSafeInteger(params.amount) || params.amount <= 0) {
      throw new Error('Invalid Stripe checkout amount.');
    }

    const frontendUrl = (
      process.env.FRONTEND_URL || 'http://localhost:3000'
    ).replace(/\/+$/, '');

    const session = await this.getClient().checkout.sessions.create({
      mode: 'payment',
      customer_email: params.email,
      client_reference_id: params.reference,
      line_items: [
        {
          price_data: {
            currency: params.currency.toLowerCase(),
            unit_amount: params.amount,
            product_data: {
              name: params.courseTitle,
              metadata: {
                courseId: params.courseId,
              },
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        transactionReference: params.reference,
        learnerId: params.learnerId,
        courseId: params.courseId,
      },
      success_url: `${frontendUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${frontendUrl}/payment/cancel?courseId=${encodeURIComponent(params.courseId)}`,
    });

    if (!session.url) {
      throw new Error('Stripe did not return a checkout URL.');
    }

    return {
      id: session.id,
      url: session.url,
    };
  }

  constructWebhookEvent(payload: Buffer, signature: string): Stripe.Event {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!webhookSecret || webhookSecret.includes('placeholder')) {
      throw new Error('Stripe webhook secret is not configured.');
    }

    return this.getClient().webhooks.constructEvent(
      payload,
      signature,
      webhookSecret,
    );
  }

  async retrieveCheckoutSession(
    sessionId: string,
  ): Promise<Stripe.Checkout.Session> {
    return this.getClient().checkout.sessions.retrieve(sessionId);
  }
}

export const stripeClient = new StripeClientWrapper();
