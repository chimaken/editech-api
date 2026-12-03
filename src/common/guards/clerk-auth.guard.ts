import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createClerkClient, verifyToken } from '@clerk/backend';
import { Role, UserStatus, Prisma } from '@prisma/client';
import { Request } from 'express';
import { PrismaService } from '../../modules/prisma/prisma.service.js';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator.js';
import { AuthenticatedUser } from '../decorators/current-user.decorator.js';

@Injectable()
export class ClerkAuthGuard implements CanActivate {
  private readonly logger = new Logger(ClerkAuthGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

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

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const request = context.switchToHttp().getRequest<Request>();
    const authHeader = request.headers.authorization;

    if (!authHeader?.startsWith('Bearer ')) {
      if (isPublic) {
        return true;
      }
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Missing or invalid auth token',
      });
    }

    const token = authHeader.substring(7).trim();

    try {
      const secretKey = process.env.CLERK_SECRET_KEY;
      if (!secretKey) {
        throw new Error('CLERK_SECRET_KEY is not configured');
      }

      const verified = await verifyToken(token, { secretKey });
      const claims = verified as Record<string, unknown>;
      const clerkId = (claims.id as string) || verified.sub;

      if (!clerkId) {
        throw new UnauthorizedException({
          code: 'UNAUTHORIZED',
          message: 'Token does not contain a valid user id',
        });
      }

      // Resolve user from Postgres database
      let user = await this.prisma.user.findUnique({
        where: { clerkId },
      });

      // Auto-provision if user exists in Clerk but hasn't synced via webhook/provision yet
      if (!user) {
        const clerk = createClerkClient({ secretKey });
        const email =
          (claims.email as string) || `${clerkId}@createch.placeholder`;
        const firstName = (claims.firstName as string) || '';
        const lastName = (claims.lastName as string) || '';
        const rawRole = (claims.role as string)?.toUpperCase();
        const role = rawRole === 'INSTRUCTOR' ? Role.INSTRUCTOR : Role.LEARNER;

        // Release email if held by an old deleted or stale Clerk user
        const existingByEmail = await this.prisma.user.findUnique({
          where: { email },
        });
        if (existingByEmail && existingByEmail.clerkId !== clerkId) {
          let canRelease =
            existingByEmail.deletedAt !== null ||
            existingByEmail.status === UserStatus.DELETED;

          if (!canRelease) {
            try {
              const oldClerkUser = await clerk.users.getUser(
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

          if (canRelease) {
            const archivedEmail = existingByEmail.email.startsWith('deleted_')
              ? existingByEmail.email
              : `deleted_${Date.now()}_${existingByEmail.id.slice(0, 8)}_${existingByEmail.email}`;
            await this.prisma.user.update({
              where: { id: existingByEmail.id },
              data: {
                status: UserStatus.DELETED,
                deletedAt: existingByEmail.deletedAt ?? new Date(),
                email: archivedEmail,
              },
            });
          } else {
            throw new ForbiddenException({
              code: 'EMAIL_ALREADY_IN_USE',
              message:
                'An active or suspended account with this email already exists.',
            });
          }
        }

        try {
          user = await this.prisma.user.create({
            data: {
              clerkId,
              email,
              firstName,
              lastName,
              role,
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

          // Heal missing publicMetadata on Clerk if the user arrived without role/status claims
          if (!claims.status || !claims.role) {
            clerk.users
              .updateUserMetadata(clerkId, {
                publicMetadata: {
                  role: user.role,
                  status: user.status,
                },
              })
              .catch((metaErr: unknown) => {
                this.logger.warn(
                  `Could not heal Clerk publicMetadata for ${clerkId}: ${metaErr instanceof Error ? metaErr.message : String(metaErr)}`,
                );
              });
          }
        } catch (createErr) {
          if (
            createErr instanceof Prisma.PrismaClientKnownRequestError &&
            createErr.code === 'P2002'
          ) {
            const raced = await this.prisma.user.findUnique({
              where: { clerkId },
            });
            if (raced) {
              user = raced;
            } else {
              throw createErr;
            }
          } else {
            throw createErr;
          }
        }
      }

      if (user.status === UserStatus.DELETED || user.deletedAt !== null) {
        throw new ForbiddenException({
          code: 'USER_DELETED',
          message: 'This account has been deleted.',
        });
      }

      if (user.status === UserStatus.SUSPENDED) {
        throw new ForbiddenException({
          code: 'USER_SUSPENDED',
          message: 'Your account has been suspended.',
        });
      }

      const authenticatedUser: AuthenticatedUser = {
        id: user.id,
        clerkId: user.clerkId,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        status: user.status,
        avatarUrl: user.avatarUrl,
      };

      request.user = authenticatedUser;
      return true;
    } catch (err) {
      if (err instanceof ForbiddenException) {
        throw err;
      }

      if (isPublic) {
        return true;
      }

      this.logger.warn(
        `Auth token verification failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new UnauthorizedException({
        code: 'UNAUTHORIZED',
        message: 'Missing or invalid auth token',
      });
    }
  }
}
