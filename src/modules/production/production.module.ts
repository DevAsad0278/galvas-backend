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
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  BatchCostType,
  ChargeBasis,
  DiscrepancyStatus,
  DiscrepancyType,
  InspectionResult,
  Prisma,
  ProductionBatchStatus,
  StageTransactionStatus,
} from '@prisma/client';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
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
import { isPositive, toDecimal, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';
import { CompanySettingsService } from '../company-settings/company-settings.service';
import {
  canTransitionBatch,
  canTransitionStageTransaction,
  convertQuantityIfCompatible,
  evaluateStageReconciliation,
  validateStageQuantities,
} from './production.policy';

export class CreateProductionStageDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  code!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  sequence!: number;

  @ApiProperty()
  @IsUUID('4')
  departmentId!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;
}

export class UpdateProductionStageDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class CreateProductionBatchDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  batchNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  orderLineId!: string;

  @ApiProperty()
  @IsNumberString()
  plannedQuantity!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class UpdateProductionBatchDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  plannedQuantity?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  version?: number;
}

export class BatchesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ProductionBatchStatus })
  @IsOptional()
  @IsEnum(ProductionBatchStatus)
  status?: ProductionBatchStatus;
}

export class CreateStageTransactionDto {
  @ApiProperty()
  @IsUUID('4')
  stageId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  machineId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  operatorId?: string;

  @ApiProperty()
  @IsNumberString()
  receivedQty!: string;

  @ApiProperty()
  @IsNumberString()
  processedQty!: string;

  @ApiProperty()
  @IsNumberString()
  acceptedQty!: string;

  @ApiProperty()
  @IsNumberString()
  rejectedQty!: string;

  @ApiProperty()
  @IsNumberString()
  pendingQty!: string;

  @ApiProperty()
  @IsNumberString()
  transferredQty!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  startedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  completedAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class RejectStageTransactionDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class ResolveDiscrepancyDto {
  @ApiProperty({ enum: [DiscrepancyStatus.UNDER_INVESTIGATION, DiscrepancyStatus.RESOLVED, DiscrepancyStatus.ACCEPTED] })
  @IsEnum([DiscrepancyStatus.UNDER_INVESTIGATION, DiscrepancyStatus.RESOLVED, DiscrepancyStatus.ACCEPTED])
  status!: DiscrepancyStatus;

  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(1000)
  reason!: string;
}

export class ReconciliationQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DiscrepancyStatus })
  @IsOptional()
  @IsEnum(DiscrepancyStatus)
  status?: DiscrepancyStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  batchId?: string;
}

@Injectable()
export class ProductionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly settingsService: CompanySettingsService,
  ) {}

  listStages() {
    return this.prisma.productionStage.findMany({
      include: { department: true },
      orderBy: { sequence: 'asc' },
    });
  }

  async createStage(dto: CreateProductionStageDto, actorId: string, requestId?: string) {
    const dept = await this.prisma.department.findUnique({ where: { id: dto.departmentId } });
    if (!dept) throw new AppError('INVALID_DEPARTMENT', 'Department not found.', HttpStatus.BAD_REQUEST);
    return this.prisma.$transaction(async (tx) => {
      const stage = await tx.productionStage.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          sequence: dto.sequence,
          departmentId: dto.departmentId,
          requiresApproval: dto.requiresApproval ?? true,
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_STAGE_CREATED',
          entityType: 'production_stage',
          entityId: stage.id,
          afterData: stage,
          requestId,
        },
        tx,
      );
      return stage;
    });
  }

  async updateStage(id: string, dto: UpdateProductionStageDto, actorId: string, requestId?: string) {
    const existing = await this.prisma.productionStage.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Production stage not found.', HttpStatus.NOT_FOUND);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.productionStage.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          requiresApproval: dto.requiresApproval,
          active: dto.active,
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_STAGE_UPDATED',
          entityType: 'production_stage',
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

  async listBatches(query: BatchesQueryDto) {
    const where: Prisma.ProductionBatchWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.search) {
      where.batchNumber = { contains: query.search, mode: 'insensitive' };
    }
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.productionBatch.findMany({
        where,
        include: {
          unit: true,
          orderLine: { include: { product: true, order: { include: { customer: true } } } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.productionBatch.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getBatch(id: string) {
    const batch = await this.prisma.productionBatch.findUnique({
      where: { id },
      include: {
        unit: true,
        orderLine: { include: { product: true, order: { include: { customer: true } } } },
        stageTransactions: {
          include: { stage: true, machine: true, operator: true, unit: true },
          orderBy: { createdAt: 'asc' },
        },
        discrepancies: true,
        qualityInspections: true,
        finishedGoodsLots: true,
      },
    });
    if (!batch) throw new AppError('NOT_FOUND', 'Production batch not found.', HttpStatus.NOT_FOUND);
    return batch;
  }

  async getBatchTimeline(id: string) {
    const batch = await this.getBatch(id);
    const stages = await this.prisma.productionStage.findMany({
      where: { active: true },
      include: { department: true },
      orderBy: { sequence: 'asc' },
    });
    return {
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      status: batch.status,
      plannedQuantity: batch.plannedQuantity,
      unit: batch.unit,
      stages: stages.map((stage) => ({
        stage,
        transactions: batch.stageTransactions.filter((t) => t.stageId === stage.id),
      })),
      discrepancies: batch.discrepancies,
      qualityInspections: batch.qualityInspections,
      finishedGoodsLots: batch.finishedGoodsLots,
    };
  }

  async createBatch(dto: CreateProductionBatchDto, actorId: string, requestId?: string) {
    if (!isPositive(dto.plannedQuantity)) {
      throw new AppError('VALIDATION_ERROR', 'Planned quantity must be positive.', HttpStatus.BAD_REQUEST);
    }
    const [orderLine, unit] = await Promise.all([
      this.prisma.salesOrderLine.findUnique({
        where: { id: dto.orderLineId },
        include: { order: true },
      }),
      this.prisma.measurementUnit.findUnique({ where: { id: dto.unitId } }),
    ]);
    if (!orderLine) throw new AppError('INVALID_ORDER_LINE', 'Order line not found.', HttpStatus.BAD_REQUEST);
    if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);
    if (orderLine.order.status === 'DRAFT' || orderLine.order.status === 'CANCELLED') {
      throw new AppError(
        'INVALID_ORDER_STATE',
        'Order must be confirmed before creating a production batch.',
        HttpStatus.CONFLICT,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.productionBatch.create({
        data: {
          batchNumber: dto.batchNumber.trim().toUpperCase(),
          orderLineId: dto.orderLineId,
          plannedQuantity: toPrismaDecimal(dto.plannedQuantity),
          unitId: dto.unitId,
          status: ProductionBatchStatus.DRAFT,
          notes: dto.notes?.trim() ?? null,
          createdById: actorId,
        },
        include: { unit: true, orderLine: { include: { product: true, order: true } } },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_BATCH_CREATED',
          entityType: 'production_batch',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async updateBatch(id: string, dto: UpdateProductionBatchDto, actorId: string, requestId?: string) {
    const existing = await this.getBatch(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Batch was modified by another user.', HttpStatus.CONFLICT);
    }
    if (
      existing.status === ProductionBatchStatus.VERIFIED ||
      existing.status === ProductionBatchStatus.COMPLETED ||
      existing.status === ProductionBatchStatus.CANCELLED
    ) {
      throw new AppError(
        'INVALID_BATCH_STATE',
        `Batch cannot be edited in status ${existing.status}.`,
        HttpStatus.CONFLICT,
      );
    }
    if (dto.plannedQuantity !== undefined && !isPositive(dto.plannedQuantity)) {
      throw new AppError('VALIDATION_ERROR', 'Planned quantity must be positive.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.productionBatch.update({
        where: { id },
        data: {
          plannedQuantity:
            dto.plannedQuantity !== undefined ? toPrismaDecimal(dto.plannedQuantity) : undefined,
          notes: dto.notes !== undefined ? dto.notes.trim() : undefined,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_BATCH_UPDATED',
          entityType: 'production_batch',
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

  async transitionBatch(
    id: string,
    targetStatus: ProductionBatchStatus,
    actorId: string,
    requestId?: string,
  ) {
    const batch = await this.getBatch(id);
    if (!canTransitionBatch(batch.status, targetStatus)) {
      throw new AppError(
        'INVALID_BATCH_TRANSITION',
        `Transition from ${batch.status} to ${targetStatus} is not permitted.`,
        HttpStatus.CONFLICT,
      );
    }

    if (targetStatus === ProductionBatchStatus.VERIFIED) {
      // Enforce completion gate:
      // 1) All active production stages have at least one APPROVED transaction
      // 2) Zero OPEN / UNDER_INVESTIGATION discrepancies
      // 3) At least one PASSED quality inspection
      const activeStages = await this.prisma.productionStage.findMany({
        where: { active: true },
        orderBy: { sequence: 'asc' },
      });
      const approvedStageIds = new Set(
        batch.stageTransactions
          .filter((t) => t.status === StageTransactionStatus.APPROVED)
          .map((t) => t.stageId),
      );
      const missingStages = activeStages.filter((s) => !approvedStageIds.has(s.id));
      if (missingStages.length > 0) {
        throw new AppError(
          'COMPLETION_GATE_FAILED',
          `Required production stages are not approved: ${missingStages.map((s) => s.code).join(', ')}.`,
          HttpStatus.CONFLICT,
        );
      }

      const unresolved = batch.discrepancies.filter(
        (d) =>
          d.status === DiscrepancyStatus.OPEN ||
          d.status === DiscrepancyStatus.UNDER_INVESTIGATION,
      );
      if (unresolved.length > 0) {
        throw new AppError(
          'COMPLETION_GATE_FAILED',
          'All quantity discrepancies must be resolved or formally accepted before verification.',
          HttpStatus.CONFLICT,
        );
      }

      const passedInspection = batch.qualityInspections.some(
        (q) => q.inspectionResult === InspectionResult.PASSED,
      );
      if (!passedInspection) {
        throw new AppError(
          'COMPLETION_GATE_FAILED',
          'At least one PASSED quality inspection is required before batch verification.',
          HttpStatus.CONFLICT,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.productionBatch.update({
        where: { id },
        data: {
          status: targetStatus,
          startedAt:
            targetStatus === ProductionBatchStatus.IN_PROGRESS && !batch.startedAt
              ? new Date()
              : undefined,
          completedAt:
            targetStatus === ProductionBatchStatus.COMPLETED ? new Date() : undefined,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: `PRODUCTION_BATCH_${targetStatus}`,
          entityType: 'production_batch',
          entityId: id,
          beforeData: { status: batch.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async createStageTransaction(
    batchId: string,
    dto: CreateStageTransactionDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    const workflow = await this.settingsService.getWorkflowSettings();
    try {
      validateStageQuantities({
        receivedQty: dto.receivedQty,
        processedQty: dto.processedQty,
        acceptedQty: dto.acceptedQty,
        rejectedQty: dto.rejectedQty,
        pendingQty: dto.pendingQty,
        transferredQty: dto.transferredQty,
        allowRework: workflow.allowRework,
      });
    } catch (err) {
      throw new AppError('VALIDATION_ERROR', (err as Error).message, HttpStatus.BAD_REQUEST);
    }

    return this.idempotency.execute(
      idempotencyKey,
      `POST:/production/batches/${batchId}/stage-transactions`,
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        const batch = await tx.productionBatch.findUnique({
          where: { id: batchId },
          include: { orderLine: true },
        });
        if (!batch) throw new AppError('NOT_FOUND', 'Production batch not found.', HttpStatus.NOT_FOUND);
        if (
          batch.status === ProductionBatchStatus.DRAFT ||
          batch.status === ProductionBatchStatus.CANCELLED ||
          batch.status === ProductionBatchStatus.COMPLETED
        ) {
          throw new AppError(
            'INVALID_BATCH_STATE',
            `Cannot record stage transaction when batch is ${batch.status}.`,
            HttpStatus.CONFLICT,
          );
        }

        const [stage, unit] = await Promise.all([
          tx.productionStage.findUnique({ where: { id: dto.stageId } }),
          tx.measurementUnit.findUnique({ where: { id: dto.unitId } }),
        ]);
        if (!stage) throw new AppError('INVALID_STAGE', 'Production stage not found.', HttpStatus.BAD_REQUEST);
        if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);

        // Snapshot applicable effective-dated charge rule if configured
        const now = new Date();
        const chargeRule = await tx.chargeRule.findFirst({
          where: {
            stageId: stage.id,
            active: true,
            effectiveFrom: { lte: now },
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
            AND: [
              {
                OR: [
                  { productId: batch.orderLine.productId },
                  { productId: null },
                ],
              },
            ],
          },
          orderBy: [{ productId: 'desc' }, { effectiveFrom: 'desc' }],
        });

        let chargeRate: Prisma.Decimal | null = null;
        let chargeBasis: ChargeBasis | null = null;
        let chargeTotal: Prisma.Decimal | null = null;
        if (chargeRule) {
          chargeRate = chargeRule.rate;
          chargeBasis = chargeRule.basis;
          const mult =
            chargeRule.basis === ChargeBasis.PER_BATCH
              ? new Decimal(1)
              : toDecimal(dto.acceptedQty);
          chargeTotal = toPrismaDecimal(new Decimal(chargeRule.rate.toString()).mul(mult).toFixed(4));
        }

        const txn = await tx.stageTransaction.create({
          data: {
            batchId,
            stageId: dto.stageId,
            machineId: dto.machineId ?? null,
            operatorId: dto.operatorId ?? null,
            receivedQty: toPrismaDecimal(dto.receivedQty),
            processedQty: toPrismaDecimal(dto.processedQty),
            acceptedQty: toPrismaDecimal(dto.acceptedQty),
            rejectedQty: toPrismaDecimal(dto.rejectedQty),
            pendingQty: toPrismaDecimal(dto.pendingQty),
            transferredQty: toPrismaDecimal(dto.transferredQty),
            unitId: dto.unitId,
            chargeRate,
            chargeBasis,
            chargeTotal,
            status: StageTransactionStatus.DRAFT,
            notes: dto.notes?.trim() ?? null,
            startedAt: dto.startedAt ? new Date(dto.startedAt) : null,
            completedAt: dto.completedAt ? new Date(dto.completedAt) : null,
            recordedById: actorId,
          },
          include: { stage: true, unit: true, machine: true, operator: true },
        });

        // Reconciliation check against immediate prior sequence stage approved transactions
        const priorStage = await tx.productionStage.findFirst({
          where: { active: true, sequence: { lt: stage.sequence } },
          orderBy: { sequence: 'desc' },
        });

        let discrepancy: unknown = null;
        if (priorStage) {
          const priorTxns = await tx.stageTransaction.findMany({
            where: {
              batchId,
              stageId: priorStage.id,
              status: StageTransactionStatus.APPROVED,
            },
            include: { unit: true },
          });

          if (priorTxns.length > 0) {
            let expectedInCurrentUnit = new Decimal(0);
            for (const pt of priorTxns) {
              try {
                const converted = convertQuantityIfCompatible(
                  pt.transferredQty.toString(),
                  pt.unit,
                  unit,
                );
                expectedInCurrentUnit = expectedInCurrentUnit.add(converted);
              } catch (err) {
                throw new AppError('UNIT_CONVERSION_ERROR', (err as Error).message, HttpStatus.BAD_REQUEST);
              }
            }

            const existingCurrentTxns = await tx.stageTransaction.findMany({
              where: { batchId, stageId: stage.id },
              include: { unit: true },
            });
            let totalReceivedThisStage = new Decimal(0);
            for (const ct of existingCurrentTxns) {
              totalReceivedThisStage = totalReceivedThisStage.add(
                convertQuantityIfCompatible(ct.receivedQty.toString(), ct.unit, unit),
              );
            }

            const evalResult = evaluateStageReconciliation(
              expectedInCurrentUnit,
              totalReceivedThisStage,
              workflow.reconciliationTolerance ?? '0',
            );

            if (evalResult.hasDiscrepancy) {
              discrepancy = await tx.productionDiscrepancy.create({
                data: {
                  batchId,
                  stageTransactionId: txn.id,
                  discrepancyType: DiscrepancyType.STAGE_TRANSFER_VARIANCE,
                  expectedQty: toPrismaDecimal(evalResult.expectedQty),
                  actualQty: toPrismaDecimal(evalResult.actualQty),
                  varianceQty: toPrismaDecimal(evalResult.varianceQty),
                  status: DiscrepancyStatus.OPEN,
                },
              });
            }
          }
        }

        if (batch.status === ProductionBatchStatus.RELEASED) {
          await tx.productionBatch.update({
            where: { id: batchId },
            data: {
              status: ProductionBatchStatus.IN_PROGRESS,
              startedAt: batch.startedAt ?? new Date(),
              version: { increment: 1 },
            },
          });
        }

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: 'STAGE_TRANSACTION_RECORDED',
            entityType: 'stage_transaction',
            entityId: txn.id,
            afterData: { txn, discrepancy },
            requestId,
          },
          tx,
        );

        return { stageTransaction: txn, discrepancy };
      },
    );
  }

  async submitStageTransaction(id: string, actorId: string, requestId?: string) {
    const txn = await this.prisma.stageTransaction.findUnique({ where: { id } });
    if (!txn) throw new AppError('NOT_FOUND', 'Stage transaction not found.', HttpStatus.NOT_FOUND);
    if (!canTransitionStageTransaction(txn.status, StageTransactionStatus.SUBMITTED)) {
      throw new AppError('INVALID_STATE', `Cannot submit transaction in status ${txn.status}.`, HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.stageTransaction.update({
        where: { id },
        data: { status: StageTransactionStatus.SUBMITTED, version: { increment: 1 } },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'STAGE_TRANSACTION_SUBMITTED',
          entityType: 'stage_transaction',
          entityId: id,
          beforeData: { status: txn.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async approveStageTransaction(id: string, actorId: string, requestId?: string) {
    const txn = await this.prisma.stageTransaction.findUnique({
      where: { id },
      include: { stage: true, batch: true },
    });
    if (!txn) throw new AppError('NOT_FOUND', 'Stage transaction not found.', HttpStatus.NOT_FOUND);
    if (!canTransitionStageTransaction(txn.status, StageTransactionStatus.APPROVED)) {
      throw new AppError('INVALID_STATE', `Cannot approve transaction in status ${txn.status}.`, HttpStatus.CONFLICT);
    }

    const workflow = await this.settingsService.getWorkflowSettings();
    if (workflow.enforceSeparationOfDuties && txn.recordedById === actorId) {
      throw new AppError(
        'SEPARATION_OF_DUTIES',
        'Stage transaction recorder cannot approve their own submission.',
        HttpStatus.FORBIDDEN,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.stageTransaction.update({
        where: { id },
        data: {
          status: StageTransactionStatus.APPROVED,
          approvedById: actorId,
          completedAt: txn.completedAt ?? new Date(),
          version: { increment: 1 },
        },
      });

      // Record department charge into batch_cost_entries if chargeTotal is present
      if (txn.chargeTotal && new Decimal(txn.chargeTotal.toString()).gt(0)) {
        const settings = await tx.companySetting.findFirst();
        const costType = this.mapStageCodeToCostType(txn.stage.code);
        await tx.batchCostEntry.create({
          data: {
            batchId: txn.batchId,
            costType,
            sourceType: 'STAGE_TRANSACTION',
            sourceId: txn.id,
            quantity: txn.acceptedQty,
            unitId: txn.unitId,
            rate: txn.chargeRate,
            amount: txn.chargeTotal,
            currency: settings?.baseCurrency ?? 'PKR',
          },
        });
      }

      // If final stage is approved, move batch to AWAITING_VERIFICATION
      const lastStage = await tx.productionStage.findFirst({
        where: { active: true },
        orderBy: { sequence: 'desc' },
      });
      if (lastStage && lastStage.id === txn.stageId && txn.batch.status === ProductionBatchStatus.IN_PROGRESS) {
        await tx.productionBatch.update({
          where: { id: txn.batchId },
          data: { status: ProductionBatchStatus.AWAITING_VERIFICATION, version: { increment: 1 } },
        });
      }

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'STAGE_TRANSACTION_APPROVED',
          entityType: 'stage_transaction',
          entityId: id,
          beforeData: { status: txn.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );

      return updated;
    });
  }

  async rejectStageTransaction(
    id: string,
    dto: RejectStageTransactionDto,
    actorId: string,
    requestId?: string,
  ) {
    const txn = await this.prisma.stageTransaction.findUnique({ where: { id } });
    if (!txn) throw new AppError('NOT_FOUND', 'Stage transaction not found.', HttpStatus.NOT_FOUND);
    if (!canTransitionStageTransaction(txn.status, StageTransactionStatus.REJECTED)) {
      throw new AppError('INVALID_STATE', `Cannot reject transaction in status ${txn.status}.`, HttpStatus.CONFLICT);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.stageTransaction.update({
        where: { id },
        data: {
          status: StageTransactionStatus.REJECTED,
          rejectionReason: dto.reason.trim(),
          approvedById: actorId,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'STAGE_TRANSACTION_REJECTED',
          entityType: 'stage_transaction',
          entityId: id,
          beforeData: { status: txn.status },
          afterData: { status: updated.status, reason: dto.reason },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async listReconciliation(query: ReconciliationQueryDto) {
    const where: Prisma.ProductionDiscrepancyWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.batchId) where.batchId = query.batchId;

    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.productionDiscrepancy.findMany({
        where,
        include: {
          batch: { select: { id: true, batchNumber: true, status: true } },
          stageTransaction: { include: { stage: true, unit: true } },
          resolvedBy: { select: { id: true, email: true, displayName: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.productionDiscrepancy.count({ where }),
    ]);

    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async resolveDiscrepancy(
    id: string,
    dto: ResolveDiscrepancyDto,
    actorId: string,
    requestId?: string,
  ) {
    const existing = await this.prisma.productionDiscrepancy.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Discrepancy not found.', HttpStatus.NOT_FOUND);
    if (
      existing.status === DiscrepancyStatus.RESOLVED ||
      existing.status === DiscrepancyStatus.ACCEPTED
    ) {
      throw new AppError('ALREADY_RESOLVED', 'Discrepancy is already closed.', HttpStatus.CONFLICT);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.productionDiscrepancy.update({
        where: { id },
        data: {
          status: dto.status,
          reason: dto.reason.trim(),
          resolvedById:
            dto.status === DiscrepancyStatus.RESOLVED || dto.status === DiscrepancyStatus.ACCEPTED
              ? actorId
              : null,
          resolvedAt:
            dto.status === DiscrepancyStatus.RESOLVED || dto.status === DiscrepancyStatus.ACCEPTED
              ? new Date()
              : null,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_DISCREPANCY_RESOLVED',
          entityType: 'production_discrepancy',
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

  private mapStageCodeToCostType(stageCode: string): BatchCostType {
    switch (stageCode.toUpperCase()) {
      case 'MANUFACTURING':
        return BatchCostType.MANUFACTURING_CHARGE;
      case 'OVERLOCKING':
        return BatchCostType.OVERLOCKING_CHARGE;
      case 'CLIPPING':
        return BatchCostType.CLIPPING_CHARGE;
      case 'MASTER_PACKING':
        return BatchCostType.MASTER_PACKING_CHARGE;
      default:
        return BatchCostType.OTHER_DIRECT_COST;
    }
  }
}

@ApiTags('Production')
@ApiBearerAuth()
@Controller('production')
export class ProductionController {
  constructor(private readonly service: ProductionService) {}

  @Get('stages')
  @RequirePermissions('production.stage.read')
  @ApiOperation({ summary: 'List production stages' })
  listStages() {
    return this.service.listStages();
  }

  @Post('stages')
  @RequirePermissions('settings.workflow.manage')
  @ApiOperation({ summary: 'Create production stage' })
  createStage(
    @Body() dto: CreateProductionStageDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createStage(dto, actor.id, req.requestId);
  }

  @Patch('stages/:id')
  @RequirePermissions('settings.workflow.manage')
  @ApiOperation({ summary: 'Update production stage' })
  updateStage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductionStageDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateStage(id, dto, actor.id, req.requestId);
  }

  @Get('batches')
  @RequirePermissions('production.batch.read')
  @ApiOperation({ summary: 'List production batches' })
  listBatches(@Query() query: BatchesQueryDto) {
    return this.service.listBatches(query);
  }

  @Post('batches')
  @RequirePermissions('production.batch.create')
  @ApiOperation({ summary: 'Create production batch' })
  createBatch(
    @Body() dto: CreateProductionBatchDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createBatch(dto, actor.id, req.requestId);
  }

  @Get('batches/:id')
  @RequirePermissions('production.batch.read')
  @ApiOperation({ summary: 'Get production batch details' })
  getBatch(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getBatch(id);
  }

  @Patch('batches/:id')
  @RequirePermissions('production.batch.update')
  @ApiOperation({ summary: 'Update batch metadata (status changes require lifecycle actions)' })
  updateBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductionBatchDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateBatch(id, dto, actor.id, req.requestId);
  }

  @Get('batches/:id/timeline')
  @RequirePermissions('production.batch.read')
  @ApiOperation({ summary: 'Get stage-by-stage timeline for a production batch' })
  getTimeline(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getBatchTimeline(id);
  }

  @Post('batches/:id/release')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.batch.update')
  @ApiOperation({ summary: 'Release a draft batch to production' })
  releaseBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionBatch(id, ProductionBatchStatus.RELEASED, actor.id, req.requestId);
  }

  @Post('batches/:id/hold')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.batch.update')
  @ApiOperation({ summary: 'Place a production batch on hold' })
  holdBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionBatch(id, ProductionBatchStatus.ON_HOLD, actor.id, req.requestId);
  }

  @Post('batches/:id/verify')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.batch.verify')
  @ApiOperation({ summary: 'Verify batch after completion gate checks' })
  verifyBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionBatch(id, ProductionBatchStatus.VERIFIED, actor.id, req.requestId);
  }

  @Post('batches/:id/complete')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.batch.update')
  @ApiOperation({ summary: 'Complete a verified batch' })
  completeBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionBatch(id, ProductionBatchStatus.COMPLETED, actor.id, req.requestId);
  }

  @Post('batches/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.batch.update')
  @ApiOperation({ summary: 'Cancel a production batch' })
  cancelBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionBatch(id, ProductionBatchStatus.CANCELLED, actor.id, req.requestId);
  }

  @Post('batches/:id/stage-transactions')
  @RequirePermissions('production.stage.create')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Record a stage transaction with automatic reconciliation check' })
  createStageTransaction(
    @Param('id', ParseUUIDPipe) batchId: string,
    @Body() dto: CreateStageTransactionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createStageTransaction(batchId, dto, actor.id, idempotencyKey, req.requestId);
  }

  @Post('stage-transactions/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.stage.submit')
  @ApiOperation({ summary: 'Submit a stage transaction for approval' })
  submitStageTransaction(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.submitStageTransaction(id, actor.id, req.requestId);
  }

  @Post('stage-transactions/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.stage.approve')
  @ApiOperation({ summary: 'Approve a submitted stage transaction' })
  approveStageTransaction(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.approveStageTransaction(id, actor.id, req.requestId);
  }

  @Post('stage-transactions/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.stage.reject')
  @ApiOperation({ summary: 'Reject a submitted stage transaction' })
  rejectStageTransaction(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RejectStageTransactionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.rejectStageTransaction(id, dto, actor.id, req.requestId);
  }

  @Get('reconciliation')
  @RequirePermissions('production.reconciliation.read')
  @ApiOperation({ summary: 'List production quantity discrepancies' })
  listReconciliation(@Query() query: ReconciliationQueryDto) {
    return this.service.listReconciliation(query);
  }

  @Post('discrepancies/:id/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('production.reconciliation.resolve')
  @ApiOperation({ summary: 'Investigate or resolve a production discrepancy' })
  resolveDiscrepancy(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveDiscrepancyDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.resolveDiscrepancy(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [ProductionController],
  providers: [ProductionService, IdempotencyService],
  exports: [ProductionService],
})
export class ProductionModule {}
