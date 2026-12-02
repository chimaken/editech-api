/**
 * Paystack Client Wrapper (NGN / Nigerian Local Payments)
 */

interface PaystackApiResponse<T> {
  status: boolean;
  message: string;
  data: T;
}

interface PaystackInitializeData {
  authorization_url: string;
  access_code: string;
  reference: string;
}

export interface PaystackVerificationData {
  status: string;
  reference: string;
  amount: number;
  currency: string;
  paid_at?: string | null;
  gateway_response?: string;
  customer?: {
    email?: string;
  };
}

export class PaystackClientWrapper {
  private readonly secretKey: string | null;

  constructor() {
    const key = process.env.PAYSTACK_SECRET_KEY;
    this.secretKey =
      key && !key.includes('placeholder') ? key : null;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    if (!this.secretKey) {
      throw new Error('Paystack client is not configured.');
    }

    const response = await fetch(
      `https://api.paystack.co${endpoint}`,
      {
        ...options,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
          ...options.headers,
        },
        signal: AbortSignal.timeout(15000),
      },
    );

    const result =
      (await response.json()) as PaystackApiResponse<T>;

    if (!response.ok || !result.status) {
      throw new Error(
        result.message || `Paystack request failed (${response.status}).`,
      );
    }

    return result.data;
  }

  async initializeTransaction(params: {
    email: string;
    amount: number;
    reference: string;
  }): Promise<PaystackInitializeData> {
    return this.request<PaystackInitializeData>(
      '/transaction/initialize',
      {
        method: 'POST',
        body: JSON.stringify({
          email: params.email,
          amount: params.amount,
          reference: params.reference,
          currency: 'NGN',
        }),
      },
    );
  }

  async verifyTransaction(
    reference: string,
  ): Promise<PaystackVerificationData> {
    return this.request<PaystackVerificationData>(
      `/transaction/verify/${encodeURIComponent(reference)}`,
      { method: 'GET' },
    );
  }
}

export const paystackClient = new PaystackClientWrapper();
