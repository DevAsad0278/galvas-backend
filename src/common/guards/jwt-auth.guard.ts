import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AppError } from '../errors/app-error';
import { RequestWithContext } from '../middleware/request-id.middleware';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  email: string;
  type: 'access';
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const token = this.extractToken(req);
    if (!token) {
      throw new AppError('UNAUTHORIZED', 'Authentication is required.', HttpStatus.UNAUTHORIZED);
    }

    let payload: AccessTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AccessTokenPayload>(token, {
        secret: this.configService.get<string>('jwtAccessSecret'),
      });
    } catch {
      throw new AppError('UNAUTHORIZED', 'Invalid or expired access token.', HttpStatus.UNAUTHORIZED);
    }

    if (payload.type !== 'access' || !payload.sub || !payload.sid) {
      throw new AppError('UNAUTHORIZED', 'Invalid access token payload.', HttpStatus.UNAUTHORIZED);
    }

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      select: { id: true, userId: true, revokedAt: true, expiresAt: true },
    });
    if (
      !session ||
      session.userId !== payload.sub ||
      session.revokedAt !== null ||
      session.expiresAt <= new Date()
    ) {
      throw new AppError('UNAUTHORIZED', 'Session is revoked or expired.', HttpStatus.UNAUTHORIZED);
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: {
                  include: { permission: true },
                },
              },
            },
          },
        },
      },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new AppError('UNAUTHORIZED', 'User account is inactive or suspended.', HttpStatus.UNAUTHORIZED);
    }

    const roles = user.userRoles.map((ur) => ur.role.code);
    const permissionSet = new Set<string>();
    for (const ur of user.userRoles) {
      for (const rp of ur.role.rolePermissions) {
        permissionSet.add(rp.permission.code);
      }
    }

    req.user = {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      roles,
      permissions: Array.from(permissionSet),
      sessionId: session.id,
    };

    return true;
  }

  private extractToken(req: RequestWithContext): string | null {
    const cookieToken = req.cookies?.access_token as string | undefined;
    if (cookieToken && typeof cookieToken === 'string') {
      return cookieToken;
    }
    const authHeader = req.header('authorization');
    if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
      return authHeader.slice(7).trim();
    }
    return null;
  }
}
