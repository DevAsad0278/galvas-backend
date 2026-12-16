import { HttpStatus, Injectable } from '@nestjs/common';
import { PrismaService } from '../../common/database/prisma.service';
import { AppError } from '../../common/errors/app-error';
import { AuditService } from '../audit/audit.service';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';

@Injectable()
export class RolesPermissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listRoles() {
    return this.prisma.role.findMany({
      orderBy: { code: 'asc' },
      include: {
        rolePermissions: {
          include: { permission: true },
        },
      },
    });
  }

  async listPermissions() {
    return this.prisma.permission.findMany({
      orderBy: { code: 'asc' },
    });
  }

  async createRole(dto: CreateRoleDto, actorId: string, requestId?: string) {
    const code = dto.code.trim().toUpperCase();
    return this.prisma.$transaction(async (tx) => {
      const role = await tx.role.create({
        data: {
          code,
          name: dto.name.trim(),
          description: dto.description?.trim() ?? null,
          isSystem: false,
        },
      });
      if (dto.permissionIds && dto.permissionIds.length > 0) {
        const uniqueIds = Array.from(new Set(dto.permissionIds));
        const count = await tx.permission.count({ where: { id: { in: uniqueIds } } });
        if (count !== uniqueIds.length) {
          throw new AppError('INVALID_PERMISSION', 'One or more permissionIds do not exist.', HttpStatus.BAD_REQUEST);
        }
        await tx.rolePermission.createMany({
          data: uniqueIds.map((permissionId) => ({ roleId: role.id, permissionId })),
        });
      }
      const created = await tx.role.findUniqueOrThrow({
        where: { id: role.id },
        include: { rolePermissions: { include: { permission: true } } },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ROLE_CREATED',
          entityType: 'role',
          entityId: role.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async updateRole(id: string, dto: UpdateRoleDto, actorId: string, requestId?: string) {
    const existing = await this.prisma.role.findUnique({
      where: { id },
      include: { rolePermissions: { include: { permission: true } } },
    });
    if (!existing) {
      throw new AppError('NOT_FOUND', 'Role not found.', HttpStatus.NOT_FOUND);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.role.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          description: dto.description !== undefined ? dto.description.trim() : undefined,
        },
      });
      if (dto.permissionIds !== undefined) {
        const uniqueIds = Array.from(new Set(dto.permissionIds));
        const count = await tx.permission.count({ where: { id: { in: uniqueIds } } });
        if (count !== uniqueIds.length) {
          throw new AppError('INVALID_PERMISSION', 'One or more permissionIds do not exist.', HttpStatus.BAD_REQUEST);
        }
        await tx.rolePermission.deleteMany({ where: { roleId: id } });
        if (uniqueIds.length > 0) {
          await tx.rolePermission.createMany({
            data: uniqueIds.map((permissionId) => ({ roleId: id, permissionId })),
          });
        }
      }
      const updated = await tx.role.findUniqueOrThrow({
        where: { id },
        include: { rolePermissions: { include: { permission: true } } },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ROLE_UPDATED',
          entityType: 'role',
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
}
