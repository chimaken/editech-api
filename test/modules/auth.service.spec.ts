import { jest } from '@jest/globals';
import { ConflictException } from '@nestjs/common';
import { Role, UserStatus } from '@prisma/client';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import type { PrismaService } from '../../src/modules/prisma/prisma.service.js';

describe('AuthService — UserStatus.DELETED & Clerk Re-registration', () => {
  let service: AuthService;

  const mockUserFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const mockPrisma = {
    user: {
      findUnique: mockUserFindUnique,
      update: mockUserUpdate,
      create: mockUserCreate,
    },
  };

  const mockClerkGetUser = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockClerkUpdateMetadata =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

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

  it('archives email on an already soft-deleted user to allow re-registration with a new clerkId', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'old-user-12345678',
      clerkId: 'user_old',
      email: 'ada@editech.com',
      status: UserStatus.SUSPENDED,
      deletedAt: new Date('2026-11-20T00:00:00Z'),
    });
    mockUserUpdate.mockResolvedValue({});

    await service.releaseStaleEmailIfDeleted('ada@editech.com', 'user_new');

    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const updateArg = mockUserUpdate.mock.calls[0]?.[0] as {
      where: { id: string };
      data: { status: UserStatus; email: string };
    };
    expect(updateArg.where.id).toBe('old-user-12345678');
    expect(updateArg.data.status).toBe(UserStatus.DELETED);
    expect(updateArg.data.email).toMatch(
      /^deleted_\d+_old-user_ada@editech\.com$/,
    );
    expect(mockClerkGetUser).not.toHaveBeenCalled();
  });

  it('marks a stale user as DELETED and frees email if old clerkId no longer exists in Clerk (missed webhook)', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'stale-user-1111',
      clerkId: 'user_deleted_in_clerk',
      email: 'ada@editech.com',
      status: UserStatus.ACTIVE,
      deletedAt: null,
    });
    mockClerkGetUser.mockRejectedValue({ status: 404 });
    mockUserUpdate.mockResolvedValue({});

    await service.releaseStaleEmailIfDeleted('ada@editech.com', 'user_new');

    expect(mockClerkGetUser).toHaveBeenCalledWith('user_deleted_in_clerk');
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    const updateArg = mockUserUpdate.mock.calls[0]?.[0] as {
      data: { status: UserStatus; deletedAt: Date; email: string };
    };
    expect(updateArg.data.status).toBe(UserStatus.DELETED);
    expect(updateArg.data.deletedAt).toBeInstanceOf(Date);
    expect(updateArg.data.email).toContain('ada@editech.com');
    expect(updateArg.data.email).toMatch(/^deleted_/);
  });

  it('throws 409 EMAIL_ALREADY_IN_USE if a suspended user still exists in Clerk (prevents ban bypass)', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'banned-user-1',
      clerkId: 'user_banned',
      email: 'spam@editech.com',
      status: UserStatus.SUSPENDED,
      deletedAt: null,
    });
    mockClerkGetUser.mockResolvedValue({ id: 'user_banned' });

    await expect(
      service.releaseStaleEmailIfDeleted('spam@editech.com', 'user_new'),
    ).rejects.toThrow(ConflictException);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('provisions a re-registered user cleanly and syncs role & ACTIVE status to Clerk publicMetadata', async () => {
    // 1. findUnique by new clerkId -> null
    // 2. releaseStaleEmailIfDeleted findUnique by email -> old deleted row
    mockUserFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'old-uuid-9999',
      clerkId: 'user_old',
      email: 'test@editech.com',
      status: UserStatus.DELETED,
      deletedAt: new Date('2026-12-01T00:00:00Z'),
    });

    mockClerkGetUser.mockResolvedValue({
      id: 'user_new',
      primaryEmailAddressId: 'em_1',
      emailAddresses: [{ id: 'em_1', emailAddress: 'test@editech.com' }],
      firstName: 'Ada',
      lastName: 'Obi',
      imageUrl: null,
      publicMetadata: {},
      unsafeMetadata: { role: 'LEARNER' },
    });
    mockUserUpdate.mockResolvedValue({});
    mockUserCreate.mockResolvedValue({
      id: 'new-uuid-1',
      clerkId: 'user_new',
      email: 'test@editech.com',
      role: Role.LEARNER,
      status: UserStatus.ACTIVE,
    });
    mockClerkUpdateMetadata.mockResolvedValue({});

    const result = await service.provisionUser('user_new');

    expect(result).toEqual({
      success: true,
      message: 'User provisioned successfully',
      role: Role.LEARNER,
      status: UserStatus.ACTIVE,
    });
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserCreate).toHaveBeenCalledTimes(1);
    expect(mockClerkUpdateMetadata).toHaveBeenCalledWith('user_new', {
      publicMetadata: {
        role: Role.LEARNER,
        status: UserStatus.ACTIVE,
      },
    });
  });

  it('preserves real SUSPENDED status when syncing metadata for an already-provisioned user', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'user-sus-1',
      clerkId: 'user_sus',
      email: 'sus@editech.com',
      role: Role.LEARNER,
      status: UserStatus.SUSPENDED,
    });
    mockClerkGetUser.mockResolvedValue({ id: 'user_sus' });
    mockClerkUpdateMetadata.mockResolvedValue({});

    const result = await service.provisionUser('user_sus');

    expect(result.status).toBe(UserStatus.SUSPENDED);
    expect(mockClerkUpdateMetadata).toHaveBeenCalledWith('user_sus', {
      publicMetadata: {
        role: Role.LEARNER,
        status: UserStatus.SUSPENDED,
      },
    });
  });

  it('returns profileStatus DELETED in getMe for deleted users', async () => {
    mockUserFindUnique.mockResolvedValue({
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
});
