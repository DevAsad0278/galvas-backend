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
import { PartyStatus, Prisma } from '@prisma/client';
import { IsEmail, IsEnum, IsInt, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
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

export class CreateSupplierDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  supplierCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  legalName!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  contactName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  addressLine1?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxNumber?: string;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  legalName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  contactName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  addressLine1?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxNumber?: string;

  @ApiPropertyOptional({ enum: PartyStatus })
  @IsOptional()
  @IsEnum(PartyStatus)
  status?: PartyStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  version?: number;
}

@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.SupplierWhereInput = query.search
      ? {
          OR: [
            { supplierCode: { contains: query.search, mode: 'insensitive' } },
            { legalName: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.supplier.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      this.prisma.supplier.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const record = await this.prisma.supplier.findUnique({ where: { id } });
    if (!record) throw new AppError('NOT_FOUND', 'Supplier not found.', HttpStatus.NOT_FOUND);
    return record;
  }

  async create(dto: CreateSupplierDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.supplier.create({
        data: {
          supplierCode: dto.supplierCode.trim().toUpperCase(),
          legalName: dto.legalName.trim(),
          contactName: dto.contactName?.trim() ?? null,
          email: dto.email?.trim().toLowerCase() ?? null,
          phone: dto.phone?.trim() ?? null,
          addressLine1: dto.addressLine1?.trim() ?? null,
          city: dto.city?.trim() ?? null,
          country: dto.country?.trim() ?? null,
          taxNumber: dto.taxNumber?.trim() ?? null,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'SUPPLIER_CREATED',
          entityType: 'supplier',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateSupplierDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Supplier record was modified by another user.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.supplier.update({
        where: { id },
        data: {
          legalName: dto.legalName !== undefined ? dto.legalName.trim() : undefined,
          contactName: dto.contactName !== undefined ? dto.contactName.trim() : undefined,
          email: dto.email !== undefined ? dto.email.trim().toLowerCase() : undefined,
          phone: dto.phone !== undefined ? dto.phone.trim() : undefined,
          addressLine1: dto.addressLine1 !== undefined ? dto.addressLine1.trim() : undefined,
          city: dto.city !== undefined ? dto.city.trim() : undefined,
          country: dto.country !== undefined ? dto.country.trim() : undefined,
          taxNumber: dto.taxNumber !== undefined ? dto.taxNumber.trim() : undefined,
          status: dto.status,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'SUPPLIER_UPDATED',
          entityType: 'supplier',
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

@ApiTags('Master Data - Suppliers')
@ApiBearerAuth()
@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly service: SuppliersService) {}

  @Get()
  @RequirePermissions('master.suppliers.read')
  @ApiOperation({ summary: 'List suppliers' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.suppliers.read')
  @ApiOperation({ summary: 'Get supplier by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('master.suppliers.manage')
  @ApiOperation({ summary: 'Create supplier' })
  create(
    @Body() dto: CreateSupplierDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.suppliers.manage')
  @ApiOperation({ summary: 'Update supplier' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSupplierDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [SuppliersController],
  providers: [SuppliersService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
