import Decimal from 'decimal.js';
import { Prisma } from '@prisma/client';

Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });

export function toDecimal(value: Prisma.Decimal | Decimal | string | number): Decimal {
  if (value instanceof Decimal) return value;
  return new Decimal(value.toString());
}

export function toPrismaDecimal(value: Prisma.Decimal | Decimal | string | number): Prisma.Decimal {
  return new Prisma.Decimal(toDecimal(value).toString());
}

export function isNonNegative(value: Prisma.Decimal | Decimal | string | number): boolean {
  return toDecimal(value).gte(0);
}

export function isPositive(value: Prisma.Decimal | Decimal | string | number): boolean {
  return toDecimal(value).gt(0);
}
