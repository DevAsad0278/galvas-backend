import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DiscrepancyStatus, ProductionBatchStatus, SalesOrderStatus } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AuthenticatedUser } from '../../common/middleware/request-id.middleware';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(user: AuthenticatedUser) {
    const perms = new Set(user.permissions);
    const result: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
    };

    if (perms.has('orders.read')) {
      const [totalOrders, openOrders] = await Promise.all([
        this.prisma.salesOrder.count(),
        this.prisma.salesOrder.count({
          where: { status: { in: [SalesOrderStatus.CONFIRMED, SalesOrderStatus.IN_PRODUCTION] } },
        }),
      ]);
      result.orders = { totalOrders, openOrders };
    }

    if (perms.has('production.batch.read')) {
      const [activeBatches, awaitingVerification, openDiscrepancies] = await Promise.all([
        this.prisma.productionBatch.count({
          where: {
            status: {
              in: [ProductionBatchStatus.RELEASED, ProductionBatchStatus.IN_PROGRESS],
            },
          },
        }),
        this.prisma.productionBatch.count({
          where: { status: ProductionBatchStatus.AWAITING_VERIFICATION },
        }),
        this.prisma.productionDiscrepancy.count({
          where: {
            status: { in: [DiscrepancyStatus.OPEN, DiscrepancyStatus.UNDER_INVESTIGATION] },
          },
        }),
      ]);
      result.production = { activeBatches, awaitingVerification, openDiscrepancies };
    }

    if (perms.has('inventory.stock.read')) {
      const [materialsCount, ledgerEntriesCount] = await Promise.all([
        this.prisma.material.count({ where: { active: true } }),
        this.prisma.stockTransaction.count(),
      ]);
      result.inventory = { materialsCount, ledgerEntriesCount };
    }

    if (perms.has('hr.employee.read')) {
      const employeesCount = await this.prisma.employee.count();
      result.hr = { employeesCount };
    }

    if (perms.has('finance.summary.read')) {
      const [openInvoices, pendingExpenses] = await Promise.all([
        this.prisma.invoice.count({ where: { status: { in: ['ISSUED', 'PARTIALLY_PAID'] } } }),
        this.prisma.expense.count({ where: { status: { in: ['DRAFT', 'SUBMITTED'] } } }),
      ]);
      result.finance = { openInvoices, pendingExpenses };
    }

    return result;
  }
}

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get('summary')
  @RequirePermissions('dashboard.read')
  @ApiOperation({ summary: 'Permission-filtered operational dashboard KPIs' })
  summary(@CurrentUser() user: AuthenticatedUser) {
    return this.service.getSummary(user);
  }
}

@Module({
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
