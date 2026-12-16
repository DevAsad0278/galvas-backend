import { ProductionBatchStatus, StageTransactionStatus } from '@prisma/client';
import Decimal from 'decimal.js';

export const ALLOWED_BATCH_TRANSITIONS: Record<
  ProductionBatchStatus,
  ProductionBatchStatus[]
> = {
  DRAFT: [ProductionBatchStatus.RELEASED, ProductionBatchStatus.CANCELLED],
  RELEASED: [
    ProductionBatchStatus.IN_PROGRESS,
    ProductionBatchStatus.ON_HOLD,
    ProductionBatchStatus.CANCELLED,
  ],
  IN_PROGRESS: [
    ProductionBatchStatus.ON_HOLD,
    ProductionBatchStatus.AWAITING_VERIFICATION,
    ProductionBatchStatus.CANCELLED,
  ],
  ON_HOLD: [
    ProductionBatchStatus.IN_PROGRESS,
    ProductionBatchStatus.RELEASED,
    ProductionBatchStatus.CANCELLED,
  ],
  AWAITING_VERIFICATION: [
    ProductionBatchStatus.VERIFIED,
    ProductionBatchStatus.ON_HOLD,
    ProductionBatchStatus.IN_PROGRESS,
  ],
  VERIFIED: [ProductionBatchStatus.COMPLETED],
  COMPLETED: [],
  CANCELLED: [],
};

export function canTransitionBatch(
  from: ProductionBatchStatus,
  to: ProductionBatchStatus,
): boolean {
  return ALLOWED_BATCH_TRANSITIONS[from]?.includes(to) ?? false;
}

export interface StageQuantitiesInput {
  receivedQty: Decimal.Value;
  processedQty: Decimal.Value;
  acceptedQty: Decimal.Value;
  rejectedQty: Decimal.Value;
  pendingQty: Decimal.Value;
  transferredQty: Decimal.Value;
  allowRework?: boolean;
}

export function validateStageQuantities(input: StageQuantitiesInput): void {
  const received = new Decimal(input.receivedQty.toString());
  const processed = new Decimal(input.processedQty.toString());
  const accepted = new Decimal(input.acceptedQty.toString());
  const rejected = new Decimal(input.rejectedQty.toString());
  const pending = new Decimal(input.pendingQty.toString());
  const transferred = new Decimal(input.transferredQty.toString());

  for (const [label, val] of [
    ['receivedQty', received],
    ['processedQty', processed],
    ['acceptedQty', accepted],
    ['rejectedQty', rejected],
    ['pendingQty', pending],
    ['transferredQty', transferred],
  ] as const) {
    if (val.lt(0)) {
      throw new Error(`${label} cannot be negative.`);
    }
  }

  if (processed.gt(received)) {
    throw new Error('processedQty cannot exceed receivedQty.');
  }

  if (!input.allowRework && accepted.add(rejected).gt(processed)) {
    throw new Error('acceptedQty + rejectedQty cannot exceed processedQty.');
  }

  if (transferred.gt(accepted)) {
    throw new Error('transferredQty cannot exceed acceptedQty.');
  }
}

export interface UnitConversionLike {
  id: string;
  code: string;
  dimension: string;
  conversionFactor: Decimal.Value | null;
}

export function convertQuantityIfCompatible(
  quantity: Decimal.Value,
  fromUnit: UnitConversionLike,
  toUnit: UnitConversionLike,
): Decimal {
  const qty = new Decimal(quantity.toString());
  if (fromUnit.id === toUnit.id) return qty;
  if (fromUnit.dimension !== toUnit.dimension) {
    throw new Error(
      `Incompatible unit dimensions for conversion: ${fromUnit.code} (${fromUnit.dimension}) vs ${toUnit.code} (${toUnit.dimension}).`,
    );
  }
  if (fromUnit.conversionFactor === null || toUnit.conversionFactor === null) {
    throw new Error(
      `Missing approved conversion factor between ${fromUnit.code} and ${toUnit.code}.`,
    );
  }
  const fromFactor = new Decimal(fromUnit.conversionFactor.toString());
  const toFactor = new Decimal(toUnit.conversionFactor.toString());
  if (fromFactor.lte(0) || toFactor.lte(0)) {
    throw new Error('Conversion factors must be positive.');
  }
  return qty.mul(fromFactor).div(toFactor);
}

export interface ReconciliationEvaluation {
  hasDiscrepancy: boolean;
  expectedQty: Decimal;
  actualQty: Decimal;
  varianceQty: Decimal;
}

export function evaluateStageReconciliation(
  expectedPriorTransferred: Decimal.Value,
  actualReceived: Decimal.Value,
  tolerance: Decimal.Value = '0',
): ReconciliationEvaluation {
  const expected = new Decimal(expectedPriorTransferred.toString());
  const actual = new Decimal(actualReceived.toString());
  const tol = new Decimal(tolerance.toString());
  const variance = actual.sub(expected);
  const hasDiscrepancy = variance.abs().gt(tol);
  return {
    hasDiscrepancy,
    expectedQty: expected,
    actualQty: actual,
    varianceQty: variance,
  };
}

export function canTransitionStageTransaction(
  from: StageTransactionStatus,
  to: StageTransactionStatus,
): boolean {
  if (from === StageTransactionStatus.DRAFT && to === StageTransactionStatus.SUBMITTED) return true;
  if (
    from === StageTransactionStatus.SUBMITTED &&
    (to === StageTransactionStatus.APPROVED || to === StageTransactionStatus.REJECTED)
  ) {
    return true;
  }
  return false;
}
