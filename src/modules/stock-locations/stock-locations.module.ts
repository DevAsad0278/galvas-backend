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
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { StockLocationType } from '@prisma/client';
import { IsBoolean, IsEnum, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import {
  AuthenticatedUser,
  RequestWithContext,
} from '../../common/middleware/request-id.middleware';
import { AuditService } from '../audit/audit.service';

export class CreateStockLocationDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  code!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: StockLocationType })
  @IsEnum(StockLocationType)
  locationType!: StockLocationType;
}

export class UpdateStockLocationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

@Injectable()
export class StockLocationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  list() {
    return this.prisma.stockLocation.findMany({ orderBy: { code: 'asc' } });
  }

  async create(dto: CreateStockLocationDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.stockLocation.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          locationType: dto.locationType,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'STOCK_LOCATION_CREATED',
          entityType: 'stock_location',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateStockLocationDto, actorId: string, requestId?: string) {
    const existing = await this.prisma.stockLocation.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Stock location not found.', HttpStatus.NOT_FOUND);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.stockLocation.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          active: dto.active,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'STOCK_LOCATION_UPDATED',
          entityType: 'stock_location',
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

@ApiTags('Master Data - Stock Locations')
@ApiBearerAuth()
@Controller('stock-locations')
export class StockLocationsController {
  constructor(private readonly service: StockLocationsService) {}

  @Get()
  @RequirePermissions('master.units.read')
  @ApiOperation({ summary: 'List stock locations' })
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions('master.units.manage')
  @ApiOperation({ summary: 'Create stock location' })
  create(
    @Body() dto: CreateStockLocationDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.units.manage')
  @ApiOperation({ summary: 'Update stock location' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateStockLocationDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [StockLocationsController],
  providers: [StockLocationsService],
  exports: [StockLocationsService],
})
export class StockLocationsModule {}
