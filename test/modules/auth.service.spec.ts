import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { Webhook } from 'svix';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';

describe('AuthService — UserStatus.DELETED & Lazy P2002 Reconciliation', () => {
  let service: AuthService;

  const mockUserFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserUpdateMany =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const mockPrisma = {
    user: {
      findUnique: mockUserFindUnique,
      update: mockUserUpdate,
      updateMany: mockUserUpdateMany,
      create: mockUserCreate,
    },
  };

  const mockClerkGetUser = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockClerkUpdateMetadata =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const clerkUserPayload = (id: string, email: string) => ({
    id,
    primaryEmailAddressId: 'em_1',
    emailAddresses: [{ id: 'em_1', emailAddress: email }],
    firstName: 'Ada',
    lastName: 'Obi',
    imageUrl: null,
    publicMetadata: {},
    unsafeMetadata: { role: 'LEARNER' },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service = new AuthService(mockPrisma as unknown as PrismaService);
    (
      service as unknown as {
        clerk: {
          users: {
            getUser: typeof mockClerkGetUser;
            updateUserMetadata: typeof mockClerkUpdateMetadata;
          };
        };
      }
    ).clerk = {
      users: {
        getUser: mockClerkGetUser,
        updateUserMetadata: mockClerkUpdateMetadata,
      },
    };
  });

  it('runs zero extra email queries on the happy path when provisioning a new user', async () => {
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockClerkGetUser.mockResolvedValueOnce(
      clerkUserPayload('user_fresh', 'fresh@editech.com'),
    );
    mockUserCreate.mockResolvedValueOnce({
      id: 'new-1',
      clerkId: 'user_fresh',
      email: 'fresh@editech.com',
      role: Role.LEARNER,
      status: UserStatus.ACTIVE,
    });
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    const res = await service.provisionUser('user_fresh');

    expect(res.status).toBe(UserStatus.ACTIVE);
    expect(mockUserFindUnique).toHaveBeenCalledTimes(1); // clerkId lookup only
    expect(mockUserUpdate).not.toHaveBeenCalled();
    expect(mockClerkUpdateMetadata).toHaveBeenCalledWith('user_fresh', {
      publicMetadata: { role: Role.LEARNER, status: UserStatus.ACTIVE },
    });
  });

  it('archives an already soft-deleted row on P2002 email collision and provisions the re-registered user', async () => {
    mockUserFindUnique
      .mockResolvedValueOnce(null) // initial clerkId check
      .mockResolvedValueOnce(null) // P2002 clerkId race check
      .mockResolvedValueOnce({
        id: 'old-uuid-9999',
        clerkId: 'user_old',
        email: 'test@editech.com',
        status: UserStatus.DELETED,
        deletedAt: new Date('2026-12-01T00:00:00Z'),
      });
    mockClerkGetUser.mockResolvedValueOnce(
      clerkUserPayload('user_new', 'test@editech.com'),
    );
    mockUserCreate
      .mockRejectedValueOnce({ code: 'P2002' })
      .mockResolvedValueOnce({
        id: 'new-uuid-1',
        clerkId: 'user_new',
        email: 'test@editech.com',
        role: Role.LEARNER,
        status: UserStatus.ACTIVE,
      });
    mockUserUpdate.mockResolvedValueOnce({});
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    const res = await service.provisionUser('user_new');

    expect(res.status).toBe(UserStatus.ACTIVE);
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const updateArg = mockUserUpdate.mock.calls[0]?.[0] as {
      data: { status: UserStatus; email: string };
    };
    expect(updateArg.data.status).toBe(UserStatus.DELETED);
    expect(updateArg.data.email).toMatch(
      /^deleted_\d+_old-uuid_test@editech\.com$/,
    );
    expect(mockClerkUpdateMetadata).toHaveBeenCalledWith('user_new', {
      publicMetadata: { role: Role.LEARNER, status: UserStatus.ACTIVE },
    });
  });

  it('marks a stale user DELETED if old clerkId returns 404 from Clerk (missed webhook) and retries', async () => {
    mockUserFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'stale-uuid-1111',
        clerkId: 'user_gone_from_clerk',
        email: 'ada@editech.com',
        status: UserStatus.ACTIVE,
        deletedAt: null,
      });
    mockClerkGetUser
      .mockResolvedValueOnce(clerkUserPayload('user_new', 'ada@editech.com'))
      .mockRejectedValueOnce({ status: 404 });
    mockUserCreate
      .mockRejectedValueOnce({ code: 'P2002' })
      .mockResolvedValueOnce({
        id: 'new-uuid-2',
        clerkId: 'user_new',
        email: 'ada@editech.com',
        role: Role.LEARNER,
        status: UserStatus.ACTIVE,
      });
    mockUserUpdate.mockResolvedValueOnce({});
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    const res = await service.provisionUser('user_new');

    expect(res.status).toBe(UserStatus.ACTIVE);
    expect(mockClerkGetUser).toHaveBeenCalledWith('user_gone_from_clerk');
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
  });

  it('throws 409 EMAIL_ALREADY_IN_USE if a suspended user still exists in Clerk (prevents ban bypass)', async () => {
    mockUserFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'banned-1',
        clerkId: 'user_banned',
        email: 'spam@editech.com',
        status: UserStatus.SUSPENDED,
        deletedAt: null,
      });
    mockClerkGetUser
      .mockResolvedValueOnce(clerkUserPayload('user_new', 'spam@editech.com'))
      .mockResolvedValueOnce({ id: 'user_banned' });
    mockUserCreate.mockRejectedValueOnce({ code: 'P2002' });

    await expect(service.provisionUser('user_new')).rejects.toThrow(
      ConflictException,
    );
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('preserves real SUSPENDED status when syncing metadata for an existing user', async () => {
    mockUserFindUnique.mockResolvedValueOnce({
      id: 'user-sus-1',
      clerkId: 'user_sus',
      email: 'sus@editech.com',
      role: Role.LEARNER,
      status: UserStatus.SUSPENDED,
    });
    mockClerkGetUser.mockResolvedValueOnce({ id: 'user_sus' });
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    const result = await service.provisionUser('user_sus');

    expect(result.status).toBe(UserStatus.SUSPENDED);
    expect(mockClerkUpdateMetadata).toHaveBeenCalledWith('user_sus', {
      publicMetadata: { role: Role.LEARNER, status: UserStatus.SUSPENDED },
    });
  });

  it('returns profileStatus DELETED in getMe for deleted users', async () => {
    mockUserFindUnique.mockResolvedValueOnce({
      id: 'del-1',
      clerkId: 'user_del',
      email: 'deleted_123_del-1_a@b.com',
      firstName: 'Old',
      lastName: 'User',
      role: Role.LEARNER,
      status: UserStatus.DELETED,
      deletedAt: new Date(),
      avatarUrl: null,
      learnerProfile: null,
      instructorProfile: null,
      createdAt: new Date(),
    });

    const me = await service.getMe('del-1');
    expect(me.profileStatus).toBe('DELETED');
    expect(me.status).toBe(UserStatus.DELETED);
  });

  it('syncs public_metadata.role = ADMIN to PostgreSQL on Clerk user.updated webhook', async () => {
    const secret =
      'whsec_' + Buffer.from('test-webhook-secret-key-1234').toString('base64');
    const prevSecret = process.env.CLERK_WEBHOOK_SECRET;
    process.env.CLERK_WEBHOOK_SECRET = secret;

    try {
      const payload = JSON.stringify({
        type: 'user.updated',
        data: {
          id: 'user_promote_me',
          email_addresses: [{ id: 'em_1', email_address: 'boss@createch.ng' }],
          first_name: 'Tunde',
          last_name: 'Bakare',
          image_url: null,
          public_metadata: { role: 'ADMIN' },
          unsafe_metadata: { role: 'LEARNER' },
        },
      });
      const wh = new Webhook(secret);
      const msgId = 'msg_admin_promote_1';
      const now = new Date();
      const signature = wh.sign(msgId, now, payload);

      mockUserUpdateMany.mockResolvedValueOnce({ count: 1 });

      const result = await service.handleClerkWebhook(payload, {
        'svix-id': msgId,
        'svix-timestamp': String(Math.floor(now.getTime() / 1000)),
        'svix-signature': signature,
      });

      expect(result).toEqual({ synced: true });
      const callArg = mockUserUpdateMany.mock.calls[0]?.[0] as {
        where: { clerkId: string };
        data: { email: string; role: Role };
      };
      expect(callArg.where).toEqual({ clerkId: 'user_promote_me' });
      expect(callArg.data.email).toBe('boss@createch.ng');
      expect(callArg.data.role).toBe(Role.ADMIN);
    } finally {
      if (prevSecret === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
      else process.env.CLERK_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('ignores client-writable unsafe_metadata.role on Clerk user.updated webhook', async () => {
    const secret =
      'whsec_' + Buffer.from('test-webhook-secret-key-1234').toString('base64');
    const prevSecret = process.env.CLERK_WEBHOOK_SECRET;
    process.env.CLERK_WEBHOOK_SECRET = secret;

    try {
      const payload = JSON.stringify({
        type: 'user.updated',
        data: {
          id: 'user_attacker',
          email_addresses: [{ id: 'em_1', email_address: 'evil@test.com' }],
          first_name: 'Eve',
          last_name: 'Bad',
          image_url: null,
          public_metadata: {},
          unsafe_metadata: { role: 'ADMIN' },
        },
      });
      const wh = new Webhook(secret);
      const msgId = 'msg_unsafe_attempt_1';
      const now = new Date();
      const signature = wh.sign(msgId, now, payload);

      mockUserUpdateMany.mockResolvedValueOnce({ count: 1 });

      await service.handleClerkWebhook(payload, {
        'svix-id': msgId,
        'svix-timestamp': String(Math.floor(now.getTime() / 1000)),
        'svix-signature': signature,
      });

      const callArg = mockUserUpdateMany.mock.calls[0]?.[0] as {
        data: Record<string, unknown>;
      };
      expect(callArg.data).not.toHaveProperty('role');
    } finally {
      if (prevSecret === undefined) delete process.env.CLERK_WEBHOOK_SECRET;
      else process.env.CLERK_WEBHOOK_SECRET = prevSecret;
    }
  });

  it('honors publicMetadata.role = ADMIN during provisionUser while blocking unsafeMetadata.role = ADMIN', async () => {
    // 1. Trusted publicMetadata -> ADMIN
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockClerkGetUser.mockResolvedValueOnce({
      ...clerkUserPayload('user_clerk_admin', 'admin@createch.ng'),
      publicMetadata: { role: 'ADMIN' },
      unsafeMetadata: {},
    });
    mockUserCreate.mockResolvedValueOnce({
      id: 'adm-1',
      clerkId: 'user_clerk_admin',
      email: 'admin@createch.ng',
      role: Role.ADMIN,
      status: UserStatus.ACTIVE,
    });
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    const adminRes = await service.provisionUser('user_clerk_admin');
    expect(adminRes.role).toBe(Role.ADMIN);

    // 2. Untrusted unsafeMetadata -> downgraded to LEARNER
    mockUserFindUnique.mockResolvedValueOnce(null);
    mockClerkGetUser.mockResolvedValueOnce({
      ...clerkUserPayload('user_fake_admin', 'fake@createch.ng'),
      publicMetadata: {},
      unsafeMetadata: { role: 'ADMIN' },
    });
    mockUserCreate.mockResolvedValueOnce({
      id: 'lrn-1',
      clerkId: 'user_fake_admin',
      email: 'fake@createch.ng',
      role: Role.LEARNER,
      status: UserStatus.ACTIVE,
    });
    mockClerkUpdateMetadata.mockResolvedValueOnce({});

    await service.provisionUser('user_fake_admin');
    const secondCreateArg = mockUserCreate.mock.calls[1]?.[0] as {
      data: { role: Role };
    };
    expect(secondCreateArg.data.role).toBe(Role.LEARNER);
  });
});
