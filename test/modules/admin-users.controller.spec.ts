import { jest } from '@jest/globals';
import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { InstructorStatus, Role, UserStatus } from '@prisma/client';
import { AdminUsersController } from '../../src/modules/admin/admin-users.controller.js';
import { AdminUsersService } from '../../src/modules/admin/admin-users.service.js';
import { PrismaService } from '../../src/modules/prisma/prisma.service.js';
import { AuthService } from '../../src/modules/auth/auth.service.js';
import type { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator.js';

describe('AdminUsersController', () => {
  let controller: AdminUsersController;

  const mockUserGroupBy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserCount = jest.fn<(...args: unknown[]) => Promise<number>>();
  const mockUserFindMany = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserFindUnique =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockUserUpdate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockInstructorFindFirst =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockInstructorUpdate =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();
  const mockSyncClerkMetadata =
    jest.fn<(...args: unknown[]) => Promise<unknown>>();

  const adminUser: AuthenticatedUser = {
    id: 'admin-1',
    clerkId: 'clerk-admin-1',
    email: 'admin@createch.ng',
    firstName: 'Tunde',
    lastName: 'Bakare',
    role: Role.ADMIN,
    status: UserStatus.ACTIVE,
    avatarUrl: null,
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminUsersController],
      providers: [
        AdminUsersService,
        {
          provide: PrismaService,
          useValue: {
            user: {
              groupBy: mockUserGroupBy,
              count: mockUserCount,
              findMany: mockUserFindMany,
              findUnique: mockUserFindUnique,
              update: mockUserUpdate,
            },
            instructorProfile: {
              findFirst: mockInstructorFindFirst,
              update: mockInstructorUpdate,
            },
            $transaction: jest.fn(async (ops: Promise<unknown>[]) =>
              Promise.all(ops),
            ),
          },
        },
        {
          provide: AuthService,
          useValue: {
            syncClerkMetadata: mockSyncClerkMetadata,
          },
        },
      ],
    }).compile();

    controller = module.get<AdminUsersController>(AdminUsersController);
  });

  it('lists users with unified displayStatus for pending instructor applications', async () => {
    mockUserGroupBy.mockResolvedValue([
      { role: Role.LEARNER, _count: { id: 10 } },
      { role: Role.INSTRUCTOR, _count: { id: 2 } },
      { role: Role.ADMIN, _count: { id: 1 } },
    ]);
    mockUserCount
      .mockResolvedValueOnce(1) // suspended
      .mockResolvedValueOnce(1) // pendingInstructors
      .mockResolvedValueOnce(1); // filtered total
    mockUserFindMany.mockResolvedValue([
      {
        id: 'user-inst-1',
        clerkId: 'clerk-inst-1',
        firstName: 'Bola',
        lastName: 'James',
        email: 'bola@studio.ng',
        avatarUrl: null,
        role: Role.INSTRUCTOR,
        status: UserStatus.ACTIVE,
        createdAt: new Date(),
        instructorProfile: {
          status: InstructorStatus.PENDING,
          expertise: ['Flutter'],
          bio: 'Mobile developer',
          _count: { courses: 0 },
        },
        _count: { enrolments: 1 },
      },
    ]);

    const res = await controller.listUsers({ status: 'PENDING' });

    expect(res.counts).toEqual({
      total: 13,
      learners: 10,
      instructors: 2,
      admins: 1,
      suspended: 1,
      pendingInstructors: 1,
    });
    expect(res.items[0]?.displayStatus).toBe('PENDING');
    expect(res.items[0]?.instructorStatus).toBe(InstructorStatus.PENDING);
  });

  it('prevents an admin from suspending their own account', async () => {
    await expect(
      controller.updateUserStatus(
        adminUser.id,
        { status: 'SUSPENDED' },
        adminUser,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('suspends a user and syncs status to Clerk publicMetadata', async () => {
    mockUserFindUnique.mockResolvedValue({
      id: 'learner-1',
      clerkId: 'clerk-learner-1',
      email: 'spam@x.co',
      role: Role.LEARNER,
      status: UserStatus.ACTIVE,
      deletedAt: null,
    });
    mockUserUpdate.mockResolvedValue({
      id: 'learner-1',
      clerkId: 'clerk-learner-1',
      email: 'spam@x.co',
      role: Role.LEARNER,
      status: UserStatus.SUSPENDED,
      updatedAt: new Date(),
    });

    const res = await controller.updateUserStatus(
      'learner-1',
      { status: 'SUSPENDED' },
      adminUser,
    );

    expect(res.status).toBe(UserStatus.SUSPENDED);
    expect(mockSyncClerkMetadata).toHaveBeenCalledWith(
      'clerk-learner-1',
      Role.LEARNER,
      UserStatus.SUSPENDED,
    );
  });

  it('approves a pending instructor and syncs Clerk metadata', async () => {
    mockInstructorFindFirst.mockResolvedValue({
      id: 'prof-1',
      userId: 'user-inst-1',
      status: InstructorStatus.PENDING,
      user: {
        id: 'user-inst-1',
        clerkId: 'clerk-inst-1',
        firstName: 'Bola',
        lastName: 'James',
        email: 'bola@studio.ng',
        role: Role.INSTRUCTOR,
        status: UserStatus.ACTIVE,
        deletedAt: null,
      },
    });
    mockInstructorUpdate.mockResolvedValue({
      id: 'prof-1',
      status: InstructorStatus.APPROVED,
    });
    mockUserUpdate.mockResolvedValue({
      id: 'user-inst-1',
      clerkId: 'clerk-inst-1',
      firstName: 'Bola',
      lastName: 'James',
      email: 'bola@studio.ng',
      role: Role.INSTRUCTOR,
      status: UserStatus.ACTIVE,
    });

    const res = await controller.approveInstructor('user-inst-1');

    expect(res.instructorStatus).toBe(InstructorStatus.APPROVED);
    expect(mockSyncClerkMetadata).toHaveBeenCalledWith(
      'clerk-inst-1',
      Role.INSTRUCTOR,
      UserStatus.ACTIVE,
    );
  });

  it('rejects an instructor application without deleting the user account', async () => {
    mockInstructorFindFirst.mockResolvedValue({
      id: 'prof-1',
      userId: 'user-inst-1',
      user: { deletedAt: null, status: UserStatus.ACTIVE },
    });
    mockInstructorUpdate.mockResolvedValue({
      id: 'prof-1',
      status: InstructorStatus.SUSPENDED,
    });

    const res = await controller.rejectInstructor('prof-1', {
      reason: 'Incomplete portfolio',
    });

    expect(res.instructorStatus).toBe(InstructorStatus.SUSPENDED);
    expect(res.reason).toBe('Incomplete portfolio');
  });

  it('throws NotFoundException when instructor application does not exist', async () => {
    mockInstructorFindFirst.mockResolvedValue(null);

    await expect(controller.approveInstructor('missing-id')).rejects.toThrow(
      NotFoundException,
    );
  });
});
