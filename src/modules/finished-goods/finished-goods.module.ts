import {
  Body,
  Controller,
  Get,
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
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  InspectionResult,
  ProductionBatchStatus,
  QualityStatus,
  StockTransactionType,
} from '@prisma/client';
import { IsEnum, IsNumberString, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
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

export class CreateFinishedGoodsLotDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  lotNumber!: string;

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

  @ApiPropertyOptional({ enum: QualityStatus, default: QualityStatus.VERIFIED })
  @IsOptional()
  @IsEnum(QualityStatus)
  qualityStatus?: QualityStatus;
}

export class TransferFinishedGoodsLotDto {
  @ApiProperty()
  @IsUUID('4')
  targetLocationId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  newLotNumber?: string;
}

@Injectable()
export class FinishedGoodsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listLots(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.finishedGoodsLot.findMany({
        include: {
          batch: { select: { id: true, batchNumber: true, status: true } },
          product: true,
          location: true,
          unit: true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.finishedGoodsLot.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createLot(dto: CreateFinishedGoodsLotDto, actorId: string, requestId?: string) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Lot quantity must be positive.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.productionBatch.findUnique({
        where: { id: dto.batchId },
        include: {
          orderLine: true,
          qualityInspections: true,
          finishedGoodsLots: true,
        },
      });
      if (!batch) throw new AppError('NOT_FOUND', 'Production batch not found.', HttpStatus.NOT_FOUND);
      if (
        batch.status !== ProductionBatchStatus.VERIFIED &&
        batch.status !== ProductionBatchStatus.COMPLETED
      ) {
        throw new AppError(
          'UNVERIFIED_PRODUCTION',
          'Finished goods cannot be created from unverified production.',
          HttpStatus.CONFLICT,
        );
      }

      const [location, unit] = await Promise.all([
        tx.stockLocation.findUnique({ where: { id: dto.locationId } }),
        tx.measurementUnit.findUnique({ where: { id: dto.unitId } }),
      ]);
      if (!location) throw new AppError('INVALID_LOCATION', 'Stock location not found.', HttpStatus.BAD_REQUEST);
      if (!unit) throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);

      const passedQty = batch.qualityInspections
        .filter((q) => q.inspectionResult === InspectionResult.PASSED)
        .reduce((acc, q) => acc.add(new Decimal(q.acceptedQty.toString())), new Decimal(0));
      const existingLotQty = batch.finishedGoodsLots.reduce(
        (acc, l) => acc.add(new Decimal(l.quantity.toString())),
        new Decimal(0),
      );
      if (existingLotQty.add(toDecimal(dto.quantity)).gt(passedQty)) {
        throw new AppError(
          'EXCEEDS_VERIFIED_QUANTITY',
          `Finished goods total (${existingLotQty.add(toDecimal(dto.quantity)).toFixed(6)}) exceeds verified accepted quantity (${passedQty.toFixed(6)}).`,
          HttpStatus.CONFLICT,
        );
      }

      const lot = await tx.finishedGoodsLot.create({
        data: {
          lotNumber: dto.lotNumber.trim().toUpperCase(),
          batchId: batch.id,
          productId: batch.orderLine.productId,
          locationId: dto.locationId,
          quantity: toPrismaDecimal(dto.quantity),
          unitId: dto.unitId,
          qualityStatus: dto.qualityStatus ?? QualityStatus.VERIFIED,
        },
        include: { batch: true, product: true, location: true, unit: true },
      });

      await tx.stockTransaction.create({
        data: {
          productId: batch.orderLine.productId,
          batchId: batch.id,
          locationId: dto.locationId,
          transactionType: StockTransactionType.FINISHED_GOODS_RECEIPT,
          quantity: toPrismaDecimal(dto.quantity),
          unitId: dto.unitId,
          referenceType: 'FINISHED_GOODS_LOT',
          referenceId: lot.id,
          createdById: actorId,
        },
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'FINISHED_GOODS_LOT_CREATED',
          entityType: 'finished_goods_lot',
          entityId: lot.id,
          afterData: lot,
          requestId,
        },
        tx,
      );

      return lot;
    });
  }

  async transferLot(
    lotId: string,
    dto: TransferFinishedGoodsLotDto,
    actorId: string,
    requestId?: string,
  ) {
    if (!isPositive(dto.quantity)) {
      throw new AppError('VALIDATION_ERROR', 'Transfer quantity must be positive.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      const lot = await tx.finishedGoodsLot.findUnique({ where: { id: lotId } });
      if (!lot) throw new AppError('NOT_FOUND', 'Finished goods lot not found.', HttpStatus.NOT_FOUND);
      if (lot.locationId === dto.targetLocationId) {
        throw new AppError('VALIDATION_ERROR', 'Target location must differ from current location.', HttpStatus.BAD_REQUEST);
      }
      const targetLoc = await tx.stockLocation.findUnique({ where: { id: dto.targetLocationId } });
      if (!targetLoc) throw new AppError('INVALID_LOCATION', 'Target location not found.', HttpStatus.BAD_REQUEST);

      const transferQty = toDecimal(dto.quantity);
      const currentQty = new Decimal(lot.quantity.toString());
      if (transferQty.gt(currentQty)) {
        throw new AppError('INSUFFICIENT_QUANTITY', 'Transfer quantity exceeds available lot quantity.', HttpStatus.CONFLICT);
      }

      let updatedSource: unknown;
      let targetLot: unknown;

      if (transferQty.eq(currentQty)) {
        updatedSource = await tx.finishedGoodsLot.update({
          where: { id: lot.id },
          data: { locationId: dto.targetLocationId, version: { increment: 1 } },
          include: { location: true, product: true, unit: true },
        });
        targetLot = updatedSource;
      } else {
        updatedSource = await tx.finishedGoodsLot.update({
          where: { id: lot.id },
          data: {
            quantity: toPrismaDecimal(currentQty.sub(transferQty)),
            version: { increment: 1 },
          },
        });
        targetLot = await tx.finishedGoodsLot.create({
          data: {
            lotNumber: dto.newLotNumber?.trim().toUpperCase() ?? `${lot.lotNumber}-T${Date.now().toString().slice(-4)}`,
            batchId: lot.batchId,
            productId: lot.productId,
            locationId: dto.targetLocationId,
            quantity: toPrismaDecimal(transferQty),
            unitId: lot.unitId,
            qualityStatus: lot.qualityStatus,
          },
          include: { location: true, product: true, unit: true },
        });
      }

      await tx.stockTransaction.createMany({
        data: [
          {
            productId: lot.productId,
            batchId: lot.batchId,
            locationId: lot.locationId,
            transactionType: StockTransactionType.TRANSFER_OUT,
            quantity: toPrismaDecimal(transferQty.neg()),
            unitId: lot.unitId,
            referenceType: 'LOT_TRANSFER',
            referenceId: lot.id,
            createdById: actorId,
          },
          {
            productId: lot.productId,
            batchId: lot.batchId,
            locationId: dto.targetLocationId,
            transactionType: StockTransactionType.TRANSFER_IN,
            quantity: toPrismaDecimal(transferQty),
            unitId: lot.unitId,
            referenceType: 'LOT_TRANSFER',
            referenceId: lot.id,
            createdById: actorId,
          },
        ],
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'FINISHED_GOODS_LOT_TRANSFERRED',
          entityType: 'finished_goods_lot',
          entityId: lot.id,
          beforeData: lot,
          afterData: { updatedSource, targetLot },
          requestId,
        },
        tx,
      );

      return { sourceLot: updatedSource, targetLot };
    });
  }
}

@ApiTags('Finished Goods')
@ApiBearerAuth()
@Controller('finished-goods')
export class FinishedGoodsController {
  constructor(private readonly service: FinishedGoodsService) {}

  @Get('lots')
  @RequirePermissions('finished_goods.lot.read')
  @ApiOperation({ summary: 'List finished goods lots' })
  listLots(@Query() query: PaginationQueryDto) {
    return this.service.listLots(query);
  }

  @Post('lots')
  @RequirePermissions('finished_goods.lot.create')
  @ApiOperation({ summary: 'Create finished goods lot from a verified batch' })
  createLot(
    @Body() dto: CreateFinishedGoodsLotDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createLot(dto, actor.id, req.requestId);
  }

  @Post('lots/:id/transfer')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('finished_goods.lot.transfer')
  @ApiOperation({ summary: 'Transfer finished goods lot to another location' })
  transferLot(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransferFinishedGoodsLotDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transferLot(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [FinishedGoodsController],
  providers: [FinishedGoodsService],
  exports: [FinishedGoodsService],
})
export class FinishedGoodsModule {}
