import {
  aggregateLedgerBalances,
  assertSufficientStock,
} from '../../src/modules/inventory/inventory.policy';

describe('Inventory Ledger Policy', () => {
  it('computes stock balances accurately from ledger transactions using Decimal precision', () => {
    const balances = aggregateLedgerBalances([
      { materialId: 'mat-1', productId: null, locationId: 'loc-1', unitId: 'kg', quantity: '100.250000' },
      { materialId: 'mat-1', productId: null, locationId: 'loc-1', unitId: 'kg', quantity: '-25.125000' },
      { materialId: 'mat-1', productId: null, locationId: 'loc-1', unitId: 'kg', quantity: '5.000000' },
    ]);

    expect(balances).toHaveLength(1);
    expect(balances[0].balance.toFixed(6)).toBe('80.125000');
  });

  it('prevents negative stock unless explicitly allowed', () => {
    expect(() => assertSufficientStock('50', '60', false)).toThrow(/Insufficient stock balance/);
    expect(() => assertSufficientStock('50', '50', false)).not.toThrow();
    expect(() => assertSufficientStock('50', '60', true)).not.toThrow();
  });
});
