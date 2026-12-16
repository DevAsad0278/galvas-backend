import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Injectable,
  Module,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { InspectionResult, Prisma, ProductionBatchStatus } from '@prisma/client';
import { IsEnum, IsNumberString, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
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
import { isNonNegative, isPositive, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';

export class CreateQualityInspectionDto {
  @ApiProperty()
  @IsUUID('4')
  batchId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  stageId?: string;

  @ApiProperty()
  @IsNumberString()
  inspectedQty!: string;

  @ApiProperty()
  @IsNumberString()
  acceptedQty!: string;

  @ApiProperty()
  @IsNumberString()
  rejectedQty!: string;

  @ApiProperty({ enum: InspectionResult })
  @IsEnum(InspectionResult)
  inspectionResult!: InspectionResult;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

@Injectable()
export class QualityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.qualityInspection.findMany({
        include: {
          batch: { select: { id: true, batchNumber: true, status: true } },
          stage: true,
          inspector: { select: { id: true, email: true, displayName: true } },
        },
        orderBy: { inspectedAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.qualityInspection.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async pending(query: PaginationQueryDto) {
    const where: Prisma.ProductionBatchWhereInput = {
      status: {
        in: [ProductionBatchStatus.IN_PROGRESS, ProductionBatchStatus.AWAITING_VERIFICATION],
      },
      qualityInspections: {
        none: { inspectionResult: InspectionResult.PASSED },
      },
    };
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.productionBatch.findMany({
        where,
        include: {
          unit: true,
          orderLine: { include: { product: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.productionBatch.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async create(dto: CreateQualityInspectionDto, actorId: string, requestId?: string) {
    if (!isPositive(dto.inspectedQty)) {
      throw new AppError('VALIDATION_ERROR', 'inspectedQty must be positive.', HttpStatus.BAD_REQUEST);
    }
    if (!isNonNegative(dto.acceptedQty) || !isNonNegative(dto.rejectedQty)) {
      throw new AppError('VALIDATION_ERROR', 'acceptedQty and rejectedQty must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    const inspected = new Decimal(dto.inspectedQty);
    const accepted = new Decimal(dto.acceptedQty);
    const rejected = new Decimal(dto.rejectedQty);
    if (accepted.add(rejected).gt(inspected)) {
      throw new AppError(
        'VALIDATION_ERROR',
        'acceptedQty + rejectedQty cannot exceed inspectedQty.',
        HttpStatus.BAD_REQUEST,
      );
    }

    const batch = await this.prisma.productionBatch.findUnique({ where: { id: dto.batchId } });
    if (!batch) throw new AppError('INVALID_BATCH', 'Production batch not found.', HttpStatus.BAD_REQUEST);

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.qualityInspection.create({
        data: {
          batchId: dto.batchId,
          stageId: dto.stageId ?? null,
          inspectedQty: toPrismaDecimal(inspected),
          acceptedQty: toPrismaDecimal(accepted),
          rejectedQty: toPrismaDecimal(rejected),
          inspectionResult: dto.inspectionResult,
          notes: dto.notes?.trim() ?? null,
          inspectorId: actorId,
        },
        include: { batch: true, stage: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'QUALITY_INSPECTION_RECORDED',
          entityType: 'quality_inspection',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }
}

@ApiTags('Quality')
@ApiBearerAuth()
@Controller('quality')
export class QualityController {
  constructor(private readonly service: QualityService) {}

  @Get('inspections')
  @RequirePermissions('quality.inspection.read')
  @ApiOperation({ summary: 'List quality inspections' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get('pending')
  @RequirePermissions('quality.inspection.read')
  @ApiOperation({ summary: 'List batches pending passing quality inspection' })
  pending(@Query() query: PaginationQueryDto) {
    return this.service.pending(query);
  }

  @Post('inspections')
  @RequirePermissions('quality.inspection.create')
  @ApiOperation({ summary: 'Record quality inspection' })
  create(
    @Body() dto: CreateQualityInspectionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [QualityController],
  providers: [QualityService],
  exports: [QualityService],
})
export class QualityModule {}
