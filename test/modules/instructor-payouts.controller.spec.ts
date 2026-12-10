import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BadRequestException,
  ForbiddenException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  InstructorStatus,
  PayoutStatus,
  Role,
  UserStatus,
} from '@prisma/client';
import { InstructorPayoutsController } from '../../src/modules/instructor/instructor-payouts.controller.js';
import { InstructorPayoutsService } from '../../src/modules/instructor/instructor-payouts.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { paystackClient } from '../../src/common/clients/paystack.client.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('InstructorPayoutsController (SCRUM-39 / SCRUM-55)', () => {
  let controller: InstructorPayoutsController;

  const mockInstructorFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockInstructorUpdate =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockTxAggregate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutGroupBy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockPayoutCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const instructorUser: AuthenticatedUser = {
    id: 'inst-user-1',
    clerkId: 'clerk_inst_1',
    email: 'chidi@createch.ng',
    firstName: 'Chidi',
    lastName: 'Eze',
    role: Role.INSTRUCTOR,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  const mockTx = {
    transaction: { aggregate: mockTxAggregate },
    payout: {
      groupBy: mockPayoutGroupBy,
      create: mockPayoutCreate,
    },
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [InstructorPayoutsController],
      providers: [
        InstructorPayoutsService,
        {
          provide: PrismaService,
          useValue: {
            instructorProfile: {
              findUnique: mockInstructorFindUnique,
              update: mockInstructorUpdate,
            },
            $transaction: jest.fn(async (cb: (tx: typeof mockTx) => unknown) =>
              cb(mockTx),
            ),
          },
        },
      ],
    }).compile();

    controller = module.get<InstructorPayoutsController>(
      InstructorPayoutsController,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('lists active Nigerian banks sorted alphabetically and rejects when Paystack is unconfigured', async () => {
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    jest.spyOn(paystackClient, 'listBanks').mockResolvedValueOnce([
      { name: 'Zenith Bank', code: '057', slug: 'zenith-bank', active: true },
      { name: 'Access Bank', code: '044', slug: 'access-bank', active: true },
      { name: 'Inactive Bank', code: '999', slug: 'inactive', active: false },
    ]);

    const res = await controller.listBanks();
    expect(res.banks).toEqual([
      { name: 'Access Bank', code: '044', slug: 'access-bank' },
      { name: 'Zenith Bank', code: '057', slug: 'zenith-bank' },
    ]);

    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(false);
    await expect(controller.listBanks()).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('returns linked: false when instructor has no recipient code, and masked details when linked', async () => {
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      paystackRecipientCode: null,
      deletedAt: null,
    });
    expect(await controller.getBankAccount(instructorUser)).toEqual({
      linked: false,
      account: null,
    });

    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      paystackRecipientCode: 'RCP_abc123',
      deletedAt: null,
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    jest.spyOn(paystackClient, 'getTransferRecipient').mockResolvedValueOnce({
      recipient_code: 'RCP_abc123',
      name: 'CHIDI EZE',
      currency: 'NGN',
      details: {
        account_number: '0123456789',
        account_name: 'CHIDI EZE',
        bank_code: '058',
        bank_name: 'Guaranty Trust Bank',
      },
    });

    const linkedRes = await controller.getBankAccount(instructorUser);
    expect(linkedRes).toEqual({
      linked: true,
      account: {
        recipientCode: 'RCP_abc123',
        accountName: 'CHIDI EZE',
        bankName: 'Guaranty Trust Bank',
        bankCode: '058',
        accountNumberLast4: '6789',
        currency: 'NGN',
      },
    });
  });

  it('verifies NUBAN via Paystack, creates Transfer Recipient, and saves recipient code', async () => {
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      deletedAt: null,
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    jest.spyOn(paystackClient, 'resolveBankAccount').mockResolvedValueOnce({
      account_number: '0123456789',
      account_name: 'CHIDI EZE',
    });
    jest
      .spyOn(paystackClient, 'createTransferRecipient')
      .mockResolvedValueOnce({
        recipient_code: 'RCP_new999',
        name: 'CHIDI EZE',
        currency: 'NGN',
        details: {
          account_number: '0123456789',
          account_name: 'CHIDI EZE',
          bank_code: '058',
          bank_name: 'Guaranty Trust Bank',
        },
      });
    mockInstructorUpdate.mockResolvedValueOnce({});

    const res = await controller.linkBankAccount(instructorUser, {
      bankCode: '058',
      accountNumber: '0123456789',
    });

    expect(mockInstructorUpdate).toHaveBeenCalledWith({
      where: { id: 'prof-1' },
      data: { paystackRecipientCode: 'RCP_new999' },
    });
    expect(res.linked).toBe(true);
    expect(res.account.recipientCode).toBe('RCP_new999');
    expect(res.account.accountNumberLast4).toBe('6789');
  });

  it('throws BadRequestException when Paystack cannot resolve the bank account', async () => {
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      deletedAt: null,
    });
    jest.spyOn(paystackClient, 'isConfigured').mockReturnValueOnce(true);
    jest
      .spyOn(paystackClient, 'resolveBankAccount')
      .mockRejectedValueOnce(new Error('Could not resolve account name'));

    await expect(
      controller.linkBankAccount(instructorUser, {
        bankCode: '058',
        accountNumber: '0000000000',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(mockInstructorUpdate).not.toHaveBeenCalled();
  });

  it('creates a PENDING withdrawal request and immediately reserves funds out of availableBalance', async () => {
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      status: InstructorStatus.APPROVED,
      paystackRecipientCode: 'RCP_new999',
      deletedAt: null,
    });
    mockTxAggregate.mockResolvedValueOnce({
      _sum: { instructorShare: 70000 },
    });
    mockPayoutGroupBy.mockResolvedValueOnce([
      { status: PayoutStatus.PAID, _sum: { amount: 10000 } },
    ]);
    mockPayoutCreate.mockResolvedValueOnce({
      id: 'payout-1',
      amount: 50000,
      status: PayoutStatus.PENDING,
      paystackTransferCode: null,
      requestedAt: new Date('2026-12-06T03:00:00.000Z'),
      paidAt: null,
    });

    const res = await controller.requestWithdrawal(instructorUser, {
      amount: 50000,
    });

    expect(res.payout.status).toBe(PayoutStatus.PENDING);
    expect(res.payout.amount).toBe(50000);
    expect(res.summary).toEqual({
      availableBalance: 10000,
      pendingPayouts: 50000,
      totalPaidOut: 10000,
    });
  });

  it('enforces approval, linked bank, minimum withdrawal, and available balance guards', async () => {
    // Unapproved instructor -> 403
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      status: InstructorStatus.PENDING,
      paystackRecipientCode: 'RCP_1',
      deletedAt: null,
    });
    await expect(
      controller.requestWithdrawal(instructorUser, { amount: 20000 }),
    ).rejects.toThrow(ForbiddenException);

    // No linked bank -> 422
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      status: InstructorStatus.APPROVED,
      paystackRecipientCode: null,
      deletedAt: null,
    });
    await expect(
      controller.requestWithdrawal(instructorUser, { amount: 20000 }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Below 10,000 NGN minimum -> 422
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      status: InstructorStatus.APPROVED,
      paystackRecipientCode: 'RCP_1',
      deletedAt: null,
    });
    await expect(
      controller.requestWithdrawal(instructorUser, { amount: 5000 }),
    ).rejects.toThrow(UnprocessableEntityException);

    // Exceeds available balance -> 422
    mockInstructorFindUnique.mockResolvedValueOnce({
      id: 'prof-1',
      status: InstructorStatus.APPROVED,
      paystackRecipientCode: 'RCP_1',
      deletedAt: null,
    });
    mockTxAggregate.mockResolvedValueOnce({
      _sum: { instructorShare: 30000 },
    });
    mockPayoutGroupBy.mockResolvedValueOnce([
      { status: PayoutStatus.PENDING, _sum: { amount: 15000 } },
    ]);
    await expect(
      controller.requestWithdrawal(instructorUser, { amount: 20000 }),
    ).rejects.toThrow(UnprocessableEntityException);
    expect(mockPayoutCreate).not.toHaveBeenCalled();
  });
});
