import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InstructorStatus, Prisma, Role, UserStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthService } from '../auth/auth.service.js';
import type {
  AdminMutableUserStatus,
  AdminUsersQueryDto,
} from './dto/admin-users-query.dto.js';

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
  ) {}

  private formatFullName(firstName: string, lastName: string): string {
    return `${firstName} ${lastName}`.trim() || 'Unknown';
  }

  /**
   * GET /api/v1/admin/users
   * Lists platform users with role/status/search filters and pending instructor counts.
   */
  async listUsers(query: AdminUsersQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;
    const term = query.search?.trim();

    const baseWhere: Prisma.UserWhereInput = {
      deletedAt: null,
      status: { not: UserStatus.DELETED },
    };

    const pendingInstructorClause: Prisma.UserWhereInput = {
      role: Role.INSTRUCTOR,
      instructorProfile: {
        is: { status: InstructorStatus.PENDING, deletedAt: null },
      },
    };

    const andConditions: Prisma.UserWhereInput[] = [baseWhere];

    if (query.role) {
      andConditions.push({ role: query.role });
    }

    if (query.status === 'PENDING') {
      andConditions.push({
        OR: [{ status: UserStatus.PENDING }, pendingInstructorClause],
      });
    } else if (query.status === 'SUSPENDED') {
      andConditions.push({ status: UserStatus.SUSPENDED });
    } else if (query.status === 'ACTIVE') {
      andConditions.push({
        status: UserStatus.ACTIVE,
        NOT: pendingInstructorClause,
      });
    }

    if (term) {
      andConditions.push({
        OR: [
          { firstName: { contains: term, mode: 'insensitive' } },
          { lastName: { contains: term, mode: 'insensitive' } },
          { email: { contains: term, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.UserWhereInput = { AND: andConditions };

    const [roleGroups, suspendedCount, pendingInstructors, total, users] =
      await Promise.all([
        this.prisma.user.groupBy({
          by: ['role'],
          where: baseWhere,
          _count: { id: true },
        }),
        this.prisma.user.count({
          where: { ...baseWhere, status: UserStatus.SUSPENDED },
        }),
        this.prisma.user.count({
          where: {
            AND: [
              baseWhere,
              {
                OR: [{ status: UserStatus.PENDING }, pendingInstructorClause],
              },
            ],
          },
        }),
        this.prisma.user.count({ where }),
        this.prisma.user.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' },
          select: {
            id: true,
            clerkId: true,
            firstName: true,
            lastName: true,
            email: true,
            avatarUrl: true,
            role: true,
            status: true,
            createdAt: true,
            instructorProfile: {
              select: {
                status: true,
                expertise: true,
                bio: true,
                _count: {
                  select: {
                    courses: { where: { deletedAt: null } },
                  },
                },
              },
            },
            _count: {
              select: {
                enrolments: true,
              },
            },
          },
        }),
      ]);

    const counts = {
      total: 0,
      learners: 0,
      instructors: 0,
      admins: 0,
      suspended: suspendedCount,
      pendingInstructors,
    };

    for (const g of roleGroups) {
      counts.total += g._count.id;
      if (g.role === Role.LEARNER) counts.learners = g._count.id;
      else if (g.role === Role.INSTRUCTOR) counts.instructors = g._count.id;
      else if (g.role === Role.ADMIN) counts.admins = g._count.id;
    }

    const items = users.map((u) => {
      const instructorStatus = u.instructorProfile?.status ?? null;
      let displayStatus: 'ACTIVE' | 'SUSPENDED' | 'PENDING' = 'ACTIVE';
      if (u.status === UserStatus.SUSPENDED) {
        displayStatus = 'SUSPENDED';
      } else if (
        u.status === UserStatus.PENDING ||
        (u.role === Role.INSTRUCTOR &&
          instructorStatus === InstructorStatus.PENDING)
      ) {
        displayStatus = 'PENDING';
      }

      return {
        id: u.id,
        clerkId: u.clerkId,
        name: this.formatFullName(u.firstName, u.lastName),
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        avatarUrl: u.avatarUrl,
        role: u.role,
        status: u.status,
        instructorStatus,
        displayStatus,
        createdAt: u.createdAt,
        enrolmentsCount: u._count.enrolments,
        coursesCount: u.instructorProfile?._count.courses ?? 0,
        expertise: u.instructorProfile?.expertise ?? [],
        bio: u.instructorProfile?.bio ?? null,
      };
    });

    return {
      counts,
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  /**
   * PATCH /api/v1/admin/users/:id/status
   * Suspends or reactivates a user and syncs Clerk publicMetadata.
   */
  async updateUserStatus(
    targetUserId: string,
    adminUserId: string,
    status: AdminMutableUserStatus,
  ) {
    if (targetUserId === adminUserId && status === 'SUSPENDED') {
      throw new BadRequestException({
        code: 'CANNOT_SUSPEND_SELF',
        message: 'Administrators cannot suspend their own account.',
      });
    }

    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (
      !user ||
      user.deletedAt !== null ||
      user.status === UserStatus.DELETED
    ) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: `User '${targetUserId}' not found`,
      });
    }

    const targetStatus =
      status === 'SUSPENDED' ? UserStatus.SUSPENDED : UserStatus.ACTIVE;

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: { status: targetStatus },
    });

    await this.authService.syncClerkMetadata(
      updated.clerkId,
      updated.role,
      updated.status,
    );

    this.logger.log(
      `Admin ${adminUserId} set user ${updated.id} status to ${updated.status}`,
    );

    return {
      id: updated.id,
      email: updated.email,
      role: updated.role,
      status: updated.status,
      updatedAt: updated.updatedAt,
    };
  }

  /**
   * PATCH /api/v1/admin/instructors/:id/approve
   * Approves a pending instructor application by userId or instructorProfile.id.
   */
  async approveInstructor(id: string) {
    const profile = await this.prisma.instructorProfile.findFirst({
      where: {
        deletedAt: null,
        OR: [{ userId: id }, { id }],
      },
      include: {
        user: true,
      },
    });

    if (
      !profile ||
      profile.user.deletedAt !== null ||
      profile.user.status === UserStatus.DELETED
    ) {
      throw new NotFoundException({
        code: 'INSTRUCTOR_NOT_FOUND',
        message: `Instructor application '${id}' not found`,
      });
    }

    const [updatedProfile, updatedUser] = await this.prisma.$transaction([
      this.prisma.instructorProfile.update({
        where: { id: profile.id },
        data: { status: InstructorStatus.APPROVED },
      }),
      this.prisma.user.update({
        where: { id: profile.userId },
        data: {
          role: profile.user.role === Role.ADMIN ? Role.ADMIN : Role.INSTRUCTOR,
          status: UserStatus.ACTIVE,
        },
      }),
    ]);

    await this.authService.syncClerkMetadata(
      updatedUser.clerkId,
      updatedUser.role,
      updatedUser.status,
    );

    this.logger.log(
      `Admin approved instructor ${updatedProfile.id} (user ${updatedUser.id})`,
    );

    return {
      userId: updatedUser.id,
      instructorProfileId: updatedProfile.id,
      name: this.formatFullName(updatedUser.firstName, updatedUser.lastName),
      email: updatedUser.email,
      role: updatedUser.role,
      instructorStatus: updatedProfile.status,
      message: 'Instructor approved',
    };
  }

  /**
   * PATCH /api/v1/admin/instructors/:id/reject
   * Marks an instructor application SUSPENDED while preserving the user account.
   */
  async rejectInstructor(id: string, reason?: string) {
    const profile = await this.prisma.instructorProfile.findFirst({
      where: {
        deletedAt: null,
        OR: [{ userId: id }, { id }],
      },
      include: {
        user: true,
      },
    });

    if (
      !profile ||
      profile.user.deletedAt !== null ||
      profile.user.status === UserStatus.DELETED
    ) {
      throw new NotFoundException({
        code: 'INSTRUCTOR_NOT_FOUND',
        message: `Instructor application '${id}' not found`,
      });
    }

    const updatedProfile = await this.prisma.instructorProfile.update({
      where: { id: profile.id },
      data: { status: InstructorStatus.SUSPENDED },
    });

    this.logger.log(
      `Admin rejected instructor ${updatedProfile.id}${reason ? ` (reason: ${reason})` : ''}`,
    );

    return {
      userId: profile.userId,
      instructorProfileId: updatedProfile.id,
      instructorStatus: updatedProfile.status,
      reason: reason?.trim() || null,
      message: 'Instructor application rejected',
    };
  }
}
