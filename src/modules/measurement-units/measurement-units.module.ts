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
import { UnitDimension } from '@prisma/client';
import { IsBoolean, IsEnum, IsNumberString, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { AppError } from '../../common/errors/app-error';
import {
  AuthenticatedUser,
  RequestWithContext,
} from '../../common/middleware/request-id.middleware';
import { isPositive, toPrismaDecimal } from '../../common/utils/decimal.util';
import { AuditService } from '../audit/audit.service';

export class CreateMeasurementUnitDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(24)
  code!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @ApiProperty({ enum: UnitDimension })
  @IsEnum(UnitDimension)
  dimension!: UnitDimension;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  conversionFactor?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isBaseUnit?: boolean;
}

export class UpdateMeasurementUnitDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumberString()
  conversionFactor?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

@Injectable()
export class MeasurementUnitsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  list() {
    return this.prisma.measurementUnit.findMany({ orderBy: { code: 'asc' } });
  }

  async create(dto: CreateMeasurementUnitDto, actorId: string, requestId?: string) {
    if (dto.conversionFactor !== undefined && !isPositive(dto.conversionFactor)) {
      throw new AppError('VALIDATION_ERROR', 'Conversion factor must be positive.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.measurementUnit.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          dimension: dto.dimension,
          conversionFactor:
            dto.conversionFactor !== undefined ? toPrismaDecimal(dto.conversionFactor) : null,
          isBaseUnit: dto.isBaseUnit ?? false,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'UNIT_CREATED',
          entityType: 'measurement_unit',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateMeasurementUnitDto, actorId: string, requestId?: string) {
    const existing = await this.prisma.measurementUnit.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Measurement unit not found.', HttpStatus.NOT_FOUND);
    if (dto.conversionFactor !== undefined && !isPositive(dto.conversionFactor)) {
      throw new AppError('VALIDATION_ERROR', 'Conversion factor must be positive.', HttpStatus.BAD_REQUEST);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.measurementUnit.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          conversionFactor:
            dto.conversionFactor !== undefined ? toPrismaDecimal(dto.conversionFactor) : undefined,
          active: dto.active,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'UNIT_UPDATED',
          entityType: 'measurement_unit',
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

@ApiTags('Master Data - Measurement Units')
@ApiBearerAuth()
@Controller('measurement-units')
export class MeasurementUnitsController {
  constructor(private readonly service: MeasurementUnitsService) {}

  @Get()
  @RequirePermissions('master.units.read')
  @ApiOperation({ summary: 'List measurement units' })
  list() {
    return this.service.list();
  }

  @Post()
  @RequirePermissions('master.units.manage')
  @ApiOperation({ summary: 'Create measurement unit' })
  create(
    @Body() dto: CreateMeasurementUnitDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.units.manage')
  @ApiOperation({ summary: 'Update measurement unit' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMeasurementUnitDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [MeasurementUnitsController],
  providers: [MeasurementUnitsService],
  exports: [MeasurementUnitsService],
})
export class MeasurementUnitsModule {}
