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
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Prisma, ProductionBatchStatus, SalesOrderStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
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
import { isNonNegative, isPositive, toDecimal, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';

export class CreateOrderLineDto {
  @ApiProperty()
  @IsUUID('4')
  productId!: string;

  @ApiProperty()
  @IsNumberString()
  orderedQuantity!: string;

  @ApiProperty()
  @IsUUID('4')
  unitId!: string;

  @ApiProperty()
  @IsNumberString()
  unitPrice!: string;
}

export class CreateOrderDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  orderNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  customerId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  orderDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @ApiProperty({ type: [CreateOrderLineDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => CreateOrderLineDto)
  lines!: CreateOrderLineDto[];
}

export class UpdateOrderDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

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

export class OrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: SalesOrderStatus })
  @IsOptional()
  @IsEnum(SalesOrderStatus)
  status?: SalesOrderStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  customerId?: string;
}

export class CreateBatchFromOrderDto {
  @ApiProperty()
  @IsUUID('4')
  orderLineId!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  batchNumber!: string;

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

@Injectable()
export class OrdersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: OrdersQueryDto) {
    const where: Prisma.SalesOrderWhereInput = {};
    if (query.status) where.status = query.status;
    if (query.customerId) where.customerId = query.customerId;
    if (query.search) {
      where.OR = [
        { orderNumber: { contains: query.search, mode: 'insensitive' } },
        { customer: { legalName: { contains: query.search, mode: 'insensitive' } } },
      ];
    }
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.salesOrder.findMany({
        where,
        include: {
          customer: { select: { id: true, customerCode: true, legalName: true } },
          lines: { include: { product: true, unit: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.salesOrder.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const order = await this.prisma.salesOrder.findUnique({
      where: { id },
      include: {
        customer: true,
        lines: {
          include: {
            product: true,
            unit: true,
            productionBatches: true,
          },
        },
      },
    });
    if (!order) throw new AppError('NOT_FOUND', 'Sales order not found.', HttpStatus.NOT_FOUND);
    return order;
  }

  async create(dto: CreateOrderDto, actorId: string, requestId?: string) {
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new AppError('INVALID_CUSTOMER', 'Customer not found.', HttpStatus.BAD_REQUEST);

    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

    for (const line of dto.lines) {
      if (!isPositive(line.orderedQuantity)) {
        throw new AppError('VALIDATION_ERROR', 'Ordered quantity must be positive.', HttpStatus.BAD_REQUEST);
      }
      if (!isNonNegative(line.unitPrice)) {
        throw new AppError('VALIDATION_ERROR', 'Unit price must be non-negative.', HttpStatus.BAD_REQUEST);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const lineCreates: Prisma.SalesOrderLineCreateWithoutOrderInput[] = [];
      for (const line of dto.lines) {
        const product = await tx.product.findUnique({
          where: { id: line.productId },
          include: { specifications: true },
        });
        if (!product) {
          throw new AppError('INVALID_PRODUCT', `Product ${line.productId} not found.`, HttpStatus.BAD_REQUEST);
        }
        const unit = await tx.measurementUnit.findUnique({ where: { id: line.unitId } });
        if (!unit) {
          throw new AppError('INVALID_UNIT', `Unit ${line.unitId} not found.`, HttpStatus.BAD_REQUEST);
        }

        const now = new Date();
        const activeSpecs = product.specifications
          .filter((s) => s.effectiveFrom <= now && (!s.effectiveTo || s.effectiveTo >= now))
          .map((s) => ({
            specificationName: s.specificationName,
            specificationValue: s.specificationValue,
            valueUnit: s.valueUnit,
            weightBasis: s.weightBasis,
          }));

        const qty = toDecimal(line.orderedQuantity);
        const price = toDecimal(line.unitPrice);
        const lineTotal = qty.mul(price).toFixed(4);

        lineCreates.push({
          product: { connect: { id: product.id } },
          unit: { connect: { id: unit.id } },
          specificationSnapshot: activeSpecs as unknown as Prisma.InputJsonValue,
          orderedQuantity: toPrismaDecimal(qty),
          unitPrice: toPrismaDecimal(price),
          lineTotal: toPrismaDecimal(lineTotal),
        });
      }

      const created = await tx.salesOrder.create({
        data: {
          orderNumber: dto.orderNumber.trim().toUpperCase(),
          customerId: dto.customerId,
          orderDate: dto.orderDate ? new Date(dto.orderDate) : new Date(),
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          status: SalesOrderStatus.DRAFT,
          currency,
          notes: dto.notes?.trim() ?? null,
          createdById: actorId,
          lines: { create: lineCreates },
        },
        include: {
          customer: true,
          lines: { include: { product: true, unit: true } },
        },
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ORDER_CREATED',
          entityType: 'sales_order',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );

      return created;
    });
  }

  async update(id: string, dto: UpdateOrderDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (existing.status !== SalesOrderStatus.DRAFT) {
      throw new AppError(
        'INVALID_ORDER_STATE',
        'Only DRAFT sales orders can be edited.',
        HttpStatus.CONFLICT,
      );
    }
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Order was modified by another user.', HttpStatus.CONFLICT);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.salesOrder.update({
        where: { id },
        data: {
          dueDate: dto.dueDate ? new Date(dto.dueDate) : undefined,
          notes: dto.notes !== undefined ? dto.notes.trim() : undefined,
          version: { increment: 1 },
        },
        include: { customer: true, lines: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ORDER_UPDATED',
          entityType: 'sales_order',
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

  async confirm(id: string, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (existing.status !== SalesOrderStatus.DRAFT) {
      throw new AppError(
        'INVALID_ORDER_STATE',
        `Cannot confirm order in status ${existing.status}.`,
        HttpStatus.CONFLICT,
      );
    }
    if (existing.lines.length === 0) {
      throw new AppError('EMPTY_ORDER', 'Order must contain at least one line.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.salesOrder.update({
        where: { id },
        data: { status: SalesOrderStatus.CONFIRMED, version: { increment: 1 } },
        include: { customer: true, lines: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ORDER_CONFIRMED',
          entityType: 'sales_order',
          entityId: id,
          beforeData: { status: existing.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async cancel(id: string, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (existing.status === SalesOrderStatus.COMPLETED || existing.status === SalesOrderStatus.CANCELLED) {
      throw new AppError(
        'INVALID_ORDER_STATE',
        `Cannot cancel order in status ${existing.status}.`,
        HttpStatus.CONFLICT,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.salesOrder.update({
        where: { id },
        data: { status: SalesOrderStatus.CANCELLED, version: { increment: 1 } },
        include: { customer: true, lines: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ORDER_CANCELLED',
          entityType: 'sales_order',
          entityId: id,
          beforeData: { status: existing.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async createProductionBatch(
    orderId: string,
    dto: CreateBatchFromOrderDto,
    actorId: string,
    requestId?: string,
  ) {
    const order = await this.getById(orderId);
    if (
      order.status !== SalesOrderStatus.CONFIRMED &&
      order.status !== SalesOrderStatus.IN_PRODUCTION
    ) {
      throw new AppError(
        'INVALID_ORDER_STATE',
        'Production batches can only be created from CONFIRMED or IN_PRODUCTION orders.',
        HttpStatus.CONFLICT,
      );
    }
    const orderLine = order.lines.find((l) => l.id === dto.orderLineId);
    if (!orderLine) {
      throw new AppError('INVALID_ORDER_LINE', 'Order line does not belong to this order.', HttpStatus.BAD_REQUEST);
    }
    if (!isPositive(dto.plannedQuantity)) {
      throw new AppError('VALIDATION_ERROR', 'Planned quantity must be positive.', HttpStatus.BAD_REQUEST);
    }
    const unit = await this.prisma.measurementUnit.findUnique({ where: { id: dto.unitId } });
    if (!unit) {
      throw new AppError('INVALID_UNIT', 'Measurement unit not found.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      const batch = await tx.productionBatch.create({
        data: {
          batchNumber: dto.batchNumber.trim().toUpperCase(),
          orderLineId: orderLine.id,
          plannedQuantity: toPrismaDecimal(dto.plannedQuantity),
          unitId: dto.unitId,
          status: ProductionBatchStatus.DRAFT,
          notes: dto.notes?.trim() ?? null,
          createdById: actorId,
        },
        include: { unit: true, orderLine: { include: { product: true, order: true } } },
      });

      if (order.status === SalesOrderStatus.CONFIRMED) {
        await tx.salesOrder.update({
          where: { id: order.id },
          data: { status: SalesOrderStatus.IN_PRODUCTION, version: { increment: 1 } },
        });
      }

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCTION_BATCH_CREATED',
          entityType: 'production_batch',
          entityId: batch.id,
          afterData: batch,
          requestId,
        },
        tx,
      );

      return batch;
    });
  }
}

@ApiTags('Orders')
@ApiBearerAuth()
@Controller('orders')
export class OrdersController {
  constructor(private readonly service: OrdersService) {}

  @Get()
  @RequirePermissions('orders.read')
  @ApiOperation({ summary: 'List sales orders' })
  list(@Query() query: OrdersQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('orders.read')
  @ApiOperation({ summary: 'Get sales order by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('orders.create')
  @ApiOperation({ summary: 'Create sales order with specification snapshots' })
  create(
    @Body() dto: CreateOrderDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('orders.update')
  @ApiOperation({ summary: 'Update draft sales order' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOrderDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }

  @Post(':id/confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('orders.confirm')
  @ApiOperation({ summary: 'Confirm a draft sales order' })
  confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.confirm(id, actor.id, req.requestId);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('orders.cancel')
  @ApiOperation({ summary: 'Cancel a sales order' })
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.cancel(id, actor.id, req.requestId);
  }

  @Post(':id/production-batches')
  @RequirePermissions('production.batch.create')
  @ApiOperation({ summary: 'Create production batch for an order line' })
  createProductionBatch(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateBatchFromOrderDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createProductionBatch(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [OrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
