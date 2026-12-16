import { Global, Injectable, Module } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { redactSensitive } from '../../common/logging/structured-logger.service';

export interface AuditRecordInput {
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  beforeData?: unknown;
  afterData?: unknown;
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
}

@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async record(
    input: AuditRecordInput,
    tx?: Prisma.TransactionClient | PrismaClient,
  ): Promise<void> {
    const client = tx ?? this.prisma;
    await client.auditEvent.create({
      data: {
        actorUserId: input.actorUserId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        beforeData:
          input.beforeData !== undefined
            ? (redactSensitive(JSON.parse(JSON.stringify(input.beforeData))) as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        afterData:
          input.afterData !== undefined
            ? (redactSensitive(JSON.parse(JSON.stringify(input.afterData))) as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        requestId: input.requestId ?? null,
        ipAddress: input.ipAddress ?? null,
        userAgent: input.userAgent ?? null,
      },
    });
  }
}
