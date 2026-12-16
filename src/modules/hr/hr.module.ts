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
import {
  AttendanceStatus,
  EmploymentStatus,
  EmploymentType,
  PayType,
  PayrollRunStatus,
  Prisma,
} from '@prisma/client';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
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
import { CompanySettingsService } from '../company-settings/company-settings.service';
import { calculateEmployeePayrollLine } from './payroll.policy';

export class CreateEmployeeDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  employeeNumber!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nationalId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  address?: string;

  @ApiProperty()
  @IsUUID('4')
  departmentId!: string;

  @ApiProperty({ enum: EmploymentType })
  @IsEnum(EmploymentType)
  employmentType!: EmploymentType;

  @ApiProperty()
  @IsDateString()
  joiningDate!: string;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  fullName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  departmentId?: string;

  @ApiPropertyOptional({ enum: EmploymentType })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional({ enum: EmploymentStatus })
  @IsOptional()
  @IsEnum(EmploymentStatus)
  employmentStatus?: EmploymentStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  version?: number;
}

export class RecordAttendanceDto {
  @ApiProperty()
  @IsUUID('4')
  employeeId!: string;

  @ApiProperty({ example: '2026-12-14' })
  @IsDateString()
  workDate!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  shiftCode?: string;

  @ApiProperty({ enum: AttendanceStatus })
  @IsEnum(AttendanceStatus)
  attendanceStatus!: AttendanceStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  checkIn?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  checkOut?: string;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  overtimeMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  correctionReason?: string;
}

export class CreateSalaryStructureDto {
  @ApiProperty()
  @IsUUID('4')
  employeeId!: string;

  @ApiProperty({ enum: PayType })
  @IsEnum(PayType)
  payType!: PayType;

  @ApiProperty()
  @IsNumberString()
  baseAmount!: string;

  @ApiPropertyOptional({ default: '0' })
  @IsOptional()
  @IsNumberString()
  overtimeRate?: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiProperty()
  @IsDateString()
  effectiveFrom!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  effectiveTo?: string;
}

export class CreatePayrollRunDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  runNumber!: string;

  @ApiProperty({ example: '2026-12-01' })
  @IsDateString()
  periodStart!: string;

  @ApiProperty({ example: '2026-12-31' })
  @IsDateString()
  periodEnd!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

@Injectable()
export class HrService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly settingsService: CompanySettingsService,
  ) {}

  async listEmployees(query: PaginationQueryDto) {
    const where: Prisma.EmployeeWhereInput = query.search
      ? {
          OR: [
            { employeeNumber: { contains: query.search, mode: 'insensitive' } },
            { fullName: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {};
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.employee.findMany({
        where,
        include: { department: true },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.employee.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getEmployee(id: string) {
    const emp = await this.prisma.employee.findUnique({
      where: { id },
      include: {
        department: true,
        salaryStructures: { orderBy: { effectiveFrom: 'desc' } },
      },
    });
    if (!emp) throw new AppError('NOT_FOUND', 'Employee not found.', HttpStatus.NOT_FOUND);
    return emp;
  }

  async createEmployee(dto: CreateEmployeeDto, actorId: string, requestId?: string) {
    const dept = await this.prisma.department.findUnique({ where: { id: dto.departmentId } });
    if (!dept) throw new AppError('INVALID_DEPARTMENT', 'Department not found.', HttpStatus.BAD_REQUEST);

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.employee.create({
        data: {
          employeeNumber: dto.employeeNumber.trim().toUpperCase(),
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() ?? null,
          email: dto.email?.trim().toLowerCase() ?? null,
          nationalId: dto.nationalId?.trim() ?? null,
          address: dto.address?.trim() ?? null,
          departmentId: dto.departmentId,
          employmentType: dto.employmentType,
          joiningDate: new Date(dto.joiningDate),
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'EMPLOYEE_CREATED',
          entityType: 'employee',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async updateEmployee(id: string, dto: UpdateEmployeeDto, actorId: string, requestId?: string) {
    const existing = await this.getEmployee(id);
    if (dto.version !== undefined && dto.version !== existing.version) {
      throw new AppError('CONCURRENCY_CONFLICT', 'Employee record was modified by another user.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.employee.update({
        where: { id },
        data: {
          fullName: dto.fullName !== undefined ? dto.fullName.trim() : undefined,
          phone: dto.phone !== undefined ? dto.phone.trim() : undefined,
          email: dto.email !== undefined ? dto.email.trim().toLowerCase() : undefined,
          departmentId: dto.departmentId,
          employmentType: dto.employmentType,
          employmentStatus: dto.employmentStatus,
          version: { increment: 1 },
        },
        include: { department: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'EMPLOYEE_UPDATED',
          entityType: 'employee',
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

  async listAttendance(query: PaginationQueryDto & { employeeId?: string }) {
    const where: Prisma.AttendanceRecordWhereInput = {};
    if (query.employeeId) where.employeeId = query.employeeId;
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.attendanceRecord.findMany({
        where,
        include: { employee: true },
        orderBy: { workDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.attendanceRecord.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async recordAttendance(dto: RecordAttendanceDto, actorId: string, requestId?: string) {
    const emp = await this.prisma.employee.findUnique({ where: { id: dto.employeeId } });
    if (!emp) throw new AppError('INVALID_EMPLOYEE', 'Employee not found.', HttpStatus.BAD_REQUEST);

    return this.prisma.$transaction(async (tx) => {
      const workDate = new Date(dto.workDate);
      const existing = await tx.attendanceRecord.findUnique({
        where: { employeeId_workDate: { employeeId: dto.employeeId, workDate } },
      });

      if (existing && existing.approvedById && !dto.correctionReason) {
        throw new AppError(
          'CORRECTION_REASON_REQUIRED',
          'Editing an approved attendance record requires a correctionReason.',
          HttpStatus.BAD_REQUEST,
        );
      }

      const record = await tx.attendanceRecord.upsert({
        where: { employeeId_workDate: { employeeId: dto.employeeId, workDate } },
        update: {
          shiftCode: dto.shiftCode?.trim() ?? null,
          attendanceStatus: dto.attendanceStatus,
          checkIn: dto.checkIn ? new Date(dto.checkIn) : null,
          checkOut: dto.checkOut ? new Date(dto.checkOut) : null,
          overtimeMinutes: dto.overtimeMinutes ?? 0,
          correctionReason: dto.correctionReason?.trim() ?? null,
          approvedById: null,
          approvedAt: null,
        },
        create: {
          employeeId: dto.employeeId,
          workDate,
          shiftCode: dto.shiftCode?.trim() ?? null,
          attendanceStatus: dto.attendanceStatus,
          checkIn: dto.checkIn ? new Date(dto.checkIn) : null,
          checkOut: dto.checkOut ? new Date(dto.checkOut) : null,
          overtimeMinutes: dto.overtimeMinutes ?? 0,
          correctionReason: dto.correctionReason?.trim() ?? null,
        },
        include: { employee: true },
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: existing ? 'ATTENDANCE_UPDATED' : 'ATTENDANCE_RECORDED',
          entityType: 'attendance_record',
          entityId: record.id,
          beforeData: existing,
          afterData: record,
          requestId,
        },
        tx,
      );
      return record;
    });
  }

  async approveAttendance(id: string, actorId: string, requestId?: string) {
    const existing = await this.prisma.attendanceRecord.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Attendance record not found.', HttpStatus.NOT_FOUND);
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.attendanceRecord.update({
        where: { id },
        data: { approvedById: actorId, approvedAt: new Date() },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ATTENDANCE_APPROVED',
          entityType: 'attendance_record',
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

  async listSalaryStructures(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.salaryStructure.findMany({
        include: { employee: true },
        orderBy: { effectiveFrom: 'desc' },
        skip,
        take,
      }),
      this.prisma.salaryStructure.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createSalaryStructure(dto: CreateSalaryStructureDto, actorId: string, requestId?: string) {
    if (!isNonNegative(dto.baseAmount) || !isNonNegative(dto.overtimeRate ?? '0')) {
      throw new AppError('VALIDATION_ERROR', 'Salary amounts must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    const emp = await this.prisma.employee.findUnique({ where: { id: dto.employeeId } });
    if (!emp) throw new AppError('INVALID_EMPLOYEE', 'Employee not found.', HttpStatus.BAD_REQUEST);
    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.salaryStructure.create({
        data: {
          employeeId: dto.employeeId,
          payType: dto.payType,
          baseAmount: toPrismaDecimal(dto.baseAmount),
          overtimeRate: toPrismaDecimal(dto.overtimeRate ?? '0'),
          currency,
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
        },
        include: { employee: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'SALARY_STRUCTURE_CREATED',
          entityType: 'salary_structure',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async listPayrollRuns(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.payrollRun.findMany({
        orderBy: { periodEnd: 'desc' },
        skip,
        take,
      }),
      this.prisma.payrollRun.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getPayrollRun(id: string) {
    const run = await this.prisma.payrollRun.findUnique({
      where: { id },
      include: {
        lines: { include: { employee: true } },
      },
    });
    if (!run) throw new AppError('NOT_FOUND', 'Payroll run not found.', HttpStatus.NOT_FOUND);
    return run;
  }

  async createPayrollRun(dto: CreatePayrollRunDto, actorId: string, requestId?: string) {
    const periodStart = new Date(dto.periodStart);
    const periodEnd = new Date(dto.periodEnd);
    if (periodEnd < periodStart) {
      throw new AppError('VALIDATION_ERROR', 'periodEnd must be on or after periodStart.', HttpStatus.BAD_REQUEST);
    }

    return this.prisma.$transaction(async (tx) => {
      const employees = await tx.employee.findMany({
        where: { employmentStatus: EmploymentStatus.ACTIVE },
        include: {
          salaryStructures: {
            where: {
              effectiveFrom: { lte: periodEnd },
              OR: [{ effectiveTo: null }, { effectiveTo: { gte: periodStart } }],
            },
            orderBy: { effectiveFrom: 'desc' },
          },
          attendanceRecords: {
            where: {
              workDate: { gte: periodStart, lte: periodEnd },
              approvedById: { not: null },
            },
          },
          productionCredits: {
            where: {
              createdAt: { gte: periodStart, lte: periodEnd },
            },
          },
        },
      });

      const lineCreates: Prisma.PayrollLineCreateWithoutPayrollRunInput[] = [];
      for (const emp of employees) {
        const structure = emp.salaryStructures[0];
        if (!structure) continue;

        const computed = calculateEmployeePayrollLine({
          structure: {
            id: structure.id,
            payType: structure.payType,
            baseAmount: structure.baseAmount.toString(),
            overtimeRate: structure.overtimeRate.toString(),
            currency: structure.currency,
          },
          attendanceRecords: emp.attendanceRecords,
          productionCredits: emp.productionCredits.map((c) => ({ amount: c.amount.toString() })),
        });

        lineCreates.push({
          employee: { connect: { id: emp.id } },
          grossPay: toPrismaDecimal(computed.grossPay),
          overtimePay: toPrismaDecimal(computed.overtimePay),
          pieceRatePay: toPrismaDecimal(computed.pieceRatePay),
          advances: toPrismaDecimal(computed.advances),
          deductions: toPrismaDecimal(computed.deductions),
          netPay: toPrismaDecimal(computed.netPay),
          currency: structure.currency,
          snapshot: {
            salaryStructureId: structure.id,
            payType: structure.payType,
            baseAmount: structure.baseAmount.toString(),
            approvedDaysWorked: computed.approvedDaysWorked,
            overtimeMinutes: computed.overtimeMinutes,
          } as unknown as Prisma.InputJsonValue,
        });
      }

      const run = await tx.payrollRun.create({
        data: {
          runNumber: dto.runNumber.trim().toUpperCase(),
          periodStart,
          periodEnd,
          status: PayrollRunStatus.CALCULATED,
          notes: dto.notes?.trim() ?? null,
          createdById: actorId,
          lines: { create: lineCreates },
        },
        include: { lines: { include: { employee: true } } },
      });

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PAYROLL_RUN_CREATED',
          entityType: 'payroll_run',
          entityId: run.id,
          afterData: { id: run.id, runNumber: run.runNumber, lineCount: run.lines.length },
          requestId,
        },
        tx,
      );

      return run;
    });
  }

  async transitionPayrollRun(
    id: string,
    target: PayrollRunStatus,
    actorId: string,
    requestId?: string,
  ) {
    const run = await this.getPayrollRun(id);
    const allowed: Record<PayrollRunStatus, PayrollRunStatus[]> = {
      DRAFT: [PayrollRunStatus.CALCULATED],
      CALCULATED: [PayrollRunStatus.SUBMITTED],
      SUBMITTED: [PayrollRunStatus.APPROVED],
      APPROVED: [PayrollRunStatus.CLOSED, PayrollRunStatus.REVERSED],
      CLOSED: [PayrollRunStatus.REVERSED],
      REVERSED: [],
    };
    if (!allowed[run.status]?.includes(target)) {
      throw new AppError(
        'INVALID_PAYROLL_TRANSITION',
        `Cannot transition payroll run from ${run.status} to ${target}.`,
        HttpStatus.CONFLICT,
      );
    }

    if (target === PayrollRunStatus.APPROVED) {
      const workflow = await this.settingsService.getWorkflowSettings();
      if (workflow.enforceSeparationOfDuties && run.createdById === actorId) {
        throw new AppError(
          'SEPARATION_OF_DUTIES',
          'Payroll preparer cannot approve their own payroll run.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.payrollRun.update({
        where: { id },
        data: {
          status: target,
          approvedById: target === PayrollRunStatus.APPROVED ? actorId : undefined,
          approvedAt: target === PayrollRunStatus.APPROVED ? new Date() : undefined,
          closedAt: target === PayrollRunStatus.CLOSED ? new Date() : undefined,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: `PAYROLL_RUN_${target}`,
          entityType: 'payroll_run',
          entityId: id,
          beforeData: { status: run.status },
          afterData: { status: updated.status },
          requestId,
        },
        tx,
      );
      return updated;
    });
  }
}

@ApiTags('HR & Payroll')
@ApiBearerAuth()
@Controller()
export class HrController {
  constructor(private readonly service: HrService) {}

  @Get('employees')
  @RequirePermissions('hr.employee.read')
  @ApiOperation({ summary: 'List employees' })
  listEmployees(@Query() query: PaginationQueryDto) {
    return this.service.listEmployees(query);
  }

  @Post('employees')
  @RequirePermissions('hr.employee.manage')
  @ApiOperation({ summary: 'Create employee profile' })
  createEmployee(
    @Body() dto: CreateEmployeeDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createEmployee(dto, actor.id, req.requestId);
  }

  @Get('employees/:id')
  @RequirePermissions('hr.employee.read')
  @ApiOperation({ summary: 'Get employee by ID' })
  getEmployee(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getEmployee(id);
  }

  @Patch('employees/:id')
  @RequirePermissions('hr.employee.manage')
  @ApiOperation({ summary: 'Update employee profile' })
  updateEmployee(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEmployeeDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateEmployee(id, dto, actor.id, req.requestId);
  }

  @Get('attendance')
  @RequirePermissions('hr.attendance.read')
  @ApiOperation({ summary: 'List attendance records' })
  listAttendance(@Query() query: PaginationQueryDto, @Query('employeeId') employeeId?: string) {
    return this.service.listAttendance({ ...query, employeeId });
  }

  @Post('attendance')
  @RequirePermissions('hr.attendance.create')
  @ApiOperation({ summary: 'Record or correct attendance' })
  recordAttendance(
    @Body() dto: RecordAttendanceDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.recordAttendance(dto, actor.id, req.requestId);
  }

  @Post('attendance/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('hr.attendance.approve')
  @ApiOperation({ summary: 'Approve attendance record' })
  approveAttendance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.approveAttendance(id, actor.id, req.requestId);
  }

  @Get('hr/salary-structures')
  @RequirePermissions('hr.salary.read')
  @ApiOperation({ summary: 'List effective-dated salary structures' })
  listSalaryStructures(@Query() query: PaginationQueryDto) {
    return this.service.listSalaryStructures(query);
  }

  @Post('hr/salary-structures')
  @RequirePermissions('hr.salary.manage')
  @ApiOperation({ summary: 'Create salary structure' })
  createSalaryStructure(
    @Body() dto: CreateSalaryStructureDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createSalaryStructure(dto, actor.id, req.requestId);
  }

  @Get('payroll/runs')
  @RequirePermissions('hr.payroll.read')
  @ApiOperation({ summary: 'List payroll runs' })
  listPayrollRuns(@Query() query: PaginationQueryDto) {
    return this.service.listPayrollRuns(query);
  }

  @Post('payroll/runs')
  @RequirePermissions('hr.payroll.create')
  @ApiOperation({ summary: 'Create and calculate payroll run' })
  createPayrollRun(
    @Body() dto: CreatePayrollRunDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createPayrollRun(dto, actor.id, req.requestId);
  }

  @Get('payroll/runs/:id')
  @RequirePermissions('hr.payroll.read')
  @ApiOperation({ summary: 'Get payroll run with calculated lines' })
  getPayrollRun(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getPayrollRun(id);
  }

  @Post('payroll/runs/:id/submit')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('hr.payroll.submit')
  @ApiOperation({ summary: 'Submit payroll run for approval' })
  submitPayrollRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionPayrollRun(id, PayrollRunStatus.SUBMITTED, actor.id, req.requestId);
  }

  @Post('payroll/runs/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('hr.payroll.approve')
  @ApiOperation({ summary: 'Approve payroll run' })
  approvePayrollRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionPayrollRun(id, PayrollRunStatus.APPROVED, actor.id, req.requestId);
  }

  @Post('payroll/runs/:id/close')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('hr.payroll.close')
  @ApiOperation({ summary: 'Close payroll run and lock snapshot' })
  closePayrollRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionPayrollRun(id, PayrollRunStatus.CLOSED, actor.id, req.requestId);
  }

  @Post('payroll/runs/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('hr.payroll.reverse')
  @ApiOperation({ summary: 'Reverse payroll run' })
  reversePayrollRun(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.transitionPayrollRun(id, PayrollRunStatus.REVERSED, actor.id, req.requestId);
  }
}

@Module({
  controllers: [HrController],
  providers: [HrService],
  exports: [HrService],
})
export class HrModule {}
