import { ProductionBatchStatus, StageTransactionStatus } from '@prisma/client';
import {
  canTransitionBatch,
  canTransitionStageTransaction,
  convertQuantityIfCompatible,
  evaluateStageReconciliation,
  validateStageQuantities,
} from '../../src/modules/production/production.policy';

describe('Production Policy', () => {
  it('enforces valid batch lifecycle transitions', () => {
    expect(canTransitionBatch(ProductionBatchStatus.DRAFT, ProductionBatchStatus.RELEASED)).toBe(true);
    expect(canTransitionBatch(ProductionBatchStatus.DRAFT, ProductionBatchStatus.COMPLETED)).toBe(false);
    expect(canTransitionBatch(ProductionBatchStatus.VERIFIED, ProductionBatchStatus.COMPLETED)).toBe(true);
    expect(canTransitionBatch(ProductionBatchStatus.COMPLETED, ProductionBatchStatus.DRAFT)).toBe(false);
  });

  it('validates stage quantity invariants', () => {
    expect(() =>
      validateStageQuantities({
        receivedQty: '100',
        processedQty: '100',
        acceptedQty: '95',
        rejectedQty: '5',
        pendingQty: '0',
        transferredQty: '95',
      }),
    ).not.toThrow();

    expect(() =>
      validateStageQuantities({
        receivedQty: '100',
        processedQty: '105',
        acceptedQty: '100',
        rejectedQty: '0',
        pendingQty: '0',
        transferredQty: '100',
      }),
    ).toThrow('processedQty cannot exceed receivedQty.');

    expect(() =>
      validateStageQuantities({
        receivedQty: '100',
        processedQty: '100',
        acceptedQty: '90',
        rejectedQty: '15',
        pendingQty: '0',
        transferredQty: '90',
      }),
    ).toThrow('acceptedQty + rejectedQty cannot exceed processedQty.');

    expect(() =>
      validateStageQuantities({
        receivedQty: '100',
        processedQty: '100',
        acceptedQty: '90',
        rejectedQty: '10',
        pendingQty: '0',
        transferredQty: '95',
      }),
    ).toThrow('transferredQty cannot exceed acceptedQty.');
  });

  it('evaluates stage reconciliation with zero default tolerance', () => {
    const exact = evaluateStageReconciliation('100.000000', '100.000000', '0');
    expect(exact.hasDiscrepancy).toBe(false);
    expect(exact.varianceQty.toString()).toBe('0');

    const mismatch = evaluateStageReconciliation('100', '98', '0');
    expect(mismatch.hasDiscrepancy).toBe(true);
    expect(mismatch.varianceQty.toString()).toBe('-2');

    const withinTolerance = evaluateStageReconciliation('100', '98', '2');
    expect(withinTolerance.hasDiscrepancy).toBe(false);
  });

  it('converts compatible units and rejects incompatible or unconfigured conversions', () => {
    const pcs = { id: '1', code: 'PCS', dimension: 'COUNT', conversionFactor: '1' };
    const dozen = { id: '2', code: 'DOZEN', dimension: 'COUNT', conversionFactor: '24' };
    const kg = { id: '3', code: 'KG', dimension: 'WEIGHT', conversionFactor: '1000' };
    const carton = { id: '4', code: 'CARTON', dimension: 'PACKAGING', conversionFactor: null };

    expect(convertQuantityIfCompatible('10', dozen, pcs).toString()).toBe('240');
    expect(() => convertQuantityIfCompatible('10', dozen, kg)).toThrow(/Incompatible unit dimensions/);
    expect(() => convertQuantityIfCompatible('10', carton, pcs)).toThrow();
  });

  it('enforces stage transaction approval state transitions', () => {
    expect(canTransitionStageTransaction(StageTransactionStatus.DRAFT, StageTransactionStatus.SUBMITTED)).toBe(true);
    expect(canTransitionStageTransaction(StageTransactionStatus.DRAFT, StageTransactionStatus.APPROVED)).toBe(false);
    expect(canTransitionStageTransaction(StageTransactionStatus.SUBMITTED, StageTransactionStatus.APPROVED)).toBe(true);
    expect(canTransitionStageTransaction(StageTransactionStatus.SUBMITTED, StageTransactionStatus.REJECTED)).toBe(true);
  });
});
