/**
 * Paystack Client Wrapper (NGN / Nigerian Local Payments & Transfers)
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

export interface PaystackBank {
  name: string;
  code: string;
  slug: string;
  active?: boolean;
  country?: string;
  currency?: string;
}

export interface PaystackAccountResolution {
  account_number: string;
  account_name: string;
  bank_id?: number;
}

export interface PaystackTransferRecipient {
  recipient_code: string;
  name: string;
  currency: string;
  active?: boolean;
  details: {
    account_number: string;
    account_name?: string | null;
    bank_code: string;
    bank_name: string;
  };
}

export interface PaystackTransferData {
  transfer_code: string;
  reference: string;
  amount: number;
  currency: string;
  status: string;
}

export interface PaystackTransferVerificationData {
  status: string;
  reference: string;
  transfer_code: string;
  amount: number;
  currency: string;
  reason?: string | null;
}

export class PaystackClientWrapper {
  private getSecretKey(): string | null {
    const key = process.env.PAYSTACK_SECRET_KEY;
    return key && !key.includes('placeholder') ? key : null;
  }

  isConfigured(): boolean {
    return this.getSecretKey() !== null;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const secretKey = this.getSecretKey();
    if (!secretKey) {
      throw new Error('Paystack client is not configured.');
    }

    const response = await fetch(`https://api.paystack.co${endpoint}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/json',
        ...options.headers,
      },
      signal: AbortSignal.timeout(15000),
    });

    const result = (await response.json()) as PaystackApiResponse<T>;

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
    return this.request<PaystackInitializeData>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email: params.email,
        amount: params.amount,
        reference: params.reference,
        currency: 'NGN',
      }),
    });
  }

  async verifyTransaction(
    reference: string,
  ): Promise<PaystackVerificationData> {
    return this.request<PaystackVerificationData>(
      `/transaction/verify/${encodeURIComponent(reference)}`,
      { method: 'GET' },
    );
  }

  async listBanks(): Promise<PaystackBank[]> {
    return this.request<PaystackBank[]>('/bank?country=nigeria&perPage=100', {
      method: 'GET',
    });
  }

  async resolveBankAccount(
    accountNumber: string,
    bankCode: string,
  ): Promise<PaystackAccountResolution> {
    const qs = new URLSearchParams({
      account_number: accountNumber,
      bank_code: bankCode,
    });
    return this.request<PaystackAccountResolution>(
      `/bank/resolve?${qs.toString()}`,
      { method: 'GET' },
    );
  }

  async createTransferRecipient(params: {
    name: string;
    accountNumber: string;
    bankCode: string;
  }): Promise<PaystackTransferRecipient> {
    return this.request<PaystackTransferRecipient>('/transferrecipient', {
      method: 'POST',
      body: JSON.stringify({
        type: 'nuban',
        name: params.name,
        account_number: params.accountNumber,
        bank_code: params.bankCode,
        currency: 'NGN',
      }),
    });
  }

  async getTransferRecipient(
    recipientCode: string,
  ): Promise<PaystackTransferRecipient> {
    return this.request<PaystackTransferRecipient>(
      `/transferrecipient/${encodeURIComponent(recipientCode)}`,
      { method: 'GET' },
    );
  }

  async initiateTransfer(params: {
    amount: number;
    recipient: string;
    reference: string;
    reason?: string;
  }): Promise<PaystackTransferData> {
    return this.request<PaystackTransferData>('/transfer', {
      method: 'POST',
      body: JSON.stringify({
        source: 'balance',
        amount: params.amount,
        recipient: params.recipient,
        reference: params.reference,
        currency: 'NGN',
        reason: params.reason ?? 'Createch instructor payout',
      }),
    });
  }

  async verifyTransfer(
    reference: string,
  ): Promise<PaystackTransferVerificationData> {
    return this.request<PaystackTransferVerificationData>(
      `/transfer/verify/${encodeURIComponent(reference)}`,
      { method: 'GET' },
    );
  }
}

export const paystackClient = new PaystackClientWrapper();
