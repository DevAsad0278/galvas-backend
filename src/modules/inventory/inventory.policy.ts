import Decimal from 'decimal.js';

export interface LedgerEntryLike {
  materialId: string | null;
  productId: string | null;
  locationId: string;
  unitId: string;
  quantity: Decimal.Value;
}

export interface ComputedBalance {
  materialId: string | null;
  productId: string | null;
  locationId: string;
  unitId: string;
  balance: Decimal;
}

export function aggregateLedgerBalances(entries: LedgerEntryLike[]): ComputedBalance[] {
  const map = new Map<string, ComputedBalance>();
  for (const entry of entries) {
    const key = `${entry.materialId ?? 'null'}::${entry.productId ?? 'null'}::${entry.locationId}::${entry.unitId}`;
    const existing = map.get(key);
    const qty = new Decimal(entry.quantity.toString());
    if (existing) {
      existing.balance = existing.balance.add(qty);
    } else {
      map.set(key, {
        materialId: entry.materialId,
        productId: entry.productId,
        locationId: entry.locationId,
        unitId: entry.unitId,
        balance: qty,
      });
    }
  }
  return Array.from(map.values());
}

export function assertSufficientStock(
  availableBalance: Decimal.Value,
  requestedQty: Decimal.Value,
  allowNegativeStock: boolean,
): void {
  const avail = new Decimal(availableBalance.toString());
  const req = new Decimal(requestedQty.toString());
  if (!allowNegativeStock && avail.sub(req).lt(0)) {
    throw new Error(
      `Insufficient stock balance: available ${avail.toFixed(6)}, requested ${req.toFixed(6)}.`,
    );
  }
}
