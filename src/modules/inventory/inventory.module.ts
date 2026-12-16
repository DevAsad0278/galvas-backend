import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  BatchCostType,
  Prisma,
  ReservationStatus,
  StockTransactionType,
  SupplierBillStatus,
} from '@prisma/client';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';
import {
  AuthenticatedUser,
  RequestWithContext,
} from '../../common/middleware/request-id.middleware';
import {
  buildPaginatedResult,
  getPaginationSkipTake,
} from '../../common/pagination/pagination.util';
import { isNonNegative, isPositive, toDecimal, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';
import { CompanySettingsService } from '../company-settings/company-settings.service';
import { aggregateLedgerBalances, assertSufficientStock } from './inventory.policy';

export class MaterialInwardDto {
  @ApiProperty()
  @IsUUID('4')
  materialId!: string;

  @ApiProperty()
  @IsUUID('4')
  locationId!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  supplierId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  unitCost?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  referenceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  occurredAt?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  createSupplierBill?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  billNumber?: string;
}

export class MaterialIssueDto {
  @ApiProperty()
  @IsUUID('4')
  materialId!: string;

  @ApiProperty()
  @IsUUID('4')
  batchId!: string;

  @ApiProperty()
  @IsUUID('4')
  locationId!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  reservationId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  unitCost?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  referenceId?: string;
}

export class MaterialReturnDto {
  @ApiProperty()
  @IsUUID('4')
  materialId!: string;

  @ApiProperty()
  @IsUUID('4')
  batchId!: string;

  @ApiProperty()
  @IsUUID('4')
  locationId!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  originalIssueId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class StockAdjustmentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  materialId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  productId?: string;

  @ApiProperty()
  @IsUUID('4')
  locationId!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty({ enum: ['ADJUSTMENT', 'WASTAGE', 'REVERSAL'] })
  @IsEnum(['ADJUSTMENT', 'WASTAGE', 'REVERSAL'])
  adjustmentType!: 'ADJUSTMENT' | 'WASTAGE' | 'REVERSAL';

  @ApiProperty({ description: 'Signed quantity for ADJUSTMENT; positive for WASTAGE; ignored for REVERSAL if reversing txn' })
  @IsNumberString()
  quantity!: string;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  reversalOfId?: string;
}

export class CreateReservationDto {
  @ApiProperty()
  @IsUUID('4')
  materialId!: string;

  @ApiProperty()
  @IsUUID('4')
  batchId!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;
}

export class LedgerQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  materialId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  locationId?: string;

  @ApiPropertyOptional({ enum: StockTransactionType })
  @IsOptional()
  @IsEnum(StockTransactionType)
  transactionType?: StockTransactionType;
}

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly settingsService: CompanySettingsService,
  ) {}

  async listMaterialsWithBalances(query: PaginationQueryDto) {
    const where: Prisma.MaterialWhereInput = query.search
      ? {
          OR: [
            { materialCode: { contains: query.search, mode: 'insensitive' } },
            { name: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [materials, total] = await Promise.all([
      this.prisma.material.findMany({
        where,
        include: { baseUnit: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.material.count({ where }),
    ]);

    const materialIds = materials.map((m) => m.id);
    const ledgerEntries =
      materialIds.length > 0
        ? await this.prisma.stockTransaction.findMany({
            where: { materialId: { in: materialIds } },
            select: {
              materialId: true,
              productId: true,
              locationId: true,
              unitId: true,
              quantity: true,
            },
          })
        : [];

    const balances = aggregateLedgerBalances(ledgerEntries);
    const items = materials.map((m) => {
      const matBalances = balances
        .filter((b) => b.materialId === m.id)
        .map((b) => ({
          locationId: b.locationId,
          unitId: b.unitId,
          balance: b.balance.toFixed(6),
        }));
      return { ...m, balances: matBalances };
    });

    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async inward(
    dto: MaterialInwardDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Inward quantity must be positive.', HttpStatus.BAD_REQUEST);
    }
    if (dto.unitCost !== undefined && !isNonNegative(dto.unitCost)) {
      throw new AppError('VALIDATION_ERROR', 'Unit cost must be non-negative.', HttpStatus.BAD_REQUEST);
    }

    return this.idempotency.execute(
      idempotencyKey,
      'POST:/inventory/inward',
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        const [material, location, unit] = await Promise.all([
          tx.material.findUnique({ where: { id: dto.materialId } }),
          tx.stockLocation.findUnique({ where: { id: dto.locationId } }),
          tx.measurementUnit.findUnique({ where: { id: dto.unitId } }),
        ]);
        if (!material) throw new AppError('INVALID_MATERIAL', 'Material not found.', HttpStatus.BAD_REQUEST);
        if (!location) throw new AppError('INVALID_LOCATION', 'Stock location not found.', HttpStatus.BAD_REQUEST);
        if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);
        if (dto.supplierId) {
          const supplier = await tx.supplier.findUnique({ where: { id: dto.supplierId } });
          if (!supplier) throw new AppError('INVALID_SUPPLIER', 'Supplier not found.', HttpStatus.BAD_REQUEST);
        }

        const txn = await tx.stockTransaction.create({
          data: {
            materialId: dto.materialId,
            supplierId: dto.supplierId ?? null,
            locationId: dto.locationId,
            transactionType: StockTransactionType.INWARD,
            quantity: toPrismaDecimal(dto.quantity),
            unitId: dto.unitId,
            unitCost: dto.unitCost !== undefined ? toPrismaDecimal(dto.unitCost) : null,
            referenceType: 'INWARD',
            referenceId: dto.referenceId?.trim() ?? null,
            occurredAt: dto.occurredAt ? new Date(dto.occurredAt) : new Date(),
            createdById: actorId,
          },
          include: { material: true, location: true, unit: true, supplier: true },
        });

        let supplierBill: unknown = null;
        if (dto.createSupplierBill) {
          if (!dto.supplierId || dto.unitCost === undefined) {
            throw new AppError(
              'VALIDATION_ERROR',
              'supplierId and unitCost are required to create a supplier bill.',
              HttpStatus.BAD_REQUEST,
            );
          }
          const settings = await tx.companySetting.findFirst();
          const currency = settings?.baseCurrency ?? 'PKR';
          const total = toDecimal(dto.quantity).mul(toDecimal(dto.unitCost)).toFixed(4);
          const billNumber = dto.billNumber?.trim().toUpperCase() ?? `BILL-${Date.now()}`;
          supplierBill = await tx.supplierBill.create({
            data: {
              billNumber,
              supplierId: dto.supplierId,
              billDate: new Date(),
              total: toPrismaDecimal(total),
              currency,
              status: SupplierBillStatus.POSTED,
              notes: `Auto-created from inward ${txn.id}`,
            },
          });
        }

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: 'STOCK_INWARD_POSTED',
            entityType: 'stock_transaction',
            entityId: txn.id,
            afterData: { txn, supplierBill },
            requestId,
          },
          tx,
        );

        return { transaction: txn, supplierBill };
      },
    );
  }

  async issue(
    dto: MaterialIssueDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Issue quantity must be positive.', HttpStatus.BAD_REQUEST);
    }

    const workflow = await this.settingsService.getWorkflowSettings();

    return this.idempotency.execute(
      idempotencyKey,
      'POST:/inventory/issues',
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        const [material, batch, location, unit] = await Promise.all([
          tx.material.findUnique({ where: { id: dto.materialId } }),
          tx.productionBatch.findUnique({ where: { id: dto.batchId } }),
          tx.stockLocation.findUnique({ where: { id: dto.locationId } }),
          tx.measurementUnit.findUnique({ where: { id: dto.unitId } }),
        ]);
        if (!material) throw new AppError('INVALID_MATERIAL', 'Material not found.', HttpStatus.BAD_REQUEST);
        if (!batch) throw new AppError('INVALID_BATCH', 'Production batch not found.', HttpStatus.BAD_REQUEST);
        if (!location) throw new AppError('INVALID_LOCATION', 'Stock location not found.', HttpStatus.BAD_REQUEST);
        if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);

        const existingEntries = await tx.stockTransaction.findMany({
          where: {
            materialId: dto.materialId,
            locationId: dto.locationId,
            unitId: dto.unitId,
          },
          select: { quantity: true },
        });
        const currentBalance = existingEntries.reduce(
          (acc, row) => acc.add(new Decimal(row.quantity.toString())),
          new Decimal(0),
        );

        try {
          assertSufficientStock(currentBalance, dto.quantity, workflow.allowNegativeStock);
        } catch (err) {
          throw new AppError('INSUFFICIENT_STOCK', (err as Error).message, HttpStatus.CONFLICT);
        }

        const negativeQty = toDecimal(dto.quantity).neg();
        const txn = await tx.stockTransaction.create({
          data: {
            materialId: dto.materialId,
            batchId: dto.batchId,
            locationId: dto.locationId,
            transactionType: StockTransactionType.ISSUE_TO_PRODUCTION,
            quantity: toPrismaDecimal(negativeQty),
            unitId: dto.unitId,
            unitCost: dto.unitCost !== undefined ? toPrismaDecimal(dto.unitCost) : null,
            referenceType: 'PRODUCTION_BATCH',
            referenceId: dto.referenceId?.trim() ?? dto.batchId,
            createdById: actorId,
          },
          include: { material: true, location: true, unit: true, batch: true },
        });

        if (dto.unitCost !== undefined) {
          const settings = await tx.companySetting.findFirst();
          const amount = toDecimal(dto.quantity).mul(toDecimal(dto.unitCost)).toFixed(4);
          await tx.batchCostEntry.create({
            data: {
              batchId: dto.batchId,
              costType: BatchCostType.RAW_MATERIAL,
              sourceType: 'STOCK_ISSUE',
              sourceId: txn.id,
              quantity: toPrismaDecimal(dto.quantity),
              unitId: dto.unitId,
              rate: toPrismaDecimal(dto.unitCost),
              amount: toPrismaDecimal(amount),
              currency: settings?.baseCurrency ?? 'PKR',
            },
          });
        }

        if (dto.reservationId) {
          const reservation = await tx.materialReservation.findUnique({
            where: { id: dto.reservationId },
          });
          if (!reservation || reservation.status !== ReservationStatus.ACTIVE) {
            throw new AppError('INVALID_RESERVATION', 'Reservation is not active.', HttpStatus.CONFLICT);
          }
          await tx.materialReservation.update({
            where: { id: dto.reservationId },
            data: { status: ReservationStatus.CONSUMED, releasedAt: new Date() },
          });
        }

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: 'STOCK_ISSUED_TO_PRODUCTION',
            entityType: 'stock_transaction',
            entityId: txn.id,
            afterData: txn,
            requestId,
          },
          tx,
        );

        return txn;
      },
    );
  }

  async returnFromProduction(
    dto: MaterialReturnDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Return quantity must be positive.', HttpStatus.BAD_REQUEST);
    }

    return this.idempotency.execute(
      idempotencyKey,
      'POST:/inventory/returns',
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        const [material, batch, location, unit] = await Promise.all([
          tx.material.findUnique({ where: { id: dto.materialId } }),
          tx.productionBatch.findUnique({ where: { id: dto.batchId } }),
          tx.stockLocation.findUnique({ where: { id: dto.locationId } }),
          tx.measurementUnit.findUnique({ where: { id: dto.unitId } }),
        ]);
        if (!material) throw new AppError('INVALID_MATERIAL', 'Material not found.', HttpStatus.BAD_REQUEST);
        if (!batch) throw new AppError('INVALID_BATCH', 'Production batch not found.', HttpStatus.BAD_REQUEST);
        if (!location) throw new AppError('INVALID_LOCATION', 'Stock location not found.', HttpStatus.BAD_REQUEST);
        if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);

        const txn = await tx.stockTransaction.create({
          data: {
            materialId: dto.materialId,
            batchId: dto.batchId,
            locationId: dto.locationId,
            transactionType: StockTransactionType.RETURN_FROM_PRODUCTION,
            quantity: toPrismaDecimal(dto.quantity),
            unitId: dto.unitId,
            referenceType: dto.originalIssueId ? 'STOCK_ISSUE' : 'PRODUCTION_BATCH',
            referenceId: dto.originalIssueId ?? dto.batchId,
            reason: dto.reason?.trim() ?? null,
            createdById: actorId,
          },
          include: { material: true, location: true, unit: true, batch: true },
        });

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: 'STOCK_RETURNED_FROM_PRODUCTION',
            entityType: 'stock_transaction',
            entityId: txn.id,
            afterData: txn,
            requestId,
          },
          tx,
        );

        return txn;
      },
    );
  }

  async adjust(
    dto: StockAdjustmentDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    if (!dto.materialId && !dto.productId) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Either materialId or productId must be specified.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const workflow = await this.settingsService.getWorkflowSettings();

    return this.idempotency.execute(
      idempotencyKey,
      'POST:/inventory/adjustments',
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        let txnType: StockTransactionType;
        let deltaQty: Decimal;
        let reversalOfId: string | null = null;
        let materialId = dto.materialId ?? null;
        let productId = dto.productId ?? null;
        let locationId = dto.locationId;
        let unitId = dto.unitId;

        if (dto.adjustmentType === 'REVERSAL') {
          if (!dto.reversalOfId) {
            throw new AppError('VALIDATION_ERROR', 'reversalOfId is required for REVERSAL.', HttpStatus.BAD_REQUEST);
          }
          const orig = await tx.stockTransaction.findUnique({ where: { id: dto.reversalOfId } });
          if (!orig) {
            throw new AppError('NOT_FOUND', 'Original stock transaction not found.', HttpStatus.NOT_FOUND);
          }
          const alreadyReversed = await tx.stockTransaction.findFirst({
            where: { reversalOfId: orig.id },
          });
          if (alreadyReversed) {
            throw new AppError('ALREADY_REVERSED', 'Transaction has already been reversed.', HttpStatus.CONFLICT);
          }
          txnType = StockTransactionType.REVERSAL;
          deltaQty = new Decimal(orig.quantity.toString()).neg();
          reversalOfId = orig.id;
          materialId = orig.materialId;
          productId = orig.productId;
          locationId = orig.locationId;
          unitId = orig.unitId;
        } else if (dto.adjustmentType === 'WASTAGE') {
          if (!isPositive(dto.quantity)) {
            throw new AppError('VALIDATION_ERROR', 'Wastage quantity must be positive.', HttpStatus.BAD_REQUEST);
          }
          txnType = StockTransactionType.WASTAGE;
          deltaQty = toDecimal(dto.quantity).neg();
        } else {
          const parsed = toDecimal(dto.quantity);
          if (parsed.eq(0)) {
            throw new AppError('VALIDATION_ERROR', 'Adjustment quantity cannot be zero.', HttpStatus.BAD_REQUEST);
          }
          txnType = StockTransactionType.ADJUSTMENT;
          deltaQty = parsed;
        }

        if (deltaQty.lt(0)) {
          const entries = await tx.stockTransaction.findMany({
            where: { materialId, productId, locationId, unitId },
            select: { quantity: true },
          });
          const avail = entries.reduce(
            (acc, e) => acc.add(new Decimal(e.quantity.toString())),
            new Decimal(0),
          );
          try {
            assertSufficientStock(avail, deltaQty.abs(), workflow.allowNegativeStock);
          } catch (err) {
            throw new AppError('INSUFFICIENT_STOCK', (err as Error).message, HttpStatus.CONFLICT);
          }
        }

        const txn = await tx.stockTransaction.create({
          data: {
            materialId,
            productId,
            locationId,
            unitId,
            transactionType: txnType,
            quantity: toPrismaDecimal(deltaQty),
            referenceType: reversalOfId ? 'REVERSAL' : dto.adjustmentType,
            referenceId: reversalOfId,
            reason: dto.reason.trim(),
            reversalOfId,
            createdById: actorId,
          },
          include: { material: true, product: true, location: true, unit: true },
        });

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: `STOCK_${dto.adjustmentType}_POSTED`,
            entityType: 'stock_transaction',
            entityId: txn.id,
            afterData: txn,
            requestId,
          },
          tx,
        );

        return txn;
      },
    );
  }

  async ledger(query: LedgerQueryDto) {
    const where: Prisma.StockTransactionWhereInput = {};
    if (query.materialId) where.materialId = query.materialId;
    if (query.locationId) where.locationId = query.locationId;
    if (query.transactionType) where.transactionType = query.transactionType;

    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.stockTransaction.findMany({
        where,
        include: {
          material: { select: { id: true, materialCode: true, name: true } },
          product: { select: { id: true, sku: true, name: true } },
          location: { select: { id: true, code: true, name: true } },
          unit: { select: { id: true, code: true, name: true } },
          batch: { select: { id: true, batchNumber: true } },
        },
        orderBy: { occurredAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.stockTransaction.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async balances(materialId?: string, locationId?: string) {
    const where: Prisma.StockTransactionWhereInput = {};
    if (materialId) where.materialId = materialId;
    if (locationId) where.locationId = locationId;

    const entries = await this.prisma.stockTransaction.findMany({
      where,
      select: {
        materialId: true,
        productId: true,
        locationId: true,
        unitId: true,
        quantity: true,
      },
    });

    const grouped = aggregateLedgerBalances(entries);
    if (grouped.length === 0) return [];

    const [materials, products, locations, units] = await Promise.all([
      this.prisma.material.findMany({ select: { id: true, materialCode: true, name: true, reorderLevel: true } }),
      this.prisma.product.findMany({ select: { id: true, sku: true, name: true } }),
      this.prisma.stockLocation.findMany({ select: { id: true, code: true, name: true, locationType: true } }),
      this.prisma.measurementUnit.findMany({ select: { id: true, code: true, name: true } }),
    ]);

    const matMap = new Map(materials.map((m) => [m.id, m]));
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const locMap = new Map(locations.map((l) => [l.id, l]));
    const unitMap = new Map(units.map((u) => [u.id, u]));

    return grouped.map((g) => ({
      material: g.materialId ? matMap.get(g.materialId) ?? null : null,
      product: g.productId ? prodMap.get(g.productId) ?? null : null,
      location: locMap.get(g.locationId) ?? null,
      unit: unitMap.get(g.unitId) ?? null,
      balance: g.balance.toFixed(6),
    }));
  }

  async materialMovements(materialId: string, query: PaginationQueryDto) {
    const mat = await this.prisma.material.findUnique({ where: { id: materialId } });
    if (!mat) throw new AppError('NOT_FOUND', 'Material not found.', HttpStatus.NOT_FOUND);
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const where: Prisma.StockTransactionWhereInput = { materialId };
    const [items, total] = await Promise.all([
      this.prisma.stockTransaction.findMany({
        where,
        include: { location: true, unit: true, batch: true },
        orderBy: { occurredAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.stockTransaction.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async listReservations(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.materialReservation.findMany({
        include: { material: true, batch: true, unit: true },
        orderBy: { reservedAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.materialReservation.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createReservation(dto: CreateReservationDto, actorId: string, requestId?: string) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Reservation quantity must be positive.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.materialReservation.create({
        data: {
          materialId: dto.materialId,
          batchId: dto.batchId,
          unitId: dto.unitId,
          quantity: toPrismaDecimal(dto.quantity),
          status: ReservationStatus.ACTIVE,
        },
        include: { material: true, batch: true, unit: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MATERIAL_RESERVED',
          entityType: 'material_reservation',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async releaseReservation(id: string, actorId: string, requestId?: string) {
    const existing = await this.prisma.materialReservation.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Reservation not found.', HttpStatus.NOT_FOUND);
    if (existing.status !== ReservationStatus.ACTIVE) {
      throw new AppError('INVALID_STATE', 'Only ACTIVE reservations can be released.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.materialReservation.update({
        where: { id },
        data: { status: ReservationStatus.RELEASED, releasedAt: new Date() },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MATERIAL_RESERVATION_RELEASED',
          entityType: 'material_reservation',
          entityId: id,
          beforeData: existing,
          afterData: updated,
          requestId,
        },
        tx,
      );
      return updated;
    });
  }
}

@ApiTags('Inventory')
@ApiBearerAuth()
@Controller('inventory')
export class InventoryController {
  constructor(private readonly service: InventoryService) {}

  @Get('materials')
  @RequirePermissions('inventory.stock.read')
  @ApiOperation({ summary: 'List materials with ledger-derived balances' })
  listMaterials(@Query() query: PaginationQueryDto) {
    return this.service.listMaterialsWithBalances(query);
  }

  @Post('inward')
  @RequirePermissions('inventory.stock.post')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Post raw material inward ledger entry' })
  inward(
    @Body() dto: MaterialInwardDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.inward(dto, actor.id, idempotencyKey, req.requestId);
  }

  @Post('issues')
  @RequirePermissions('inventory.stock.post')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Issue raw material to a production batch' })
  issue(
    @Body() dto: MaterialIssueDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.issue(dto, actor.id, idempotencyKey, req.requestId);
  }

  @Post('returns')
  @RequirePermissions('inventory.stock.post')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Return unused material from production batch' })
  returnMaterial(
    @Body() dto: MaterialReturnDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.returnFromProduction(dto, actor.id, idempotencyKey, req.requestId);
  }

  @Post('adjustments')
  @RequirePermissions('inventory.stock.adjust')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Post permission-controlled stock adjustment, wastage, or reversal' })
  adjust(
    @Body() dto: StockAdjustmentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.adjust(dto, actor.id, idempotencyKey, req.requestId);
  }

  @Get('ledger')
  @RequirePermissions('inventory.stock.read')
  @ApiOperation({ summary: 'List stock ledger entries' })
  ledger(@Query() query: LedgerQueryDto) {
    return this.service.ledger(query);
  }

  @Get('balances')
  @RequirePermissions('inventory.stock.read')
  @ApiOperation({ summary: 'Compute stock balances from ledger' })
  balances(
    @Query('materialId') materialId?: string,
    @Query('locationId') locationId?: string,
  ) {
    return this.service.balances(materialId, locationId);
  }

  @Get('materials/:id/movements')
  @RequirePermissions('inventory.stock.read')
  @ApiOperation({ summary: 'Get stock movements for a specific material' })
  materialMovements(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PaginationQueryDto,
  ) {
    return this.service.materialMovements(id, query);
  }

  @Get('reservations')
  @RequirePermissions('inventory.stock.read')
  @ApiOperation({ summary: 'List material reservations' })
  listReservations(@Query() query: PaginationQueryDto) {
    return this.service.listReservations(query);
  }

  @Post('reservations')
  @RequirePermissions('inventory.stock.reserve')
  @ApiOperation({ summary: 'Reserve material for a production batch' })
  createReservation(
    @Body() dto: CreateReservationDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createReservation(dto, actor.id, req.requestId);
  }

  @Post('reservations/:id/release')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('inventory.stock.reserve')
  @ApiOperation({ summary: 'Release an active material reservation' })
  releaseReservation(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.releaseReservation(id, actor.id, req.requestId);
  }
}

@Module({
  controllers: [InventoryController],
  providers: [InventoryService, IdempotencyService],
  exports: [InventoryService],
})
export class InventoryModule {}
