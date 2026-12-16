import { PrismaClient, UnitDimension } from '@prisma/client';

const prisma = new PrismaClient();

export const SYSTEM_PERMISSIONS: Array<{ code: string; description: string }> = [
  // Dashboard & Assistant
  { code: 'dashboard.read', description: 'View operational dashboard summary and alerts' },
  { code: 'assistant.use', description: 'Use permission-aware AI assistant' },

  // Admin & Settings
  { code: 'admin.users.read', description: 'View user accounts' },
  { code: 'admin.users.manage', description: 'Create, update, and assign roles to users' },
  { code: 'admin.roles.read', description: 'View roles and permission catalog' },
  { code: 'admin.roles.manage', description: 'Create and update roles and permissions' },
  { code: 'settings.company.read', description: 'View company settings' },
  { code: 'settings.company.manage', description: 'Update company settings' },
  { code: 'settings.workflow.read', description: 'View workflow settings' },
  { code: 'settings.workflow.manage', description: 'Update workflow settings' },
  { code: 'audit.events.read', description: 'Read immutable business audit events' },

  // Master Data
  { code: 'master.departments.read', description: 'View departments' },
  { code: 'master.departments.manage', description: 'Create and update departments' },
  { code: 'master.customers.read', description: 'View customers' },
  { code: 'master.customers.manage', description: 'Create and update customers' },
  { code: 'master.suppliers.read', description: 'View suppliers' },
  { code: 'master.suppliers.manage', description: 'Create and update suppliers' },
  { code: 'master.products.read', description: 'View products and specifications' },
  { code: 'master.products.manage', description: 'Create and update products and specifications' },
  { code: 'master.materials.read', description: 'View raw materials' },
  { code: 'master.materials.manage', description: 'Create and update raw materials' },
  { code: 'master.machines.read', description: 'View machines' },
  { code: 'master.machines.manage', description: 'Create and update machines' },
  { code: 'master.units.read', description: 'View measurement units and stock locations' },
  { code: 'master.units.manage', description: 'Create and update measurement units and stock locations' },

  // Orders
  { code: 'orders.read', description: 'View sales orders' },
  { code: 'orders.create', description: 'Create sales orders' },
  { code: 'orders.update', description: 'Update draft sales orders' },
  { code: 'orders.confirm', description: 'Confirm sales orders' },
  { code: 'orders.cancel', description: 'Cancel sales orders' },

  // Inventory
  { code: 'inventory.stock.read', description: 'View stock balances, ledger, and reservations' },
  { code: 'inventory.stock.post', description: 'Post material inward, issues, and returns' },
  { code: 'inventory.stock.adjust', description: 'Post controlled stock adjustments, wastage, and reversals' },
  { code: 'inventory.stock.reserve', description: 'Create and release material reservations' },

  // Production
  { code: 'production.batch.read', description: 'View production batches and timelines' },
  { code: 'production.batch.create', description: 'Create production batches' },
  { code: 'production.batch.update', description: 'Update batch lifecycle state (release, hold, complete, cancel)' },
  { code: 'production.batch.verify', description: 'Perform final batch verification' },
  { code: 'production.stage.read', description: 'View production stages and stage transactions' },
  { code: 'production.stage.create', description: 'Create production stage transactions' },
  { code: 'production.stage.submit', description: 'Submit stage transactions for approval' },
  { code: 'production.stage.approve', description: 'Approve stage transactions' },
  { code: 'production.stage.reject', description: 'Reject stage transactions' },
  { code: 'production.reconciliation.read', description: 'View stage quantity discrepancies and reconciliation' },
  { code: 'production.reconciliation.resolve', description: 'Investigate and resolve production discrepancies' },

  // Quality, Finished Goods, Dispatch
  { code: 'quality.inspection.read', description: 'View quality inspections and pending batches' },
  { code: 'quality.inspection.create', description: 'Record quality inspections' },
  { code: 'finished_goods.lot.read', description: 'View finished goods lots' },
  { code: 'finished_goods.lot.create', description: 'Create finished goods lots from verified batches' },
  { code: 'finished_goods.lot.transfer', description: 'Transfer finished goods lots between locations' },
  { code: 'dispatch.read', description: 'View dispatch records' },
  { code: 'dispatch.create', description: 'Create customer dispatches from finished goods lots' },

  // Finance & Costing
  { code: 'finance.summary.read', description: 'View financial summary' },
  { code: 'finance.expense.read', description: 'View expenses and categories' },
  { code: 'finance.expense.create', description: 'Create expenses and categories' },
  { code: 'finance.expense.approve', description: 'Approve expenses' },
  { code: 'finance.invoice.read', description: 'View customer invoices' },
  { code: 'finance.invoice.create', description: 'Create draft customer invoices' },
  { code: 'finance.invoice.issue', description: 'Issue customer invoices' },
  { code: 'finance.payment.read', description: 'View payments and receipts' },
  { code: 'finance.payment.create', description: 'Post customer/supplier payments' },
  { code: 'finance.payment.reverse', description: 'Reverse posted payments' },
  { code: 'finance.supplier_bill.read', description: 'View supplier bills' },
  { code: 'finance.supplier_bill.create', description: 'Create supplier bills' },
  { code: 'finance.charge_rule.read', description: 'View department charge rules' },
  { code: 'finance.charge_rule.manage', description: 'Create and manage department charge rules' },
  { code: 'finance.costing.read', description: 'View batch cost summaries' },

  // HR & Payroll
  { code: 'hr.employee.read', description: 'View employee profiles' },
  { code: 'hr.employee.manage', description: 'Create and update employee profiles' },
  { code: 'hr.attendance.read', description: 'View attendance records' },
  { code: 'hr.attendance.create', description: 'Record employee attendance' },
  { code: 'hr.attendance.approve', description: 'Approve or correct attendance records' },
  { code: 'hr.salary.read', description: 'View salary structures' },
  { code: 'hr.salary.manage', description: 'Create effective-dated salary structures' },
  { code: 'hr.payroll.read', description: 'View payroll runs and lines' },
  { code: 'hr.payroll.create', description: 'Create and calculate payroll runs' },
  { code: 'hr.payroll.submit', description: 'Submit payroll runs for approval' },
  { code: 'hr.payroll.approve', description: 'Approve payroll runs' },
  { code: 'hr.payroll.close', description: 'Close approved payroll runs' },
  { code: 'hr.payroll.reverse', description: 'Reverse payroll runs' },

  // Reports
  { code: 'reports.production.read', description: 'View production reports' },
  { code: 'reports.inventory.read', description: 'View inventory reports' },
  { code: 'reports.finance.read', description: 'View finance reports' },
  { code: 'reports.hr.read', description: 'View HR and payroll reports' },
];

export const SYSTEM_ROLE_TEMPLATES: Record<
  string,
  { name: string; description: string; permissions: string[] }
> = {
  COMPANY_ADMIN: {
    name: 'Company Admin',
    description: 'Full administrative and operational access across all ERP modules',
    permissions: SYSTEM_PERMISSIONS.map((p) => p.code),
  },
  PRODUCTION_MANAGER: {
    name: 'Production Manager',
    description: 'Manages production batches, stage approvals, reconciliation, and quality',
    permissions: [
      'dashboard.read',
      'assistant.use',
      'master.departments.read',
      'master.products.read',
      'master.materials.read',
      'master.machines.read',
      'master.units.read',
      'orders.read',
      'inventory.stock.read',
      'production.batch.read',
      'production.batch.create',
      'production.batch.update',
      'production.batch.verify',
      'production.stage.read',
      'production.stage.create',
      'production.stage.submit',
      'production.stage.approve',
      'production.stage.reject',
      'production.reconciliation.read',
      'production.reconciliation.resolve',
      'quality.inspection.read',
      'quality.inspection.create',
      'finished_goods.lot.read',
      'finished_goods.lot.create',
      'reports.production.read',
    ],
  },
  DEPARTMENT_SUPERVISOR: {
    name: 'Department Supervisor',
    description: 'Records and submits department stage transactions and views batch status',
    permissions: [
      'dashboard.read',
      'master.departments.read',
      'master.products.read',
      'master.materials.read',
      'master.machines.read',
      'master.units.read',
      'production.batch.read',
      'production.stage.read',
      'production.stage.create',
      'production.stage.submit',
      'production.reconciliation.read',
      'quality.inspection.read',
    ],
  },
  INVENTORY_MANAGER: {
    name: 'Inventory Manager',
    description: 'Manages raw material inward, production issues, returns, stock ledger, and dispatch',
    permissions: [
      'dashboard.read',
      'assistant.use',
      'master.suppliers.read',
      'master.customers.read',
      'master.products.read',
      'master.materials.read',
      'master.materials.manage',
      'master.units.read',
      'inventory.stock.read',
      'inventory.stock.post',
      'inventory.stock.adjust',
      'inventory.stock.reserve',
      'production.batch.read',
      'finished_goods.lot.read',
      'finished_goods.lot.create',
      'finished_goods.lot.transfer',
      'dispatch.read',
      'dispatch.create',
      'reports.inventory.read',
    ],
  },
  FINANCE_OFFICER: {
    name: 'Finance Officer',
    description: 'Manages invoices, supplier bills, expenses, payments, charge rules, and costing',
    permissions: [
      'dashboard.read',
      'assistant.use',
      'master.customers.read',
      'master.suppliers.read',
      'orders.read',
      'production.batch.read',
      'finance.summary.read',
      'finance.expense.read',
      'finance.expense.create',
      'finance.expense.approve',
      'finance.invoice.read',
      'finance.invoice.create',
      'finance.invoice.issue',
      'finance.payment.read',
      'finance.payment.create',
      'finance.payment.reverse',
      'finance.supplier_bill.read',
      'finance.supplier_bill.create',
      'finance.charge_rule.read',
      'finance.charge_rule.manage',
      'finance.costing.read',
      'reports.finance.read',
    ],
  },
  HR_MANAGER: {
    name: 'HR Manager',
    description: 'Manages employees, attendance approvals, salary structures, and payroll runs',
    permissions: [
      'dashboard.read',
      'assistant.use',
      'master.departments.read',
      'hr.employee.read',
      'hr.employee.manage',
      'hr.attendance.read',
      'hr.attendance.create',
      'hr.attendance.approve',
      'hr.salary.read',
      'hr.salary.manage',
      'hr.payroll.read',
      'hr.payroll.create',
      'hr.payroll.submit',
      'hr.payroll.approve',
      'hr.payroll.close',
      'hr.payroll.reverse',
      'reports.hr.read',
    ],
  },
  STAFF_OPERATOR: {
    name: 'Staff / Operator',
    description: 'Basic operational read access and stage entry',
    permissions: [
      'dashboard.read',
      'production.batch.read',
      'production.stage.read',
      'production.stage.create',
      'hr.attendance.read',
    ],
  },
};

const CORE_UNITS: Array<{
  code: string;
  name: string;
  dimension: UnitDimension;
  conversionFactor: string | null;
  isBaseUnit: boolean;
}> = [
  { code: 'PCS', name: 'Piece', dimension: UnitDimension.COUNT, conversionFactor: '1', isBaseUnit: true },
  { code: 'PAIR', name: 'Pair', dimension: UnitDimension.COUNT, conversionFactor: '2', isBaseUnit: false },
  { code: 'DOZEN', name: 'Dozen Pairs', dimension: UnitDimension.COUNT, conversionFactor: '24', isBaseUnit: false },
  { code: 'CARTON', name: 'Carton', dimension: UnitDimension.PACKAGING, conversionFactor: null, isBaseUnit: false },
  { code: 'GRAM', name: 'Gram', dimension: UnitDimension.WEIGHT, conversionFactor: '1', isBaseUnit: true },
  { code: 'KG', name: 'Kilogram', dimension: UnitDimension.WEIGHT, conversionFactor: '1000', isBaseUnit: false },
];

const CORE_DEPARTMENTS_AND_STAGES: Array<{
  deptCode: string;
  deptName: string;
  stageCode: string;
  stageName: string;
  sequence: number;
}> = [
  {
    deptCode: 'DEPT_MFG',
    deptName: 'Manufacturing',
    stageCode: 'MANUFACTURING',
    stageName: 'Manufacturing Machine Operation',
    sequence: 1,
  },
  {
    deptCode: 'DEPT_OVERLOCK',
    deptName: 'Overlocking',
    stageCode: 'OVERLOCKING',
    stageName: 'Overlocking Department',
    sequence: 2,
  },
  {
    deptCode: 'DEPT_CLIPPING',
    deptName: 'Clipping',
    stageCode: 'CLIPPING',
    stageName: 'Clipping Department',
    sequence: 3,
  },
  {
    deptCode: 'DEPT_PACKING',
    deptName: 'Master Packing',
    stageCode: 'MASTER_PACKING',
    stageName: 'Master Packing Machine',
    sequence: 4,
  },
];

async function main() {
  console.log('Bootstrapping controlled system configuration (no operational records)...');

  // 1. Permissions
  for (const perm of SYSTEM_PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: perm.code },
      update: { description: perm.description },
      create: perm,
    });
  }

  const allPermissions = await prisma.permission.findMany();
  const permByCode = new Map(allPermissions.map((p) => [p.code, p.id]));

  // 2. System Roles
  for (const [code, template] of Object.entries(SYSTEM_ROLE_TEMPLATES)) {
    const role = await prisma.role.upsert({
      where: { code },
      update: { name: template.name, description: template.description, isSystem: true },
      create: {
        code,
        name: template.name,
        description: template.description,
        isSystem: true,
      },
    });

    for (const permCode of template.permissions) {
      const permissionId = permByCode.get(permCode);
      if (!permissionId) continue;
      await prisma.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId } },
        update: {},
        create: { roleId: role.id, permissionId },
      });
    }
  }

  // 3. Measurement Units
  for (const unit of CORE_UNITS) {
    await prisma.measurementUnit.upsert({
      where: { code: unit.code },
      update: {
        name: unit.name,
        dimension: unit.dimension,
        conversionFactor: unit.conversionFactor,
        isBaseUnit: unit.isBaseUnit,
      },
      create: {
        code: unit.code,
        name: unit.name,
        dimension: unit.dimension,
        conversionFactor: unit.conversionFactor,
        isBaseUnit: unit.isBaseUnit,
      },
    });
  }

  // 4. Default Workflow Departments & Production Stages
  for (const item of CORE_DEPARTMENTS_AND_STAGES) {
    const dept = await prisma.department.upsert({
      where: { code: item.deptCode },
      update: { name: item.deptName },
      create: { code: item.deptCode, name: item.deptName, active: true },
    });

    await prisma.productionStage.upsert({
      where: { code: item.stageCode },
      update: {
        name: item.stageName,
        sequence: item.sequence,
        departmentId: dept.id,
      },
      create: {
        code: item.stageCode,
        name: item.stageName,
        sequence: item.sequence,
        departmentId: dept.id,
        requiresApproval: true,
        active: true,
      },
    });
  }

  // 5. Default Company Settings skeleton (empty legal/display names; workflow defaults)
  const existingSettings = await prisma.companySetting.findFirst();
  if (!existingSettings) {
    await prisma.companySetting.create({
      data: {
        legalName: '',
        displayName: '',
        timezone: 'UTC',
        baseCurrency: 'PKR',
        configuration: {
          reconciliationTolerance: '0',
          allowNegativeStock: false,
          enforceSeparationOfDuties: true,
          allowRework: false,
          weightBasis: null,
          payrollFrequency: null,
          inventoryValuationPolicy: null,
          allowMultiMachineSplit: true,
        },
      },
    });
  }

  console.log('System configuration bootstrap complete.');
}

main()
  .catch((err) => {
    console.error('System bootstrap failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
