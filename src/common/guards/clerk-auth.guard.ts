import {
  Injectable,
  CanActivate,
  ExecutionContext,
  UnauthorizedException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { verifyToken } from '@clerk/backend';
import { UserStatus } from '@prisma/client';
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

      const user = await this.prisma.user.findUnique({
        where: { clerkId },
      });

      if (!user) {
        if (isPublic) {
          return true;
        }
        throw new UnauthorizedException({
          code: 'USER_NOT_PROVISIONED',
          message: 'User account has not been provisioned yet.',
        });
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
      if (
        err instanceof ForbiddenException ||
        err instanceof UnauthorizedException
      ) {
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
