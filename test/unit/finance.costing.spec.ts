import {
  computeOutstandingBalance,
  resolveEffectiveChargeRule,
  validatePaymentAllocation,
} from '../../src/modules/finance/finance.policy';

describe('Finance & Costing Policy', () => {
  it('computes outstanding balance with reversals and validates payment allocation', () => {
    const outstanding = computeOutstandingBalance('1000.0000', ['400.0000', '200.0000'], ['200.0000']);
    expect(outstanding.toFixed(4)).toBe('600.0000');

    expect(() => validatePaymentAllocation(outstanding, '600.0000')).not.toThrow();
    expect(() => validatePaymentAllocation(outstanding, '600.0001')).toThrow(/exceeds outstanding balance/);
    expect(() => validatePaymentAllocation(outstanding, '0')).toThrow(/must be positive/);
  });

  it('resolves product-specific and effective-dated charge rules', () => {
    const rules = [
      {
        id: 'generic-old',
        stageId: 's1',
        productId: null,
        rate: '10.0000',
        effectiveFrom: new Date('2026-01-01T00:00:00Z'),
        effectiveTo: null,
        active: true,
      },
      {
        id: 'product-specific',
        stageId: 's1',
        productId: 'p1',
        rate: '15.0000',
        effectiveFrom: new Date('2026-06-01T00:00:00Z'),
        effectiveTo: null,
        active: true,
      },
    ];

    const matched = resolveEffectiveChargeRule(rules, 's1', 'p1', new Date('2026-07-01T00:00:00Z'));
    expect(matched?.id).toBe('product-specific');

    const fallback = resolveEffectiveChargeRule(rules, 's1', 'p2', new Date('2026-07-01T00:00:00Z'));
    expect(fallback?.id).toBe('generic-old');
  });
});
