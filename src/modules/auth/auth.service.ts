import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { Role, UserStatus, InstructorStatus, Prisma } from '@prisma/client';
import { createClerkClient } from '@clerk/backend';
import { Webhook } from 'svix';
import { PrismaService } from '../prisma/prisma.service.js';

export type ProfileStatus =
  | 'PENDING_ONBOARDING'
  | 'PENDING_APPROVAL'
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DELETED';

interface ClerkEmailAddress {
  email_address: string;
  id: string;
}

interface ClerkWebhookUserData {
  id: string;
  email_addresses?: ClerkEmailAddress[];
  first_name?: string | null;
  last_name?: string | null;
  image_url?: string | null;
  public_metadata?: {
    role?: string;
  };
  unsafe_metadata?: {
    role?: string;
  };
}

interface NewUserInput {
  clerkId: string;
  email: string;
  firstName: string;
  lastName: string;
  avatarUrl: string | null;
  role: Role;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly clerk = createClerkClient({
    secretKey: process.env.CLERK_SECRET_KEY,
  });

  constructor(private readonly prisma: PrismaService) {}

  getHealth() {
    return { status: 'ok', module: 'auth' };
  }

  /**
   * Resolve a role strictly from Clerk's trusted `public_metadata` / `publicMetadata`
   * (editable only from the Clerk Dashboard or Backend API using CLERK_SECRET_KEY).
   */
  private resolveTrustedPublicRole(rawRole: unknown): Role | undefined {
    if (typeof rawRole !== 'string') return undefined;
    switch (rawRole.toUpperCase()) {
      case 'ADMIN':
        return Role.ADMIN;
      case 'INSTRUCTOR':
        return Role.INSTRUCTOR;
      case 'LEARNER':
        return Role.LEARNER;
      default:
        return undefined;
    }
  }

  private resolveSafeSignupRole(
    publicRole: unknown,
    unsafeRole: unknown,
  ): Role {
    // Trusted Clerk publicMetadata (Dashboard/Backend-only) may assign any valid role, including ADMIN.
    const trusted = this.resolveTrustedPublicRole(publicRole);
    if (trusted) {
      return trusted;
    }

    // SECURITY: Client-writable unsafeMetadata can NEVER self-assign ADMIN.
    if (
      typeof unsafeRole === 'string' &&
      unsafeRole.toUpperCase() === 'INSTRUCTOR'
    ) {
      return Role.INSTRUCTOR;
    }
    return Role.LEARNER;
  }

  private buildArchivedEmail(originalEmail: string, userId: string): string {
    if (originalEmail.startsWith('deleted_')) {
      return originalEmail;
    }
    return `deleted_${Date.now()}_${userId.slice(0, 8)}_${originalEmail}`;
  }

  private isUniqueConstraintError(err: unknown): boolean {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002'
    ) {
      return true;
    }
    return (
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === 'P2002'
    );
  }

  private isClerkNotFoundError(err: unknown): boolean {
    if (typeof err !== 'object' || err === null) return false;
    if ('status' in err && (err as { status?: unknown }).status === 404) {
      return true;
    }
    const errors =
      'errors' in err && Array.isArray((err as { errors?: unknown }).errors)
        ? (err as { errors: Array<{ code?: string }> }).errors
        : [];
    return errors.some(
      (e) => e.code === 'resource_not_found' || e.code === 'user_not_found',
    );
  }

  private buildCreateUserData(input: NewUserInput) {
    return {
      clerkId: input.clerkId,
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      avatarUrl: input.avatarUrl,
      role: input.role,
      status: UserStatus.ACTIVE,
      learnerProfile: {
        create: {
          totalXp: 0,
          currentLevel: 1,
          streakDays: 0,
        },
      },
      streakRecord: {
        create: {
          currentStreak: 0,
          longestStreak: 0,
        },
      },
      ...(input.role === Role.INSTRUCTOR
        ? {
            instructorProfile: {
              create: {
                status: InstructorStatus.PENDING,
              },
            },
          }
        : {}),
    };
  }

  /**
   * Single unified user creation path shared by `user.created` webhook and `provisionUser`.
   * Zero extra queries on the happy path; reconciles `clerkId` races and deleted/stale
   * email collisions lazily only when Postgres raises P2002.
   */
  private async createUserWithReconciliation(input: NewUserInput) {
    try {
      return await this.prisma.user.create({
        data: this.buildCreateUserData(input),
      });
    } catch (err) {
      if (!this.isUniqueConstraintError(err)) {
        throw err;
      }

      // 1. Concurrent creation race (webhook + /auth/provision ran simultaneously)
      const racedByClerkId = await this.prisma.user.findUnique({
        where: { clerkId: input.clerkId },
      });
      if (racedByClerkId) {
        return racedByClerkId;
      }

      // 2. Email collision against an older DB row
      const existingByEmail = await this.prisma.user.findUnique({
        where: { email: input.email },
      });
      if (!existingByEmail) {
        throw err;
      }

      let canRelease =
        existingByEmail.deletedAt !== null ||
        existingByEmail.status === UserStatus.DELETED;

      if (!canRelease) {
        // Verify against Clerk (source of truth) in case a user.deleted webhook was missed
        try {
          const oldClerkUser = await this.clerk.users.getUser(
            existingByEmail.clerkId,
          );
          canRelease = !oldClerkUser;
        } catch (clerkErr) {
          if (this.isClerkNotFoundError(clerkErr)) {
            canRelease = true;
          } else {
            throw clerkErr;
          }
        }
      }

      if (!canRelease) {
        throw new ConflictException({
          code: 'EMAIL_ALREADY_IN_USE',
          message:
            'An active or suspended account with this email already exists.',
        });
      }

      await this.prisma.user.update({
        where: { id: existingByEmail.id },
        data: {
          status: UserStatus.DELETED,
          deletedAt: existingByEmail.deletedAt ?? new Date(),
          email: this.buildArchivedEmail(
            existingByEmail.email,
            existingByEmail.id,
          ),
        },
      });

      this.logger.warn(
        `Archived stale/deleted user ${existingByEmail.id} (${existingByEmail.clerkId}) to free email for ${input.clerkId}`,
      );

      return this.prisma.user.create({
        data: this.buildCreateUserData(input),
      });
    }
  }

  async syncClerkMetadata(clerkId: string, role: Role, status: UserStatus) {
    try {
      await this.clerk.users.updateUserMetadata(clerkId, {
        publicMetadata: { role, status },
      });
      this.logger.log(
        `Synced role ${role} and status ${status} to Clerk publicMetadata for ${clerkId}`,
      );
    } catch (syncErr) {
      this.logger.warn(
        `Could not sync metadata to Clerk for user ${clerkId}: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
      );
    }
  }

  /**
   * Handle incoming Clerk webhooks with Svix signature verification.
   * Syncs user lifecycle (create, update, delete) to PostgreSQL.
   */
  async handleClerkWebhook(
    payload: string | Buffer,
    headers: Record<string, string>,
  ) {
    const webhookSecret = process.env.CLERK_WEBHOOK_SECRET;

    if (!webhookSecret || webhookSecret.includes('placeholder')) {
      this.logger.warn('Clerk webhook secret is in stub/placeholder mode');
      return { synced: true, mode: 'stub' };
    }

    let evt: { type: string; data: unknown };

    try {
      const wh = new Webhook(webhookSecret);
      const payloadString =
        typeof payload === 'string' ? payload : payload.toString('utf-8');
      evt = wh.verify(payloadString, headers) as {
        type: string;
        data: unknown;
      };
    } catch (err) {
      this.logger.error('Failed to verify Clerk webhook signature', err);
      throw new BadRequestException({
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'Webhook signature verification failed',
      });
    }

    this.logger.log(`Processing Clerk webhook event: ${evt.type}`);

    switch (evt.type) {
      case 'user.created': {
        const data = evt.data as ClerkWebhookUserData;
        const clerkId = data.id;
        const primaryEmail = data.email_addresses?.[0]?.email_address;

        if (!primaryEmail) {
          this.logger.error(`Clerk user ${clerkId} has no email address`);
          throw new BadRequestException({
            code: 'EMAIL_REQUIRED',
            message: 'User must have an email address',
          });
        }

        const existingUser = await this.prisma.user.findUnique({
          where: { clerkId },
        });

        if (existingUser) {
          this.logger.warn(`User with clerkId ${clerkId} already exists`);
          return { synced: true, message: 'User already exists' };
        }

        const role = this.resolveSafeSignupRole(
          data.public_metadata?.role,
          data.unsafe_metadata?.role,
        );

        const created = await this.createUserWithReconciliation({
          clerkId,
          email: primaryEmail,
          firstName: data.first_name || '',
          lastName: data.last_name || '',
          avatarUrl: data.image_url || null,
          role,
        });

        await this.syncClerkMetadata(clerkId, created.role, created.status);

        this.logger.log(
          `Created user ${primaryEmail} from Clerk webhook with role ${created.role}`,
        );
        return { synced: true };
      }

      case 'user.updated': {
        const data = evt.data as ClerkWebhookUserData;
        const clerkId = data.id;
        const primaryEmail = data.email_addresses?.[0]?.email_address;
        // Only sync role changes from trusted Clerk public_metadata (Dashboard/Backend-only).
        // Client-writable unsafe_metadata is ignored on updates to prevent privilege escalation.
        const updatedRole = this.resolveTrustedPublicRole(
          data.public_metadata?.role,
        );

        await this.prisma.user.updateMany({
          where: { clerkId },
          data: {
            ...(primaryEmail ? { email: primaryEmail } : {}),
            firstName: data.first_name || '',
            lastName: data.last_name || '',
            avatarUrl: data.image_url || null,
            ...(updatedRole ? { role: updatedRole } : {}),
          },
        });

        this.logger.log(`Updated user ${clerkId} from Clerk webhook`);
        return { synced: true };
      }

      case 'user.deleted': {
        const data = evt.data as { id: string };
        const clerkId = data.id;

        const user = await this.prisma.user.findUnique({
          where: { clerkId },
        });

        if (user) {
          await this.prisma.user.update({
            where: { id: user.id },
            data: {
              deletedAt: user.deletedAt ?? new Date(),
              status: UserStatus.DELETED,
              email: this.buildArchivedEmail(user.email, user.id),
            },
          });
        }

        this.logger.log(
          `Soft-deleted user ${clerkId} (status=DELETED, email archived) from Clerk webhook`,
        );
        return { synced: true };
      }

      default:
        this.logger.log(`Unhandled Clerk webhook event type: ${evt.type}`);
        return { synced: true, unhandled: true };
    }
  }

  /**
   * Return authenticated user profile.
   */
  async getMe(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        learnerProfile: true,
        instructorProfile: true,
      },
    });

    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User profile not found',
      });
    }

    let profileStatus: ProfileStatus;

    if (user.status === UserStatus.DELETED || user.deletedAt !== null) {
      profileStatus = 'DELETED';
    } else if (user.status === UserStatus.SUSPENDED) {
      profileStatus = 'SUSPENDED';
    } else if (user.role === Role.ADMIN) {
      profileStatus = 'ACTIVE';
    } else if (user.role === Role.INSTRUCTOR) {
      const inst = user.instructorProfile;
      if (!inst || !inst.bio) {
        profileStatus = 'PENDING_ONBOARDING';
      } else if (inst.status === InstructorStatus.APPROVED) {
        profileStatus = 'ACTIVE';
      } else if (inst.status === InstructorStatus.SUSPENDED) {
        profileStatus = 'SUSPENDED';
      } else {
        profileStatus = 'PENDING_APPROVAL';
      }
    } else {
      const learner = user.learnerProfile;
      if (!learner || !learner.careerGoal) {
        profileStatus = 'PENDING_ONBOARDING';
      } else {
        profileStatus = 'ACTIVE';
      }
    }

    return {
      id: user.id,
      clerkId: user.clerkId,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      status: user.status,
      profileStatus,
      avatarUrl: user.avatarUrl,
      learnerProfile: user.learnerProfile,
      instructorProfile: user.instructorProfile,
      createdAt: user.createdAt,
    };
  }

  /**
   * Update a user's role (Admin-only).
   * Syncs to both PostgreSQL and Clerk publicMetadata.
   */
  async updateUserRole(targetUserId: string, newRole: Role) {
    const user = await this.prisma.user.findUnique({
      where: { id: targetUserId },
    });

    if (!user) {
      throw new NotFoundException({
        code: 'USER_NOT_FOUND',
        message: 'User to update was not found',
      });
    }

    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { role: newRole },
    });

    try {
      await this.clerk.users.updateUserMetadata(user.clerkId, {
        publicMetadata: { role: newRole },
      });
      this.logger.log(`Synced role ${newRole} for clerkId ${user.clerkId}`);
    } catch (err) {
      this.logger.error(
        `Failed to sync role to Clerk for user ${user.clerkId}`,
        err,
      );
    }

    return {
      id: updated.id,
      email: updated.email,
      role: updated.role,
      updatedAt: updated.updatedAt,
    };
  }

  /**
   * Synchronously and idempotently provision a user during sign-up before token minting.
   */
  async provisionUser(clerkId: string) {
    this.logger.log(`JIT provision requested for clerkId: ${clerkId}`);

    const existingDbUser = await this.prisma.user.findUnique({
      where: { clerkId },
    });

    let clerkUser;
    try {
      clerkUser = await this.clerk.users.getUser(clerkId);
    } catch (err) {
      this.logger.error(`Failed to fetch user from Clerk for ${clerkId}:`, err);
      throw new NotFoundException({
        code: 'CLERK_USER_NOT_FOUND',
        message: `User ${clerkId} does not exist in Clerk`,
      });
    }

    if (!clerkUser) {
      throw new NotFoundException({
        code: 'CLERK_USER_NOT_FOUND',
        message: `User ${clerkId} does not exist in Clerk`,
      });
    }

    if (existingDbUser) {
      this.logger.log(
        `User with clerkId ${clerkId} already exists in DB (role=${existingDbUser.role}, status=${existingDbUser.status})`,
      );

      await this.syncClerkMetadata(
        clerkId,
        existingDbUser.role,
        existingDbUser.status,
      );

      return {
        success: true,
        message: 'User already provisioned',
        role: existingDbUser.role,
        status: existingDbUser.status,
      };
    }

    const primaryEmail =
      clerkUser.emailAddresses?.find(
        (e) => e.id === clerkUser.primaryEmailAddressId,
      )?.emailAddress || clerkUser.emailAddresses?.[0]?.emailAddress;

    if (!primaryEmail) {
      throw new BadRequestException({
        code: 'EMAIL_REQUIRED',
        message: 'User must have an email address in Clerk to be provisioned',
      });
    }

    const role = this.resolveSafeSignupRole(
      (clerkUser.publicMetadata as Record<string, unknown> | undefined)?.role,
      (clerkUser.unsafeMetadata as Record<string, unknown> | undefined)?.role,
    );

    const newUser = await this.createUserWithReconciliation({
      clerkId,
      email: primaryEmail,
      firstName: clerkUser.firstName || '',
      lastName: clerkUser.lastName || '',
      avatarUrl: clerkUser.imageUrl || null,
      role,
    });

    await this.syncClerkMetadata(clerkId, newUser.role, newUser.status);

    return {
      success: true,
      message: 'User provisioned successfully',
      role: newUser.role,
      status: newUser.status,
    };
  }
}
