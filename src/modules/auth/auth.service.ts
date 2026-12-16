import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { UserStatus } from '@prisma/client';
import { randomBytes, randomUUID } from 'crypto';
import { PrismaService } from '../../common/database/prisma.service';
import { AppError } from '../../common/errors/app-error';
import { AuthenticatedUser } from '../../common/middleware/request-id.middleware';
import { PasswordService } from '../../common/utils/password.service';
import { AuditService } from '../audit/audit.service';

export interface AuthTokensResult {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    displayName: string;
    roles: string[];
    permissions: string[];
  };
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly passwordService: PasswordService,
    private readonly auditService: AuditService,
  ) {}

  async login(
    emailInput: string,
    password: string,
    meta: { requestId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<AuthTokensResult> {
    const email = emailInput.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: {
        userRoles: {
          include: {
            role: {
              include: { rolePermissions: { include: { permission: true } } },
            },
          },
        },
      },
    });

    if (!user) {
      await this.auditService.record({
        actorUserId: null,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'user',
        entityId: email,
        afterData: { reason: 'USER_NOT_FOUND' },
        ...meta,
      });
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.', HttpStatus.UNAUTHORIZED);
    }

    if (user.status !== UserStatus.ACTIVE) {
      await this.auditService.record({
        actorUserId: user.id,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'user',
        entityId: user.id,
        afterData: { reason: 'USER_INACTIVE', status: user.status },
        ...meta,
      });
      throw new AppError('ACCOUNT_INACTIVE', 'Account is suspended or inactive.', HttpStatus.UNAUTHORIZED);
    }

    const valid = await this.passwordService.verify(user.passwordHash, password);
    if (!valid) {
      await this.auditService.record({
        actorUserId: user.id,
        action: 'AUTH_LOGIN_FAILED',
        entityType: 'user',
        entityId: user.id,
        afterData: { reason: 'INVALID_PASSWORD' },
        ...meta,
      });
      throw new AppError('INVALID_CREDENTIALS', 'Invalid email or password.', HttpStatus.UNAUTHORIZED);
    }

    const roles = user.userRoles.map((ur) => ur.role.code);
    const permissions = Array.from(
      new Set(
        user.userRoles.flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.code),
        ),
      ),
    );

    const refreshToken = randomBytes(48).toString('hex');
    const refreshTokenHash = this.passwordService.hashToken(refreshToken);
    const sessionId = randomUUID();
    const expiresAt = this.computeRefreshExpiry();

    await this.prisma.$transaction(async (tx) => {
      await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          refreshTokenHash,
          expiresAt,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
      });
      await tx.user.update({
        where: { id: user.id },
        data: { lastLoginAt: new Date() },
      });
      await this.auditService.record(
        {
          actorUserId: user.id,
          action: 'AUTH_LOGIN_SUCCESS',
          entityType: 'session',
          entityId: sessionId,
          ...meta,
        },
        tx,
      );
    });

    const accessToken = await this.signAccessToken(user.id, sessionId, user.email);

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        roles,
        permissions,
      },
    };
  }

  async refresh(
    rawRefreshToken: string | undefined,
    meta: { requestId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<AuthTokensResult> {
    if (!rawRefreshToken) {
      throw new AppError('UNAUTHORIZED', 'Refresh token is required.', HttpStatus.UNAUTHORIZED);
    }

    const tokenHash = this.passwordService.hashToken(rawRefreshToken);
    const existingSession = await this.prisma.session.findFirst({
      where: { refreshTokenHash: tokenHash },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: {
                  include: { rolePermissions: { include: { permission: true } } },
                },
              },
            },
          },
        },
      },
    });

    if (!existingSession) {
      throw new AppError('UNAUTHORIZED', 'Invalid refresh token.', HttpStatus.UNAUTHORIZED);
    }

    if (existingSession.revokedAt !== null) {
      // Reuse of a rotated/revoked refresh token: revoke all active sessions for user
      await this.prisma.$transaction(async (tx) => {
        await tx.session.updateMany({
          where: { userId: existingSession.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await this.auditService.record(
          {
            actorUserId: existingSession.userId,
            action: 'AUTH_REFRESH_REUSE_DETECTED',
            entityType: 'user',
            entityId: existingSession.userId,
            ...meta,
          },
          tx,
        );
      });
      throw new AppError(
        'SESSION_COMPROMISED',
        'Refresh token reuse detected. All sessions revoked.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    if (existingSession.expiresAt <= new Date()) {
      throw new AppError('UNAUTHORIZED', 'Refresh token expired.', HttpStatus.UNAUTHORIZED);
    }

    const user = existingSession.user;
    if (user.status !== UserStatus.ACTIVE) {
      throw new AppError('ACCOUNT_INACTIVE', 'Account is inactive.', HttpStatus.UNAUTHORIZED);
    }

    const newRefreshToken = randomBytes(48).toString('hex');
    const newRefreshHash = this.passwordService.hashToken(newRefreshToken);
    const newSessionId = randomUUID();
    const expiresAt = this.computeRefreshExpiry();

    await this.prisma.$transaction(async (tx) => {
      await tx.session.update({
        where: { id: existingSession.id },
        data: { revokedAt: new Date() },
      });
      await tx.session.create({
        data: {
          id: newSessionId,
          userId: user.id,
          refreshTokenHash: newRefreshHash,
          expiresAt,
          ipAddress: meta.ipAddress ?? null,
          userAgent: meta.userAgent ?? null,
        },
      });
      await this.auditService.record(
        {
          actorUserId: user.id,
          action: 'AUTH_SESSION_ROTATED',
          entityType: 'session',
          entityId: newSessionId,
          beforeData: { revokedSessionId: existingSession.id },
          ...meta,
        },
        tx,
      );
    });

    const roles = user.userRoles.map((ur) => ur.role.code);
    const permissions = Array.from(
      new Set(
        user.userRoles.flatMap((ur) =>
          ur.role.rolePermissions.map((rp) => rp.permission.code),
        ),
      ),
    );
    const accessToken = await this.signAccessToken(user.id, newSessionId, user.email);

    return {
      accessToken,
      refreshToken: newRefreshToken,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        roles,
        permissions,
      },
    };
  }

  async logout(
    user: AuthenticatedUser,
    meta: { requestId?: string; ipAddress?: string; userAgent?: string },
  ): Promise<{ loggedOut: true }> {
    await this.prisma.$transaction(async (tx) => {
      await tx.session.updateMany({
        where: { id: user.sessionId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.auditService.record(
        {
          actorUserId: user.id,
          action: 'AUTH_LOGOUT',
          entityType: 'session',
          entityId: user.sessionId,
          ...meta,
        },
        tx,
      );
    });
    return { loggedOut: true };
  }

  private async signAccessToken(userId: string, sessionId: string, email: string): Promise<string> {
    const expiresIn = (this.configService.get<string>('accessTokenTtl') ?? '15m') as JwtSignOptions['expiresIn'];
    return this.jwtService.signAsync(
      { sub: userId, sid: sessionId, email, type: 'access' },
      {
        secret: this.configService.get<string>('jwtAccessSecret'),
        expiresIn,
      },
    );
  }

  private computeRefreshExpiry(): Date {
    const ttl = this.configService.get<string>('refreshTokenTtl') ?? '7d';
    const match = /^(\d+)([dhm])$/.exec(ttl.trim());
    const now = Date.now();
    if (!match) {
      return new Date(now + 7 * 24 * 60 * 60 * 1000);
    }
    const amount = parseInt(match[1], 10);
    const unit = match[2];
    const mult =
      unit === 'd' ? 86400_000 : unit === 'h' ? 3600_000 : 60_000;
    return new Date(now + amount * mult);
  }
}
