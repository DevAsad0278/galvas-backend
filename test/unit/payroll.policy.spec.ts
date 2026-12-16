import { AttendanceStatus, PayType } from '@prisma/client';
import { calculateEmployeePayrollLine } from '../../src/modules/hr/payroll.policy';

describe('HR Payroll Policy', () => {
  it('deterministically computes daily pay, overtime, and piece-rate credits from approved attendance only', () => {
    const result = calculateEmployeePayrollLine({
      structure: {
        id: 'sal-1',
        payType: PayType.DAILY,
        baseAmount: '1200.0000',
        overtimeRate: '200.0000',
        currency: 'PKR',
      },
      attendanceRecords: [
        { attendanceStatus: AttendanceStatus.PRESENT, overtimeMinutes: 60, approvedById: 'mgr-1' },
        { attendanceStatus: AttendanceStatus.HALF_DAY, overtimeMinutes: 0, approvedById: 'mgr-1' },
        // Unapproved attendance must be ignored
        { attendanceStatus: AttendanceStatus.PRESENT, overtimeMinutes: 120, approvedById: null },
      ],
      productionCredits: [{ amount: '350.0000' }],
      advances: '100.0000',
      deductions: '50.0000',
    });

    // 1.5 days * 1200 = 1800; 1 hr * 200 = 200; credits = 350 -> gross = 2350 -> net = 2200
    expect(result.approvedDaysWorked).toBe(1.5);
    expect(result.overtimeMinutes).toBe(60);
    expect(result.overtimePay.toFixed(4)).toBe('200.0000');
    expect(result.pieceRatePay.toFixed(4)).toBe('350.0000');
    expect(result.grossPay.toFixed(4)).toBe('2350.0000');
    expect(result.netPay.toFixed(4)).toBe('2200.0000');
  });
});
