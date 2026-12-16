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

export class CreateCustomerDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  customerCode!: string;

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

export class UpdateCustomerDto {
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
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.CustomerWhereInput = query.search
      ? {
          OR: [
            { customerCode: { contains: query.search, mode: 'insensitive' } },
            { legalName: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.customer.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take }),
      this.prisma.customer.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const record = await this.prisma.customer.findUnique({ where: { id } });
    if (!record) throw new AppError('NOT_FOUND', 'Customer not found.', HttpStatus.NOT_FOUND);
    return record;
  }

  async create(dto: CreateCustomerDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.customer.create({
        data: {
          customerCode: dto.customerCode.trim().toUpperCase(),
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
          action: 'CUSTOMER_CREATED',
          entityType: 'customer',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateCustomerDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Customer record was modified by another user.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.customer.update({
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
          action: 'CUSTOMER_UPDATED',
          entityType: 'customer',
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

@ApiTags('Master Data - Customers')
@ApiBearerAuth()
@Controller('customers')
export class CustomersController {
  constructor(private readonly service: CustomersService) {}

  @Get()
  @RequirePermissions('master.customers.read')
  @ApiOperation({ summary: 'List customers' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.customers.read')
  @ApiOperation({ summary: 'Get customer by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('master.customers.manage')
  @ApiOperation({ summary: 'Create customer' })
  create(
    @Body() dto: CreateCustomerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.customers.manage')
  @ApiOperation({ summary: 'Update customer' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [CustomersController],
  providers: [CustomersService],
  exports: [CustomersService],
})
export class CustomersModule {}
