import {
  Body,
  Controller,
  Get,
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
import { Prisma } from '@prisma/client';
import { IsBoolean, IsDateString, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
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
import { AuditService } from '../audit/audit.service';

export class CreateProductDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  sku!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name!: string;

  @ApiPropertyOptional({ example: 'WINTER' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  season?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateProductDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  season?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  version?: number;
}

export class CreateProductSpecificationDto {
  @ApiProperty({ example: 'Weight' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  specificationName!: string;

  @ApiProperty({ example: '430' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  specificationValue!: string;

  @ApiPropertyOptional({ example: 'GRAM' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  valueUnit?: string;

  @ApiPropertyOptional({ example: 'PER_DOZEN' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  weightBasis?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveTo?: string;
}

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.ProductWhereInput = query.search
      ? {
          OR: [
            { sku: { contains: query.search, mode: 'insensitive' } },
            { name: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: { specifications: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.product.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: { specifications: { orderBy: { effectiveFrom: 'desc' } } },
    });
    if (!product) throw new AppError('NOT_FOUND', 'Product not found.', HttpStatus.NOT_FOUND);
    return product;
  }

  async create(dto: CreateProductDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          sku: dto.sku.trim().toUpperCase(),
          name: dto.name.trim(),
          season: dto.season?.trim() ?? null,
          category: dto.category?.trim() ?? null,
          active: dto.active ?? true,
        },
        include: { specifications: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCT_CREATED',
          entityType: 'product',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateProductDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Product was modified by another user.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          season: dto.season !== undefined ? dto.season.trim() : undefined,
          category: dto.category !== undefined ? dto.category.trim() : undefined,
          active: dto.active,
          version: { increment: 1 },
        },
        include: { specifications: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCT_UPDATED',
          entityType: 'product',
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

  async listSpecifications(productId: string) {
    await this.getById(productId);
    return this.prisma.productSpecification.findMany({
      where: { productId },
      orderBy: { effectiveFrom: 'desc' },
    });
  }

  async addSpecification(
    productId: string,
    dto: CreateProductSpecificationDto,
    actorId: string,
    requestId?: string,
  ) {
    await this.getById(productId);
    return this.prisma.$transaction(async (tx) => {
      const spec = await tx.productSpecification.create({
        data: {
          productId,
          specificationName: dto.specificationName.trim(),
          specificationValue: dto.specificationValue.trim(),
          valueUnit: dto.valueUnit?.trim() ?? null,
          weightBasis: dto.weightBasis?.trim() ?? null,
          effectiveFrom: dto.effectiveFrom ? new Date(dto.effectiveFrom) : new Date(),
          effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PRODUCT_SPECIFICATION_ADDED',
          entityType: 'product_specification',
          entityId: spec.id,
          afterData: spec,
          requestId,
        },
        tx,
      );
      return spec;
    });
  }
}

@ApiTags('Master Data - Products')
@ApiBearerAuth()
@Controller('products')
export class ProductsController {
  constructor(private readonly service: ProductsService) {}

  @Get()
  @RequirePermissions('master.products.read')
  @ApiOperation({ summary: 'List products' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.products.read')
  @ApiOperation({ summary: 'Get product by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('master.products.manage')
  @ApiOperation({ summary: 'Create product' })
  create(
    @Body() dto: CreateProductDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.products.manage')
  @ApiOperation({ summary: 'Update product' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }

  @Get(':id/specifications')
  @RequirePermissions('master.products.read')
  @ApiOperation({ summary: 'List specifications for a product' })
  listSpecifications(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.listSpecifications(id);
  }

  @Post(':id/specifications')
  @RequirePermissions('master.products.manage')
  @ApiOperation({ summary: 'Add product specification' })
  addSpecification(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateProductSpecificationDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.addSpecification(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [ProductsController],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
