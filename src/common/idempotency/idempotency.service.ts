import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../database/prisma.service';
import { AppError } from '../errors/app-error';

@Injectable()
export class IdempotencyService {
  constructor(private readonly prisma: PrismaService) {}

  hashRequest(payload: unknown): string {
    return createHash('sha256').update(JSON.stringify(payload ?? {})).digest('hex');
  }

  async execute<T>(
    key: string | undefined,
    route: string,
    userId: string,
    requestPayload: unknown,
    status: number,
    handler: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    const trimmedKey = key?.trim();
    if (!trimmedKey) {
      return this.prisma.$transaction((tx) => handler(tx));
    }

    const requestHash = this.hashRequest(requestPayload);

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.idempotencyKey.findUnique({
        where: {
          key_route_userId: {
            key: trimmedKey,
            route,
            userId,
          },
        },
      });

      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AppError(
            'IDEMPOTENCY_KEY_CONFLICT',
            'Idempotency-Key was already used with a different request payload.',
            HttpStatus.CONFLICT,
          );
        }
        return existing.responseBody as T;
      }

      const result = await handler(tx);

      await tx.idempotencyKey.create({
        data: {
          key: trimmedKey,
          route,
          userId,
          requestHash,
          responseStatus: status,
          responseBody: JSON.parse(JSON.stringify(result)) as Prisma.InputJsonValue,
        },
      });

      return result;
    });
  }
}
