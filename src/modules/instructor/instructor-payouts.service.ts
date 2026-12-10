import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  InstructorStatus,
  PayoutStatus,
  Prisma,
  TransactionStatus,
} from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  paystackClient,
  type PaystackTransferRecipient,
} from '../../common/clients/paystack.client.js';
import type { LinkBankAccountDto } from './dto/payout-actions.dto.js';

export const MIN_WITHDRAWAL_NGN = 10_000;

@Injectable()
export class InstructorPayoutsService {
  private readonly logger = new Logger(InstructorPayoutsService.name);

  constructor(private readonly prisma: PrismaService) {}

  private ensurePaystackConfigured(): void {
    if (!paystackClient.isConfigured()) {
      throw new ServiceUnavailableException({
        code: 'PAYSTACK_NOT_CONFIGURED',
        message: 'Paystack payout service is not configured on this server.',
      });
    }
  }

  private async getInstructorProfileOrThrow(userId: string) {
    const profile = await this.prisma.instructorProfile.findUnique({
      where: { userId },
    });

    if (!profile || profile.deletedAt !== null) {
      throw new ForbiddenException({
        code: 'INSTRUCTOR_PROFILE_NOT_FOUND',
        message: 'Instructor profile not found for this account',
      });
    }

    return profile;
  }

  private formatRecipientSummary(recipient: PaystackTransferRecipient) {
    const rawNumber = recipient.details?.account_number ?? '';
    return {
      recipientCode: recipient.recipient_code,
      accountName: recipient.details?.account_name || recipient.name,
      bankName: recipient.details?.bank_name ?? '',
      bankCode: recipient.details?.bank_code ?? '',
      accountNumberLast4: rawNumber.slice(-4),
      currency: recipient.currency || 'NGN',
    };
  }

  /**
   * GET /api/v1/instructor/payouts/banks
   * Returns active Nigerian banks supported by Paystack Transfers.
   */
  async listBanks() {
    this.ensurePaystackConfigured();

    try {
      const banks = await paystackClient.listBanks();
      const formatted = banks
        .filter((b) => b.active !== false && b.code && b.name)
        .map((b) => ({
          name: b.name,
          code: b.code,
          slug: b.slug,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      return { banks: formatted };
    } catch (err) {
      this.logger.error(
        `Failed to list Paystack banks: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException({
        code: 'PAYSTACK_UPSTREAM_ERROR',
        message: 'Unable to fetch Nigerian bank list from Paystack right now.',
      });
    }
  }

  /**
   * GET /api/v1/instructor/payouts/bank-account
   * Returns the instructor's linked Paystack recipient summary (masked), or linked: false.
   */
  async getBankAccount(userId: string) {
    const profile = await this.getInstructorProfileOrThrow(userId);

    if (!profile.paystackRecipientCode) {
      return { linked: false, account: null };
    }

    this.ensurePaystackConfigured();

    try {
      const recipient = await paystackClient.getTransferRecipient(
        profile.paystackRecipientCode,
      );
      return {
        linked: true,
        account: this.formatRecipientSummary(recipient),
      };
    } catch (err) {
      this.logger.error(
        `Failed to fetch Paystack recipient ${profile.paystackRecipientCode}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException({
        code: 'PAYSTACK_UPSTREAM_ERROR',
        message: 'Unable to load linked bank account details from Paystack.',
      });
    }
  }

  /**
   * POST /api/v1/instructor/payouts/bank-account
   * Resolves a 10-digit Nigerian NUBAN with Paystack, creates a Transfer Recipient,
   * and saves paystackRecipientCode on instructor_profiles.
   */
  async linkBankAccount(userId: string, dto: LinkBankAccountDto) {
    const profile = await this.getInstructorProfileOrThrow(userId);
    this.ensurePaystackConfigured();

    let resolved: { account_number: string; account_name: string };
    try {
      resolved = await paystackClient.resolveBankAccount(
        dto.accountNumber,
        dto.bankCode,
      );
    } catch (err) {
      throw new BadRequestException({
        code: 'INVALID_BANK_ACCOUNT',
        message:
          err instanceof Error
            ? err.message
            : 'Could not verify this bank account number with Paystack.',
      });
    }

    let recipient: PaystackTransferRecipient;
    try {
      recipient = await paystackClient.createTransferRecipient({
        name: resolved.account_name,
        accountNumber: resolved.account_number || dto.accountNumber,
        bankCode: dto.bankCode,
      });
    } catch (err) {
      this.logger.error(
        `Failed to create Paystack transfer recipient for instructor ${profile.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new BadGatewayException({
        code: 'PAYSTACK_UPSTREAM_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'Failed to register payout recipient with Paystack.',
      });
    }

    await this.prisma.instructorProfile.update({
      where: { id: profile.id },
      data: { paystackRecipientCode: recipient.recipient_code },
    });

    this.logger.log(
      `Instructor ${profile.id} linked Paystack recipient ${recipient.recipient_code}`,
    );

    return {
      linked: true,
      account: this.formatRecipientSummary(recipient),
      message: 'Payout bank account verified and linked',
    };
  }

  /**
   * POST /api/v1/instructor/payouts (SCRUM-39 / SCRUM-55)
   * Atomically validates available balance inside a Serializable transaction
   * and creates a PENDING payout request (reserving funds immediately).
   */
  async requestWithdrawal(userId: string, rawAmount: number) {
    const profile = await this.getInstructorProfileOrThrow(userId);

    if (profile.status !== InstructorStatus.APPROVED) {
      throw new ForbiddenException({
        code: 'INSTRUCTOR_NOT_APPROVED',
        message:
          'Only approved instructors can request withdrawals from their balance.',
      });
    }

    if (!profile.paystackRecipientCode) {
      throw new UnprocessableEntityException({
        code: 'BANK_ACCOUNT_NOT_LINKED',
        message:
          'Please link and verify a Nigerian bank account before requesting a withdrawal.',
      });
    }

    const amount = Number(rawAmount.toFixed(2));
    if (amount < MIN_WITHDRAWAL_NGN) {
      throw new UnprocessableEntityException({
        code: 'BELOW_MINIMUM_WITHDRAWAL',
        message: `Minimum withdrawal amount is ${MIN_WITHDRAWAL_NGN.toLocaleString('en-NG')} NGN.`,
      });
    }

    const result = await this.prisma.$transaction(
      async (tx) => {
        const [earningsAgg, payoutAggs] = await Promise.all([
          tx.transaction.aggregate({
            where: {
              instructorId: profile.id,
              status: TransactionStatus.SUCCESS,
            },
            _sum: { instructorShare: true },
          }),
          tx.payout.groupBy({
            by: ['status'],
            where: { instructorId: profile.id },
            _sum: { amount: true },
          }),
        ]);

        const totalEarnings = Number(earningsAgg._sum.instructorShare ?? 0);
        let totalPaidOut = 0;
        let pendingPayouts = 0;

        for (const agg of payoutAggs) {
          const sum = Number(agg._sum.amount ?? 0);
          if (agg.status === PayoutStatus.PAID) {
            totalPaidOut += sum;
          } else if (
            agg.status === PayoutStatus.PENDING ||
            agg.status === PayoutStatus.PROCESSING
          ) {
            pendingPayouts += sum;
          }
        }

        const availableBalance = Math.max(
          0,
          Number((totalEarnings - totalPaidOut - pendingPayouts).toFixed(2)),
        );

        if (amount > availableBalance) {
          throw new UnprocessableEntityException({
            code: 'INSUFFICIENT_BALANCE',
            message: `Requested amount (${amount} NGN) exceeds available balance (${availableBalance} NGN).`,
          });
        }

        const payout = await tx.payout.create({
          data: {
            instructorId: profile.id,
            amount,
            status: PayoutStatus.PENDING,
          },
        });

        return {
          payout: {
            id: payout.id,
            amount: Number(payout.amount),
            status: payout.status,
            paystackTransferCode: payout.paystackTransferCode,
            requestedAt: payout.requestedAt,
            paidAt: payout.paidAt,
          },
          summary: {
            availableBalance: Math.max(
              0,
              Number((availableBalance - amount).toFixed(2)),
            ),
            pendingPayouts: Number((pendingPayouts + amount).toFixed(2)),
            totalPaidOut: Number(totalPaidOut.toFixed(2)),
          },
          message: 'Withdrawal request submitted for admin review',
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    this.logger.log(
      `Instructor ${profile.id} requested withdrawal ${result.payout.id} for ${amount} NGN`,
    );

    return result;
  }
}
