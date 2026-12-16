import { AttendanceStatus, PayType } from '@prisma/client';
import Decimal from 'decimal.js';

export interface AttendanceEntryForPayroll {
  attendanceStatus: AttendanceStatus;
  overtimeMinutes: number;
  approvedById: string | null;
}

export interface SalaryStructureSnapshot {
  id: string;
  payType: PayType;
  baseAmount: Decimal.Value;
  overtimeRate: Decimal.Value;
  currency: string;
}

export interface ProductionCreditInput {
  amount: Decimal.Value;
}

export interface PayrollLineComputation {
  grossPay: Decimal;
  overtimePay: Decimal;
  pieceRatePay: Decimal;
  advances: Decimal;
  deductions: Decimal;
  netPay: Decimal;
  approvedDaysWorked: number;
  overtimeMinutes: number;
}

export function calculateEmployeePayrollLine(params: {
  structure: SalaryStructureSnapshot;
  attendanceRecords: AttendanceEntryForPayroll[];
  productionCredits: ProductionCreditInput[];
  advances?: Decimal.Value;
  deductions?: Decimal.Value;
}): PayrollLineComputation {
  const approved = params.attendanceRecords.filter((a) => a.approvedById !== null);

  let approvedDays = new Decimal(0);
  let overtimeMinutes = 0;

  for (const rec of approved) {
    if (
      rec.attendanceStatus === AttendanceStatus.PRESENT ||
      rec.attendanceStatus === AttendanceStatus.HOLIDAY ||
      rec.attendanceStatus === AttendanceStatus.LEAVE
    ) {
      approvedDays = approvedDays.add(1);
    } else if (rec.attendanceStatus === AttendanceStatus.HALF_DAY) {
      approvedDays = approvedDays.add('0.5');
    }
    overtimeMinutes += rec.overtimeMinutes;
  }

  const base = new Decimal(params.structure.baseAmount.toString());
  let baseEarnings = new Decimal(0);

  if (params.structure.payType === PayType.MONTHLY) {
    baseEarnings = base;
  } else if (params.structure.payType === PayType.DAILY) {
    baseEarnings = base.mul(approvedDays);
  } else if (params.structure.payType === PayType.HOURLY) {
    baseEarnings = base.mul(approvedDays.mul(8));
  } else if (params.structure.payType === PayType.PIECE_RATE) {
    baseEarnings = new Decimal(0);
  }

  const overtimeHours = new Decimal(overtimeMinutes).div(60);
  const overtimePay = overtimeHours.mul(new Decimal(params.structure.overtimeRate.toString()));

  const pieceRatePay = params.productionCredits.reduce(
    (acc, c) => acc.add(new Decimal(c.amount.toString())),
    new Decimal(0),
  );

  const grossPay = baseEarnings.add(overtimePay).add(pieceRatePay);
  const advances = new Decimal((params.advances ?? '0').toString());
  const deductions = new Decimal((params.deductions ?? '0').toString());
  const netPay = Decimal.max(new Decimal(0), grossPay.sub(advances).sub(deductions));

  return {
    grossPay: new Decimal(grossPay.toFixed(4)),
    overtimePay: new Decimal(overtimePay.toFixed(4)),
    pieceRatePay: new Decimal(pieceRatePay.toFixed(4)),
    advances: new Decimal(advances.toFixed(4)),
    deductions: new Decimal(deductions.toFixed(4)),
    netPay: new Decimal(netPay.toFixed(4)),
    approvedDaysWorked: approvedDays.toNumber(),
    overtimeMinutes,
  };
}
