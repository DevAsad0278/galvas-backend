import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, UserStatus } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import {
  buildPaginatedResult,
  getPaginationSkipTake,
} from '../../common/pagination/pagination.util';
import { PasswordService } from '../../common/utils/password.service';
import { AuditService } from '../audit/audit.service';
import { AssignUserRolesDto, CreateUserDto, UpdateUserDto } from './dto/user.dto';

const USER_SELECT = {
  id: true,
  email: true,
  displayName: true,
  status: true,
  lastLoginAt: true,
  version: true,
  createdAt: true,
  updatedAt: true,
  userRoles: {
    include: {
      role: { select: { id: true, code: true, name: true } },
    },
  },
} satisfies Prisma.UserSelect;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.UserWhereInput = query.search
      ? {
          OR: [
            { email: { contains: query.search, mode: 'insensitive' } },
            { displayName: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: USER_SELECT,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.user.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: USER_SELECT,
    });
    if (!user) {
      throw new AppError('NOT_FOUND', 'User not found.', HttpStatus.NOT_FOUND);
    }
    return user;
  }

  async create(dto: CreateUserDto, actorId: string, requestId?: string) {
    const email = dto.email.trim().toLowerCase();
    const passwordHash = await this.passwordService.hash(dto.password);

    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          passwordHash,
          displayName: dto.displayName.trim(),
          status: UserStatus.ACTIVE,
        },
      });

      if (dto.roleIds && dto.roleIds.length > 0) {
        const rolesCount = await tx.role.count({
          where: { id: { in: dto.roleIds } },
        });
        if (rolesCount !== new Set(dto.roleIds).size) {
          throw new AppError('INVALID_ROLE', 'One or more roleIds do not exist.', HttpStatus.BAD_REQUEST);
        }
        await tx.userRole.createMany({
          data: Array.from(new Set(dto.roleIds)).map((roleId) => ({
            userId: user.id,
            roleId,
          })),
        });
      }

      const created = await tx.user.findUniqueOrThrow({
        where: { id: user.id },
        select: USER_SELECT,
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'USER_CREATED',
          entityType: 'user',
          entityId: user.id,
          afterData: created,
          requestId,
        },
        tx,
      );

      return created;
    });
  }

  async update(id: string, dto: UpdateUserDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    const data: Prisma.UserUpdateInput = {
      version: { increment: 1 },
    };
    if (dto.displayName !== undefined) data.displayName = dto.displayName.trim();
    if (dto.status !== undefined) data.status = dto.status;
    if (dto.password !== undefined) {
      data.passwordHash = await this.passwordService.hash(dto.password);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data,
        select: USER_SELECT,
      });

      if (dto.status && dto.status !== UserStatus.ACTIVE) {
        await tx.session.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }
      if (dto.password) {
        await tx.session.updateMany({
          where: { userId: id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'USER_UPDATED',
          entityType: 'user',
          entityId: id,
          beforeData: existing,
          afterData: updated,
          requestId,
        },
        tx,
      );

      return updated;
    });
  }

  async assignRoles(id: string, dto: AssignUserRolesDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    const uniqueRoleIds = Array.from(new Set(dto.roleIds));
    const foundRoles = await this.prisma.role.count({
      where: { id: { in: uniqueRoleIds } },
    });
    if (foundRoles !== uniqueRoleIds.length) {
      throw new AppError('INVALID_ROLE', 'One or more roleIds do not exist.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.userRole.deleteMany({ where: { userId: id } });
      await tx.userRole.createMany({
        data: uniqueRoleIds.map((roleId) => ({ userId: id, roleId })),
      });
      const updated = await tx.user.findUniqueOrThrow({
        where: { id },
        select: USER_SELECT,
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'USER_ROLES_ASSIGNED',
          entityType: 'user',
          entityId: id,
          beforeData: existing.userRoles,
          afterData: updated.userRoles,
          requestId,
        },
        tx,
      );
      return updated;
    });
  }
}
