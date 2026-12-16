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
import { MachineStatus, Prisma } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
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

export class CreateMachineDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  machineCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @ApiProperty()
  @IsUUID('4')
  departmentId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  machineType?: string;

  @ApiPropertyOptional({ enum: MachineStatus, default: MachineStatus.ACTIVE })
  @IsOptional()
  @IsEnum(MachineStatus)
  status?: MachineStatus;
}

export class UpdateMachineDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  departmentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  machineType?: string;

  @ApiPropertyOptional({ enum: MachineStatus })
  @IsOptional()
  @IsEnum(MachineStatus)
  status?: MachineStatus;
}

@Injectable()
export class MachinesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(query: PaginationQueryDto) {
    const where: Prisma.MachineWhereInput = query.search
      ? {
          OR: [
            { machineCode: { contains: query.search, mode: 'insensitive' } },
            { name: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.machine.findMany({
        where,
        include: { department: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.machine.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getById(id: string) {
    const machine = await this.prisma.machine.findUnique({
      where: { id },
      include: { department: true },
    });
    if (!machine) throw new AppError('NOT_FOUND', 'Machine not found.', HttpStatus.NOT_FOUND);
    return machine;
  }

  async create(dto: CreateMachineDto, actorId: string, requestId?: string) {
    const dept = await this.prisma.department.findUnique({ where: { id: dto.departmentId } });
    if (!dept) throw new AppError('INVALID_DEPARTMENT', 'Department not found.', HttpStatus.BAD_REQUEST);
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.machine.create({
        data: {
          machineCode: dto.machineCode.trim().toUpperCase(),
          name: dto.name.trim(),
          departmentId: dto.departmentId,
          machineType: dto.machineType?.trim() ?? null,
          status: dto.status ?? MachineStatus.ACTIVE,
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MACHINE_CREATED',
          entityType: 'machine',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async update(id: string, dto: UpdateMachineDto, actorId: string, requestId?: string) {
    const existing = await this.getById(id);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.machine.update({
        where: { id },
        data: {
          name: dto.name !== undefined ? dto.name.trim() : undefined,
          departmentId: dto.departmentId,
          machineType: dto.machineType !== undefined ? dto.machineType.trim() : undefined,
          status: dto.status,
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'MACHINE_UPDATED',
          entityType: 'machine',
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

@ApiTags('Master Data - Machines')
@ApiBearerAuth()
@Controller('machines')
export class MachinesController {
  constructor(private readonly service: MachinesService) {}

  @Get()
  @RequirePermissions('master.machines.read')
  @ApiOperation({ summary: 'List machines' })
  list(@Query() query: PaginationQueryDto) {
    return this.service.list(query);
  }

  @Get(':id')
  @RequirePermissions('master.machines.read')
  @ApiOperation({ summary: 'Get machine by ID' })
  getById(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getById(id);
  }

  @Post()
  @RequirePermissions('master.machines.manage')
  @ApiOperation({ summary: 'Create machine' })
  create(
    @Body() dto: CreateMachineDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.create(dto, actor.id, req.requestId);
  }

  @Patch(':id')
  @RequirePermissions('master.machines.manage')
  @ApiOperation({ summary: 'Update machine' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMachineDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.update(id, dto, actor.id, req.requestId);
  }
}

@Module({
  controllers: [MachinesController],
  providers: [MachinesService],
  exports: [MachinesService],
})
export class MachinesModule {}
