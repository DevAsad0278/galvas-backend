import {
  Body,
  Controller,
  Get,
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
import { DispatchStatus, QualityStatus, StockTransactionType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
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

export class DispatchLineDto {
  @ApiProperty()
  @IsUUID('4')
  lotId!: string;

  @ApiProperty()
  @IsNumberString()
  quantity!: string;
}

export class CreateDispatchDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  dispatchNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  customerId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dispatchDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  vehicleNumber?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiProperty({ type: [DispatchLineDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => DispatchLineDto)
  lines!: DispatchLineDto[];
}

@Injectable()
export class DispatchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.dispatch.findMany({
        include: {
          customer: { select: { id: true, customerCode: true, legalName: true } },
          lines: { include: { lot: { include: { product: true, unit: true } } } },
        },
        orderBy: { dispatchDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.dispatch.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const record = await this.prisma.dispatch.findUnique({
      where: { id },
      include: {
        customer: true,
        lines: { include: { lot: { include: { product: true, unit: true, location: true } } } },
      },
    });
    if (!record) throw new AppError('NOT_FOUND', 'Dispatch record not found.', HttpStatus.NOT_FOUND);
    return record;
  }

  async create(dto: CreateDispatchDto, actorId: string, requestId?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new AppError('INVALID_CUSTOMER', 'Customer not found.', HttpStatus.BAD_REQUEST);

    for (const line of dto.lines) {
      if (!isPositive(line.quantity)) {
        throw new AppError('VALIDATION_ERROR', 'Dispatch line quantity must be positive.', HttpStatus.BAD_REQUEST);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const lineCreates: Array<{ lotId: string; quantity: ReturnType<typeof toPrismaDecimal> }> = [];

      for (const line of dto.lines) {
        const lot = await tx.finishedGoodsLot.findUnique({ where: { id: line.lotId } });
        if (!lot) throw new AppError('INVALID_LOT', `Finished goods lot ${line.lotId} not found.`, HttpStatus.BAD_REQUEST);
        if (lot.qualityStatus === QualityStatus.QUARANTINED) {
          throw new AppError('LOT_QUARANTINED', `Lot ${lot.lotNumber} is quarantined and cannot be dispatched.`, HttpStatus.CONFLICT);
        }

        const avail = new Decimal(lot.quantity.toString());
        const reqQty = toDecimal(line.quantity);
        if (reqQty.gt(avail)) {
          throw new AppError(
            'INSUFFICIENT_LOT_QUANTITY',
            `Lot ${lot.lotNumber} has ${avail.toFixed(6)} available; requested ${reqQty.toFixed(6)}.`,
            HttpStatus.CONFLICT,
          );
        }

        const remaining = avail.sub(reqQty);
        await tx.finishedGoodsLot.update({
          where: { id: lot.id },
          data: {
            quantity: toPrismaDecimal(remaining),
            qualityStatus: remaining.eq(0) ? QualityStatus.DISPATCHED : lot.qualityStatus,
            version: { increment: 1 },
          },
        });

        await tx.stockTransaction.create({
          data: {
            productId: lot.productId,
            batchId: lot.batchId,
            locationId: lot.locationId,
            transactionType: StockTransactionType.DISPATCH,
            quantity: toPrismaDecimal(reqQty.neg()),
            unitId: lot.unitId,
            referenceType: 'DISPATCH',
            referenceId: dto.dispatchNumber.trim().toUpperCase(),
            createdById: actorId,
          },
        });

        lineCreates.push({ lotId: lot.id, quantity: toPrismaDecimal(reqQty) });
      }

      const dispatch = await tx.dispatch.create({
        data: {
          dispatchNumber: dto.dispatchNumber.trim().toUpperCase(),
          customerId: dto.customerId,
          dispatchDate: dto.dispatchDate ? new Date(dto.dispatchDate) : new Date(),
          vehicleNumber: dto.vehicleNumber?.trim() ?? null,
          reference: dto.reference?.trim() ?? null,
          notes: dto.notes?.trim() ?? null,
          status: DispatchStatus.DISPATCHED,
          createdById: actorId,
          lines: { create: lineCreates },
        },
        include: {
          customer: true,
          lines: { include: { lot: true } },
        },
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'DISPATCH_CREATED',
          entityType: 'dispatch',
          entityId: dispatch.id,
          afterData: dispatch,
          requestId,
        },
        tx,
      );

      return dispatch;
    });
  }
}

@ApiTags('Dispatch')
@ApiBearerAuth()
@Controller('dispatches')
export class DispatchController {
  constructor(private readonly service: DispatchService) {}

  @Get()
  @RequirePermissions('dispatch.read')
  @ApiOperation({ summary: 'List dispatches' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('dispatch.read')
  @ApiOperation({ summary: 'Get dispatch by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('dispatch.create')
  @ApiOperation({ summary: 'Create dispatch from available finished goods lots' })
  create(
    @Body() dto: CreateDispatchDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [DispatchController],
  providers: [DispatchService],
  exports: [DispatchService],
})
export class DispatchModule {}
