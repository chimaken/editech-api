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

  private buildArchivedEmail(originalEmail: string, userId: string): string {
    if (originalEmail.startsWith('deleted_')) {
      return originalEmail;
    }
    return `deleted_${Date.now()}_${userId.slice(0, 8)}_${originalEmail}`;
  }

  private isClerkNotFoundError(err: unknown): boolean {
    if (typeof err !== 'object' || err === null) return false;
    const status =
      'status' in err ? (err as { status?: unknown }).status : undefined;
    if (status === 404) return true;
    const errors =
      'errors' in err && Array.isArray((err as { errors?: unknown }).errors)
        ? (err as { errors: Array<{ code?: string }> }).errors
        : [];
    return errors.some(
      (e) => e.code === 'resource_not_found' || e.code === 'user_not_found',
    );
  }

  /**
   * Releases an email held by a deleted or stale DB row whose Clerk account no longer exists.
   * Preserves the old DB row (status=DELETED, archived email) for audit/payment integrity,
   * while refusing to overwrite an active or admin-suspended Clerk user.
   */
  async releaseStaleEmailIfDeleted(
    email: string,
    incomingClerkId: string,
  ): Promise<void> {
    const existingByEmail = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!existingByEmail || existingByEmail.clerkId === incomingClerkId) {
      return;
    }

    const alreadyDeleted =
      existingByEmail.deletedAt !== null ||
      existingByEmail.status === UserStatus.DELETED;

    if (alreadyDeleted) {
      const archivedEmail = this.buildArchivedEmail(
        existingByEmail.email,
        existingByEmail.id,
      );
      await this.prisma.user.update({
        where: { id: existingByEmail.id },
        data: {
          status: UserStatus.DELETED,
          deletedAt: existingByEmail.deletedAt ?? new Date(),
          email: archivedEmail,
        },
      });
      this.logger.log(
        `Archived email on deleted DB user ${existingByEmail.id} (${existingByEmail.clerkId}) to allow re-registration for ${incomingClerkId}`,
      );
      return;
    }

    // Old row is not marked deleted in DB — verify against Clerk (source of truth)
    let oldStillExistsInClerk = true;
    try {
      const oldClerkUser = await this.clerk.users.getUser(
        existingByEmail.clerkId,
      );
      oldStillExistsInClerk = Boolean(oldClerkUser);
    } catch (err) {
      if (this.isClerkNotFoundError(err)) {
        oldStillExistsInClerk = false;
      } else {
        this.logger.error(
          `Failed to verify existing Clerk user ${existingByEmail.clerkId} during email collision check`,
          err,
        );
        throw err;
      }
    }

    if (!oldStillExistsInClerk) {
      const archivedEmail = this.buildArchivedEmail(
        existingByEmail.email,
        existingByEmail.id,
      );
      await this.prisma.user.update({
        where: { id: existingByEmail.id },
        data: {
          status: UserStatus.DELETED,
          deletedAt: new Date(),
          email: archivedEmail,
        },
      });
      this.logger.warn(
        `Marked stale DB user ${existingByEmail.id} (old clerkId ${existingByEmail.clerkId} absent from Clerk) as DELETED and released email for ${incomingClerkId}`,
      );
      return;
    }

    throw new ConflictException({
      code: 'EMAIL_ALREADY_IN_USE',
      message: 'An active or suspended account with this email already exists.',
    });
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

        // Release email if previously held by a deleted/stale Clerk user
        await this.releaseStaleEmailIfDeleted(primaryEmail, clerkId);

        // SECURITY: ADMIN role is strictly prohibited from webhook assignment.
        // It can only be assigned directly in the database or via an authenticated Admin API endpoint.
        const rawRole =
          data.public_metadata?.role || data.unsafe_metadata?.role;
        let role: Role = Role.LEARNER;
        if (typeof rawRole === 'string') {
          const upper = rawRole.toUpperCase();
          if (upper === 'INSTRUCTOR') {
            role = Role.INSTRUCTOR;
          }
          // Any attempt to set ADMIN or invalid roles is ignored and defaults to LEARNER.
        }

        const status = UserStatus.ACTIVE;

        try {
          await this.prisma.user.create({
            data: {
              clerkId,
              email: primaryEmail,
              firstName: data.first_name || '',
              lastName: data.last_name || '',
              avatarUrl: data.image_url || null,
              role,
              status,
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
              ...(role === Role.INSTRUCTOR
                ? {
                    instructorProfile: {
                      create: {
                        status: 'PENDING',
                      },
                    },
                  }
                : {}),
            },
          });
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            const raced = await this.prisma.user.findUnique({
              where: { clerkId },
            });
            if (raced) {
              return { synced: true, message: 'User already exists' };
            }
          }
          throw err;
        }

        // Ensure role and status are written to Clerk publicMetadata so JWT tokens contain them
        try {
          await this.clerk.users.updateUserMetadata(clerkId, {
            publicMetadata: {
              role,
              status,
            },
          });
          this.logger.log(
            `Synced role ${role} and status ${status} to Clerk publicMetadata for ${clerkId}`,
          );
        } catch (syncErr) {
          this.logger.warn(
            `Could not sync metadata to Clerk for user ${clerkId}: ${syncErr}`,
          );
        }

        this.logger.log(
          `Created user ${primaryEmail} from Clerk webhook with role ${role}`,
        );
        return { synced: true };
      }

      case 'user.updated': {
        const data = evt.data as ClerkWebhookUserData;
        const clerkId = data.id;
        const primaryEmail = data.email_addresses?.[0]?.email_address;
        const updatedRawRole =
          data.public_metadata?.role || data.unsafe_metadata?.role;
        let updatedRole: Role | undefined;
        if (typeof updatedRawRole === 'string') {
          const upper = updatedRawRole.toUpperCase();
          // SECURITY: Only allow safe role updates via webhook; never allow escalation to ADMIN.
          if (upper === 'INSTRUCTOR') {
            updatedRole = Role.INSTRUCTOR;
          } else if (upper === 'LEARNER') {
            updatedRole = Role.LEARNER;
          }
        }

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

        // Soft-delete with explicit DELETED status and archive email so the address can re-register cleanly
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
      // Default / LEARNER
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

    // 1. Update in local Postgres database
    const updated = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { role: newRole },
    });

    // 2. Sync to Clerk's publicMetadata so role is baked into future session tokens
    try {
      await this.clerk.users.updateUserMetadata(user.clerkId, {
        publicMetadata: {
          role: newRole,
        },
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
   * Order of execution:
   * 1. Check if user already exists in DB by clerkId.
   * 2. Query Clerk for the user. If not in Clerk, throw NotFoundException.
   * 3. If user exists in DB, preserve their real status and sync Clerk publicMetadata.
   * 4. If user does not exist in DB, release email if held by a deleted/stale Clerk user,
   *    create user in DB, and update Clerk publicMetadata with role and status ACTIVE.
   */
  async provisionUser(clerkId: string) {
    this.logger.log(`JIT provision requested for clerkId: ${clerkId}`);

    // Step 1: Check if user exists in PostgreSQL
    const existingDbUser = await this.prisma.user.findUnique({
      where: { clerkId },
    });

    // Step 2: Query Clerk. If user does not exist in Clerk, throw an error.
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

    // Step 3: If already in DB, sync Clerk publicMetadata preserving the user's real DB status
    if (existingDbUser) {
      this.logger.log(
        `User with clerkId ${clerkId} already exists in DB with role ${existingDbUser.role} and status ${existingDbUser.status}`,
      );

      try {
        await this.clerk.users.updateUserMetadata(clerkId, {
          publicMetadata: {
            role: existingDbUser.role,
            status: existingDbUser.status,
          },
        });
      } catch (syncErr) {
        this.logger.warn(
          `Could not update Clerk metadata for existing user ${clerkId}: ${syncErr}`,
        );
      }

      return {
        success: true,
        message: 'User already provisioned',
        role: existingDbUser.role,
        status: existingDbUser.status,
      };
    }

    // Step 4: User is not in DB yet. Extract details from Clerk (Clerk is source of truth)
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

    // Free email if held by an old soft-deleted or stale (deleted-in-Clerk) DB user
    await this.releaseStaleEmailIfDeleted(primaryEmail, clerkId);

    // Determine role from metadata (barring ADMIN)
    const rawRole =
      (clerkUser.publicMetadata as Record<string, unknown> | undefined)?.role ||
      (clerkUser.unsafeMetadata as Record<string, unknown> | undefined)?.role;

    let role: Role = Role.LEARNER;
    if (typeof rawRole === 'string') {
      const upper = rawRole.toUpperCase();
      if (upper === 'INSTRUCTOR') {
        role = Role.INSTRUCTOR;
      }
      // Any attempt to set ADMIN or invalid roles is ignored and defaults to LEARNER.
    }

    const status = UserStatus.ACTIVE;

    // Create user in PostgreSQL (handle concurrent creation race with user.created webhook)
    let newUser;
    try {
      newUser = await this.prisma.user.create({
        data: {
          clerkId,
          email: primaryEmail,
          firstName: clerkUser.firstName || '',
          lastName: clerkUser.lastName || '',
          avatarUrl: clerkUser.imageUrl || null,
          role,
          status,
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
          ...(role === Role.INSTRUCTOR
            ? {
                instructorProfile: {
                  create: {
                    status: 'PENDING',
                  },
                },
              }
            : {}),
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.user.findUnique({ where: { clerkId } });
        if (raced) {
          newUser = raced;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }

    // Write role and status to Clerk publicMetadata so the JWT token minted on finalize() will include them
    try {
      await this.clerk.users.updateUserMetadata(clerkId, {
        publicMetadata: {
          role: newUser.role,
          status: newUser.status,
        },
      });
      this.logger.log(
        `Synced role ${newUser.role} and status ${newUser.status} to Clerk publicMetadata for ${clerkId}`,
      );
    } catch (syncErr) {
      this.logger.error(
        `Failed to sync metadata to Clerk for ${clerkId}: ${syncErr}`,
      );
    }

    return {
      success: true,
      message: 'User provisioned successfully',
      role: newUser.role,
      status: newUser.status,
    };
  }
}
