import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { DiscrepancyStatus, Prisma } from '@prisma/client';
import { IsDateString, IsOptional } from 'class-validator';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/database/prisma.service';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { FinanceModule, FinanceService } from '../finance/finance.module';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';

class ReportDateRangeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  to?: string;
}

@Injectable()
export class ReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventoryService: InventoryService,
    private readonly financeService: FinanceService,
  ) {}

  async productionReport(query: ReportDateRangeDto) {
    const where: Prisma.ProductionBatchWhereInput = {};
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: new Date(query.to) } : {}),
      };
    }

    const [batches, openDiscrepancies, stageSummary] = await Promise.all([
      this.prisma.productionBatch.groupBy({
        by: ['status'],
        where,
        _count: { _all: true },
        _sum: { plannedQuantity: true },
      }),
      this.prisma.productionDiscrepancy.count({
        where: {
          status: { in: [DiscrepancyStatus.OPEN, DiscrepancyStatus.UNDER_INVESTIGATION] },
        },
      }),
      this.prisma.stageTransaction.groupBy({
        by: ['stageId', 'status'],
        _count: { _all: true },
        _sum: { acceptedQty: true, rejectedQty: true },
      }),
    ]);

    return {
      dateRange: { from: query.from ?? null, to: query.to ?? null },
      batchesByStatus: batches.map((b) => ({
        status: b.status,
        count: b._count._all,
        plannedQuantity: b._sum.plannedQuantity?.toString() ?? '0',
      })),
      openDiscrepancies,
      stageSummary: stageSummary.map((s) => ({
        stageId: s.stageId,
        status: s.status,
        count: s._count._all,
        acceptedQty: s._sum.acceptedQty?.toString() ?? '0',
        rejectedQty: s._sum.rejectedQty?.toString() ?? '0',
      })),
    };
  }

  async inventoryReport() {
    const [balances, materials] = await Promise.all([
      this.inventoryService.balances(),
      this.prisma.material.findMany({ include: { baseUnit: true } }),
    ]);

    const lowStock = materials.filter((m) => {
      const totalBal = balances
        .filter((b) => b.material?.id === m.id)
        .reduce((acc, b) => acc.add(new Decimal(b.balance)), new Decimal(0));
      return totalBal.lte(new Decimal(m.reorderLevel.toString()));
    });

    return {
      generatedAt: new Date().toISOString(),
      totalMaterials: materials.length,
      balanceRows: balances,
      lowStockMaterials: lowStock.map((m) => ({
        id: m.id,
        materialCode: m.materialCode,
        name: m.name,
        reorderLevel: m.reorderLevel.toString(),
      })),
    };
  }

  financeReport(query: ReportDateRangeDto) {
    return this.financeService.summary(query);
  }

  async hrReport(query: ReportDateRangeDto) {
    const [employeesByStatus, payrollRuns] = await Promise.all([
      this.prisma.employee.groupBy({
        by: ['employmentStatus'],
        _count: { _all: true },
      }),
      this.prisma.payrollRun.findMany({
        where:
          query.from || query.to
            ? {
                periodStart: query.from ? { gte: new Date(query.from) } : undefined,
                periodEnd: query.to ? { lte: new Date(query.to) } : undefined,
              }
            : undefined,
        include: { lines: true },
        orderBy: { periodEnd: 'desc' },
      }),
    ]);

    return {
      dateRange: { from: query.from ?? null, to: query.to ?? null },
      employeesByStatus: employeesByStatus.map((e) => ({
        status: e.employmentStatus,
        count: e._count._all,
      })),
      payrollRuns: payrollRuns.map((r) => ({
        id: r.id,
        runNumber: r.runNumber,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        status: r.status,
        employeeCount: r.lines.length,
        totalNetPay: r.lines
          .reduce((acc, l) => acc.add(new Decimal(l.netPay.toString())), new Decimal(0))
          .toFixed(4),
      })),
    };
  }
}

@ApiTags('Reports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Get('production')
  @RequirePermissions('reports.production.read')
  @ApiOperation({ summary: 'Production status and stage report' })
  production(@Query() query: ReportDateRangeDto) {
    return this.service.productionReport(query);
  }

  @Get('inventory')
  @RequirePermissions('reports.inventory.read')
  @ApiOperation({ summary: 'Ledger-derived inventory balance report' })
  inventory() {
    return this.service.inventoryReport();
  }

  @Get('finance')
  @RequirePermissions('reports.finance.read')
  @ApiOperation({ summary: 'Finance summary report' })
  finance(@Query() query: ReportDateRangeDto) {
    return this.service.financeReport(query);
  }

  @Get('hr')
  @RequirePermissions('reports.hr.read')
  @ApiOperation({ summary: 'HR and payroll summary report' })
  hr(@Query() query: ReportDateRangeDto) {
    return this.service.hrReport(query);
  }
}

@Module({
  imports: [InventoryModule, FinanceModule],
  controllers: [ReportsController],
  providers: [ReportsService],
  exports: [ReportsService],
})
export class ReportsModule {}
