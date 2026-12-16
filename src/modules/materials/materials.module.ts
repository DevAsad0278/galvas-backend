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
import {
  IsBoolean,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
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
import { isNonNegative, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';

export class CreateMaterialDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  materialCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ApiProperty()
  @IsUUID('4')
  baseUnitId!: string;

  @ApiPropertyOptional({ default: '0' })
  @IsOptional()
  @IsNumberString()
  reorderLevel?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

export class UpdateMaterialDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  category?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  baseUnitId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  reorderLevel?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  version?: number;
}

@Injectable()
export class MaterialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.MaterialWhereInput = query.search
      ? {
          OR: [
            { materialCode: { contains: query.search, mode: 'insensitive' } },
            { name: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.material.findMany({
        where,
        include: { baseUnit: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.material.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const material = await this.prisma.material.findUnique({
      where: { id },
      include: { baseUnit: true },
    });
    if (!material) throw new AppError('NOT_FOUND', 'Material not found.', HttpStatus.NOT_FOUND);
    return material;
  }

  async create(dto: CreateMaterialDto, actorId: string, requestId?: string) {
    const unit = await this.prisma.measurementUnit.findUnique({ where: { id: dto.baseUnitId } });
    if (!unit) throw new AppError('INVALID_UNIT', 'Base measurement unit not found.', HttpStatus.BAD_REQUEST);
    const reorder = dto.reorderLevel ?? '0';
    if (!isNonNegative(reorder)) {
      throw new AppError('VALIDATION_ERROR', 'Reorder level must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.material.create({
        data: {
          materialCode: dto.materialCode.trim().toUpperCase(),
          name: dto.name.trim(),
          category: dto.category?.trim() ?? null,
          baseUnitId: dto.baseUnitId,
          reorderLevel: toPrismaDecimal(reorder),
          active: dto.active ?? true,
        },
        include: { baseUnit: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MATERIAL_CREATED',
          entityType: 'material',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateMaterialDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Material was modified by another user.', HttpStatus.CONFLICT);
    }
    if (dto.reorderLevel !== undefined && !isNonNegative(dto.reorderLevel)) {
      throw new AppError('VALIDATION_ERROR', 'Reorder level must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.material.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          category: dto.category !== undefined ? dto.category.trim() : undefined,
          baseUnitId: dto.baseUnitId,
          reorderLevel: dto.reorderLevel !== undefined ? toPrismaDecimal(dto.reorderLevel) : undefined,
          active: dto.active,
          version: { increment: 1 },
        },
        include: { baseUnit: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MATERIAL_UPDATED',
          entityType: 'material',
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

@ApiTags('Master Data - Materials')
@ApiBearerAuth()
@Controller('materials')
export class MaterialsController {
  constructor(private readonly service: MaterialsService) {}

  @Get()
  @RequirePermissions('master.materials.read')
  @ApiOperation({ summary: 'List raw materials' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.materials.read')
  @ApiOperation({ summary: 'Get raw material by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('master.materials.manage')
  @ApiOperation({ summary: 'Create raw material' })
  create(
    @Body() dto: CreateMaterialDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.materials.manage')
  @ApiOperation({ summary: 'Update raw material' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaterialDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [MaterialsController],
  providers: [MaterialsService],
  exports: [MaterialsService],
})
export class MaterialsModule {}
