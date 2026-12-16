import Decimal from 'decimal.js';

export function computeOutstandingBalance(
  documentTotal: Decimal.Value,
  postedPayments: Decimal.Value[],
  reversedPayments: Decimal.Value[],
): Decimal {
  const total = new Decimal(documentTotal.toString());
  const paid = postedPayments.reduce<Decimal>(
    (acc, p) => acc.add(new Decimal(p.toString())),
    new Decimal(0),
  );
  const reversed = reversedPayments.reduce<Decimal>(
    (acc, r) => acc.add(new Decimal(r.toString())),
    new Decimal(0),
  );
  const netPaid = paid.sub(reversed);
  return total.sub(netPaid);
}

export function validatePaymentAllocation(
  outstanding: Decimal.Value,
  paymentAmount: Decimal.Value,
): void {
  const out = new Decimal(outstanding.toString());
  const pay = new Decimal(paymentAmount.toString());
  if (pay.lte(0)) {
    throw new Error('Payment amount must be positive.');
  }
  if (pay.gt(out)) {
    throw new Error(
      `Payment amount (${pay.toFixed(4)}) exceeds outstanding balance (${out.toFixed(4)}).`,
    );
  }
}

export interface ChargeRuleCandidate {
  id: string;
  stageId: string;
  productId: string | null;
  rate: Decimal.Value;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  active: boolean;
}

export function resolveEffectiveChargeRule<T extends ChargeRuleCandidate>(
  rules: T[],
  stageId: string,
  productId: string | null,
  asOfDate: Date,
): T | null {
  const eligible = rules.filter(
    (r) =>
      r.active &&
      r.stageId === stageId &&
      r.effectiveFrom <= asOfDate &&
      (r.effectiveTo === null || r.effectiveTo >= asOfDate) &&
      (r.productId === productId || r.productId === null),
  );
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => {
    const aSpec = a.productId !== null ? 1 : 0;
    const bSpec = b.productId !== null ? 1 : 0;
    if (aSpec !== bSpec) return bSpec - aSpec;
    return b.effectiveFrom.getTime() - a.effectiveFrom.getTime();
  });
  return eligible[0];
}
