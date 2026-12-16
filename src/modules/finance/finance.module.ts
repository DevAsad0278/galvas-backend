import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import {
  AccountType,
  ChargeBasis,
  ExpenseStatus,
  InvoiceStatus,
  PartyType,
  PaymentDirection,
  PaymentStatus,
  Prisma,
  SupplierBillStatus,
} from '@prisma/client';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import Decimal from 'decimal.js';
import { PrismaService } from '../../common/database/prisma.service';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { AppError } from '../../common/errors/app-error';
import { IdempotencyService } from '../../common/idempotency/idempotency.service';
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
import { CompanySettingsService } from '../company-settings/company-settings.service';
import { computeOutstandingBalance, validatePaymentAllocation } from './finance.policy';

export class FinanceSummaryQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  to?: string;
}

export class CreateExpenseCategoryDto {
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
}

export class CreateAccountDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  accountCode!: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name!: string;

  @ApiProperty({ enum: AccountType })
  @IsEnum(AccountType)
  accountType!: AccountType;
}

export class CreateExpenseDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  expenseNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  categoryId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  expenseDate?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(500)
  description!: string;

  @ApiProperty()
  @IsNumberString()
  amount!: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  paymentMethod!: string;
}

export class CreateInvoiceDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  invoiceNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  customerId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  orderId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  issueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiProperty()
  @IsNumberString()
  subtotal!: string;

  @ApiPropertyOptional({ default: '0' })
  @IsOptional()
  @IsNumberString()
  taxAmount?: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;
}

export class CreateSupplierBillDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  billNumber!: string;

  @ApiProperty()
  @IsUUID('4')
  supplierId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  billDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiProperty()
  @IsNumberString()
  total!: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CreatePaymentDto {
  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  paymentNumber!: string;

  @ApiProperty({ enum: PaymentDirection })
  @IsEnum(PaymentDirection)
  direction!: PaymentDirection;

  @ApiProperty({ enum: PartyType })
  @IsEnum(PartyType)
  partyType!: PartyType;

  @ApiProperty()
  @IsUUID('4')
  partyId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  invoiceId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  supplierBillId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  paymentDate?: string;

  @ApiProperty()
  @IsNumberString()
  amount!: string;

  @ApiPropertyOptional({ default: 'PKR' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiProperty()
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  method!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;
}

export class ReversePaymentDto {
  @ApiProperty()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason!: string;
}

export class CreateChargeRuleDto {
  @ApiProperty()
  @IsUUID('4')
  stageId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID('4')
  productId?: string;

  @ApiProperty()
  @IsNumberString()
  rate!: string;

  @ApiProperty({ enum: ChargeBasis })
  @IsEnum(ChargeBasis)
  basis!: ChargeBasis;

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

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  active?: boolean;
}

@Injectable()
export class FinanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly idempotency: IdempotencyService,
    private readonly settingsService: CompanySettingsService,
  ) {}

  async summary(query: FinanceSummaryQueryDto) {
    const settings = await this.prisma.companySetting.findFirst();
    const currency = settings?.baseCurrency ?? 'PKR';
    const fromDate = query.from ? new Date(query.from) : null;
    const toDate = query.to ? new Date(query.to) : null;

    const dateFilter = (field: string) => {
      if (!fromDate && !toDate) return {};
      const range: Record<string, Date> = {};
      if (fromDate) range.gte = fromDate;
      if (toDate) range.lte = toDate;
      return { [field]: range };
    };

    const [invoices, supplierBills, expenses, payments] = await Promise.all([
      this.prisma.invoice.findMany({ where: dateFilter('issueDate') }),
      this.prisma.supplierBill.findMany({ where: dateFilter('billDate') }),
      this.prisma.expense.findMany({ where: dateFilter('expenseDate') }),
      this.prisma.payment.findMany({ where: dateFilter('paymentDate') }),
    ]);

    const sumBy = <T>(rows: T[], pred: (r: T) => boolean, val: (r: T) => Prisma.Decimal) =>
      rows
        .filter(pred)
        .reduce((acc, r) => acc.add(new Decimal(val(r).toString())), new Decimal(0))
        .toFixed(4);

    return {
      dateRange: {
        from: fromDate ? fromDate.toISOString() : null,
        to: toDate ? toDate.toISOString() : null,
      },
      currency,
      statusBreakdown: {
        invoices: {
          draft: sumBy(invoices, (i) => i.status === InvoiceStatus.DRAFT, (i) => i.total),
          issuedOrOpen: sumBy(
            invoices,
            (i) =>
              i.status === InvoiceStatus.ISSUED ||
              i.status === InvoiceStatus.PARTIALLY_PAID,
            (i) => i.total,
          ),
          paid: sumBy(invoices, (i) => i.status === InvoiceStatus.PAID, (i) => i.total),
        },
        supplierBills: {
          draft: sumBy(supplierBills, (b) => b.status === SupplierBillStatus.DRAFT, (b) => b.total),
          postedOrOpen: sumBy(
            supplierBills,
            (b) =>
              b.status === SupplierBillStatus.POSTED ||
              b.status === SupplierBillStatus.PARTIALLY_PAID,
            (b) => b.total,
          ),
          paid: sumBy(supplierBills, (b) => b.status === SupplierBillStatus.PAID, (b) => b.total),
        },
        expenses: {
          draftOrPending: sumBy(
            expenses,
            (e) =>
              e.status === ExpenseStatus.DRAFT || e.status === ExpenseStatus.SUBMITTED,
            (e) => e.amount,
          ),
          approved: sumBy(expenses, (e) => e.status === ExpenseStatus.APPROVED, (e) => e.amount),
        },
        payments: {
          inboundPosted: sumBy(
            payments,
            (p) =>
              p.status === PaymentStatus.POSTED &&
              p.direction === PaymentDirection.INBOUND &&
              p.reversalOfId === null,
            (p) => p.amount,
          ),
          outboundPosted: sumBy(
            payments,
            (p) =>
              p.status === PaymentStatus.POSTED &&
              p.direction === PaymentDirection.OUTBOUND &&
              p.reversalOfId === null,
            (p) => p.amount,
          ),
        },
      },
    };
  }

  listExpenseCategories() {
    return this.prisma.expenseCategory.findMany({ orderBy: { code: 'asc' } });
  }

  async createExpenseCategory(dto: CreateExpenseCategoryDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.expenseCategory.create({
        data: { code: dto.code.trim().toUpperCase(), name: dto.name.trim() },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'EXPENSE_CATEGORY_CREATED',
          entityType: 'expense_category',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  listAccounts() {
    return this.prisma.account.findMany({ orderBy: { accountCode: 'asc' } });
  }

  async createAccount(dto: CreateAccountDto, actorId: string, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.account.create({
        data: {
          accountCode: dto.accountCode.trim().toUpperCase(),
          name: dto.name.trim(),
          accountType: dto.accountType,
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'ACCOUNT_CREATED',
          entityType: 'account',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async listExpenses(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.expense.findMany({
        include: { category: true },
        orderBy: { expenseDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.expense.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createExpense(dto: CreateExpenseDto, actorId: string, requestId?: string) {
    if (!isPositive(dto.amount)) {
      throw new AppError('VALIDATION_ERROR', 'Expense amount must be positive.', HttpStatus.BAD_REQUEST);
    }
    const category = await this.prisma.expenseCategory.findUnique({ where: { id: dto.categoryId } });
    if (!category) throw new AppError('INVALID_CATEGORY', 'Expense category not found.', HttpStatus.BAD_REQUEST);
    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.expense.create({
        data: {
          expenseNumber: dto.expenseNumber.trim().toUpperCase(),
          categoryId: dto.categoryId,
          expenseDate: dto.expenseDate ? new Date(dto.expenseDate) : new Date(),
          description: dto.description.trim(),
          amount: toPrismaDecimal(dto.amount),
          currency,
          paymentMethod: dto.paymentMethod.trim(),
          status: ExpenseStatus.DRAFT,
          createdById: actorId,
        },
        include: { category: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'EXPENSE_CREATED',
          entityType: 'expense',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async approveExpense(id: string, actorId: string, requestId?: string) {
    const existing = await this.prisma.expense.findUnique({ where: { id } });
    if (!existing) throw new AppError('NOT_FOUND', 'Expense not found.', HttpStatus.NOT_FOUND);
    if (existing.status !== ExpenseStatus.DRAFT && existing.status !== ExpenseStatus.SUBMITTED) {
      throw new AppError('INVALID_STATE', `Expense in status ${existing.status} cannot be approved.`, HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.expense.update({
        where: { id },
        data: { status: ExpenseStatus.APPROVED, approvedById: actorId },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'EXPENSE_APPROVED',
          entityType: 'expense',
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

  async listInvoices(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.invoice.findMany({
        include: { customer: true, order: true, payments: true },
        orderBy: { issueDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.invoice.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getInvoice(id: string) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },
      include: { customer: true, order: true, payments: true },
    });
    if (!invoice) throw new AppError('NOT_FOUND', 'Invoice not found.', HttpStatus.NOT_FOUND);
    return invoice;
  }

  async createInvoice(dto: CreateInvoiceDto, actorId: string, requestId?: string) {
    if (!isNonNegative(dto.subtotal) || !isNonNegative(dto.taxAmount ?? '0')) {
      throw new AppError('VALIDATION_ERROR', 'Invoice subtotal and taxAmount must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    const customer = await this.prisma.customer.findUnique({ where: { id: dto.customerId } });
    if (!customer) throw new AppError('INVALID_CUSTOMER', 'Customer not found.', HttpStatus.BAD_REQUEST);

    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();
    const subtotal = toDecimal(dto.subtotal);
    const tax = toDecimal(dto.taxAmount ?? '0');
    const total = subtotal.add(tax);

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.invoice.create({
        data: {
          invoiceNumber: dto.invoiceNumber.trim().toUpperCase(),
          customerId: dto.customerId,
          orderId: dto.orderId ?? null,
          issueDate: dto.issueDate ? new Date(dto.issueDate) : new Date(),
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          subtotal: toPrismaDecimal(subtotal),
          taxAmount: toPrismaDecimal(tax),
          total: toPrismaDecimal(total),
          currency,
          status: InvoiceStatus.DRAFT,
        },
        include: { customer: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'INVOICE_CREATED',
          entityType: 'invoice',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async issueInvoice(id: string, actorId: string, requestId?: string) {
    const existing = await this.getInvoice(id);
    if (existing.status !== InvoiceStatus.DRAFT) {
      throw new AppError('INVALID_STATE', 'Only DRAFT invoices can be issued.', HttpStatus.CONFLICT);
    }
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.invoice.update({
        where: { id },
        data: { status: InvoiceStatus.ISSUED, version: { increment: 1 } },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'INVOICE_ISSUED',
          entityType: 'invoice',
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

  async listSupplierBills(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.supplierBill.findMany({
        include: { supplier: true, payments: true },
        orderBy: { billDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.supplierBill.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createSupplierBill(dto: CreateSupplierBillDto, actorId: string, requestId?: string) {
    if (!isNonNegative(dto.total)) {
      throw new AppError('VALIDATION_ERROR', 'Supplier bill total must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    const supplier = await this.prisma.supplier.findUnique({ where: { id: dto.supplierId } });
    if (!supplier) throw new AppError('INVALID_SUPPLIER', 'Supplier not found.', HttpStatus.BAD_REQUEST);
    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.supplierBill.create({
        data: {
          billNumber: dto.billNumber.trim().toUpperCase(),
          supplierId: dto.supplierId,
          billDate: dto.billDate ? new Date(dto.billDate) : new Date(),
          dueDate: dto.dueDate ? new Date(dto.dueDate) : null,
          total: toPrismaDecimal(dto.total),
          currency,
          status: SupplierBillStatus.POSTED,
          notes: dto.notes?.trim() ?? null,
        },
        include: { supplier: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'SUPPLIER_BILL_CREATED',
          entityType: 'supplier_bill',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async listPayments(query: PaginationQueryDto) {
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.payment.findMany({
        include: { invoice: true, supplierBill: true },
        orderBy: { paymentDate: 'desc' },
        skip,
        take,
      }),
      this.prisma.payment.count(),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async createPayment(
    dto: CreatePaymentDto,
    actorId: string,
    idempotencyKey?: string,
    requestId?: string,
  ) {
    if (!isPositive(dto.amount)) {
      throw new AppError('VALIDATION_ERROR', 'Payment amount must be positive.', HttpStatus.BAD_REQUEST);
    }

    return this.idempotency.execute(
      idempotencyKey,
      'POST:/finance/payments',
      actorId,
      dto,
      HttpStatus.CREATED,
      async (tx) => {
        const settings = await tx.companySetting.findFirst();
        const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

        if (dto.invoiceId) {
          const invoice = await tx.invoice.findUnique({
            where: { id: dto.invoiceId },
            include: { payments: true },
          });
          if (!invoice) throw new AppError('INVALID_INVOICE', 'Invoice not found.', HttpStatus.BAD_REQUEST);
          if (invoice.status === InvoiceStatus.DRAFT || invoice.status === InvoiceStatus.VOID) {
            throw new AppError('INVALID_INVOICE_STATE', 'Payments can only apply to issued invoices.', HttpStatus.CONFLICT);
          }
          const posted = invoice.payments
            .filter((p) => p.status === PaymentStatus.POSTED && p.reversalOfId === null)
            .map((p) => p.amount.toString());
          const reversed = invoice.payments
            .filter((p) => p.reversalOfId !== null)
            .map((p) => p.amount.toString());
          const outstanding = computeOutstandingBalance(invoice.total.toString(), posted, reversed);
          try {
            validatePaymentAllocation(outstanding, dto.amount);
          } catch (err) {
            throw new AppError('PAYMENT_EXCEEDS_BALANCE', (err as Error).message, HttpStatus.CONFLICT);
          }
          const remaining = outstanding.sub(toDecimal(dto.amount));
          await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              status: remaining.eq(0) ? InvoiceStatus.PAID : InvoiceStatus.PARTIALLY_PAID,
              version: { increment: 1 },
            },
          });
        }

        if (dto.supplierBillId) {
          const bill = await tx.supplierBill.findUnique({
            where: { id: dto.supplierBillId },
            include: { payments: true },
          });
          if (!bill) throw new AppError('INVALID_BILL', 'Supplier bill not found.', HttpStatus.BAD_REQUEST);
          if (bill.status === SupplierBillStatus.DRAFT || bill.status === SupplierBillStatus.VOID) {
            throw new AppError('INVALID_BILL_STATE', 'Payments can only apply to posted supplier bills.', HttpStatus.CONFLICT);
          }
          const posted = bill.payments
            .filter((p) => p.status === PaymentStatus.POSTED && p.reversalOfId === null)
            .map((p) => p.amount.toString());
          const reversed = bill.payments
            .filter((p) => p.reversalOfId !== null)
            .map((p) => p.amount.toString());
          const outstanding = computeOutstandingBalance(bill.total.toString(), posted, reversed);
          try {
            validatePaymentAllocation(outstanding, dto.amount);
          } catch (err) {
            throw new AppError('PAYMENT_EXCEEDS_BALANCE', (err as Error).message, HttpStatus.CONFLICT);
          }
          const remaining = outstanding.sub(toDecimal(dto.amount));
          await tx.supplierBill.update({
            where: { id: bill.id },
            data: {
              status: remaining.eq(0) ? SupplierBillStatus.PAID : SupplierBillStatus.PARTIALLY_PAID,
              version: { increment: 1 },
            },
          });
        }

        const payment = await tx.payment.create({
          data: {
            paymentNumber: dto.paymentNumber.trim().toUpperCase(),
            direction: dto.direction,
            partyType: dto.partyType,
            partyId: dto.partyId,
            invoiceId: dto.invoiceId ?? null,
            supplierBillId: dto.supplierBillId ?? null,
            paymentDate: dto.paymentDate ? new Date(dto.paymentDate) : new Date(),
            amount: toPrismaDecimal(dto.amount),
            currency,
            method: dto.method.trim(),
            reference: dto.reference?.trim() ?? null,
            status: PaymentStatus.POSTED,
            createdById: actorId,
          },
        });

        await this.auditService.record(
          {
            actorUserId: actorId,
            action: 'PAYMENT_POSTED',
            entityType: 'payment',
            entityId: payment.id,
            afterData: payment,
            requestId,
          },
          tx,
        );

        return payment;
      },
    );
  }

  async reversePayment(
    id: string,
    dto: ReversePaymentDto,
    actorId: string,
    requestId?: string,
  ) {
    const original = await this.prisma.payment.findUnique({ where: { id } });
    if (!original) throw new AppError('NOT_FOUND', 'Payment not found.', HttpStatus.NOT_FOUND);
    if (original.status === PaymentStatus.REVERSED || original.reversalOfId !== null) {
      throw new AppError('ALREADY_REVERSED', 'Payment is already reversed.', HttpStatus.CONFLICT);
    }

    const workflow = await this.settingsService.getWorkflowSettings();
    if (workflow.enforceSeparationOfDuties && original.createdById === actorId) {
      throw new AppError(
        'SEPARATION_OF_DUTIES',
        'Payment creator cannot reverse their own posted payment.',
        HttpStatus.FORBIDDEN,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.payment.update({
        where: { id: original.id },
        data: { status: PaymentStatus.REVERSED },
      });

      const reversal = await tx.payment.create({
        data: {
          paymentNumber: `${original.paymentNumber}-REV`,
          direction:
            original.direction === PaymentDirection.INBOUND
              ? PaymentDirection.OUTBOUND
              : PaymentDirection.INBOUND,
          partyType: original.partyType,
          partyId: original.partyId,
          invoiceId: original.invoiceId,
          supplierBillId: original.supplierBillId,
          paymentDate: new Date(),
          amount: original.amount,
          currency: original.currency,
          method: original.method,
          reference: `Reversal of ${original.paymentNumber}`,
          reversalReason: dto.reason.trim(),
          reversalOfId: original.id,
          status: PaymentStatus.REVERSED,
          createdById: actorId,
        },
      });

      if (original.invoiceId) {
        const inv = await tx.invoice.findUnique({
          where: { id: original.invoiceId },
          include: { payments: true },
        });
        if (inv) {
          const activePaid = inv.payments
            .filter((p) => p.status === PaymentStatus.POSTED && p.reversalOfId === null)
            .reduce((acc, p) => acc.add(new Decimal(p.amount.toString())), new Decimal(0));
          await tx.invoice.update({
            where: { id: inv.id },
            data: {
              status: activePaid.eq(0) ? InvoiceStatus.ISSUED : InvoiceStatus.PARTIALLY_PAID,
              version: { increment: 1 },
            },
          });
        }
      }

      if (original.supplierBillId) {
        const bill = await tx.supplierBill.findUnique({
          where: { id: original.supplierBillId },
          include: { payments: true },
        });
        if (bill) {
          const activePaid = bill.payments
            .filter((p) => p.status === PaymentStatus.POSTED && p.reversalOfId === null)
            .reduce((acc, p) => acc.add(new Decimal(p.amount.toString())), new Decimal(0));
          await tx.supplierBill.update({
            where: { id: bill.id },
            data: {
              status: activePaid.eq(0) ? SupplierBillStatus.POSTED : SupplierBillStatus.PARTIALLY_PAID,
              version: { increment: 1 },
            },
          });
        }
      }

      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'PAYMENT_REVERSED',
          entityType: 'payment',
          entityId: original.id,
          beforeData: original,
          afterData: reversal,
          requestId,
        },
        tx,
      );

      return reversal;
    });
  }

  listChargeRules() {
    return this.prisma.chargeRule.findMany({
      include: { stage: true, product: true },
      orderBy: [{ effectiveFrom: 'desc' }],
    });
  }

  async createChargeRule(dto: CreateChargeRuleDto, actorId: string, requestId?: string) {
    if (!isNonNegative(dto.rate)) {
      throw new AppError('VALIDATION_ERROR', 'Charge rate must be non-negative.', HttpStatus.BAD_REQUEST);
    }
    const stage = await this.prisma.productionStage.findUnique({ where: { id: dto.stageId } });
    if (!stage) throw new AppError('INVALID_STAGE', 'Production stage not found.', HttpStatus.BAD_REQUEST);
    const settings = await this.prisma.companySetting.findFirst();
    const currency = (dto.currency ?? settings?.baseCurrency ?? 'PKR').trim().toUpperCase();

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.chargeRule.create({
        data: {
          stageId: dto.stageId,
          productId: dto.productId ?? null,
          rate: toPrismaDecimal(dto.rate),
          basis: dto.basis,
          currency,
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
          active: dto.active ?? true,
        },
        include: { stage: true, product: true },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'CHARGE_RULE_CREATED',
          entityType: 'charge_rule',
          entityId: created.id,
          afterData: created,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async batchCosts(batchId: string) {
    const batch = await this.prisma.productionBatch.findUnique({
      where: { id: batchId },
      include: { unit: true },
    });
    if (!batch) throw new AppError('NOT_FOUND', 'Production batch not found.', HttpStatus.NOT_FOUND);

    const entries = await this.prisma.batchCostEntry.findMany({
      where: { batchId },
      include: { unit: true },
      orderBy: { createdAt: 'asc' },
    });

    const totalCost = entries.reduce(
      (acc, e) => acc.add(new Decimal(e.amount.toString())),
      new Decimal(0),
    );
    const planned = new Decimal(batch.plannedQuantity.toString());
    const costPerPlannedUnit = planned.gt(0) ? totalCost.div(planned).toFixed(4) : '0.0000';

    const byType: Record<string, string> = {};
    for (const e of entries) {
      const prev = new Decimal(byType[e.costType] ?? '0');
      byType[e.costType] = prev.add(new Decimal(e.amount.toString())).toFixed(4);
    }

    return {
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      plannedQuantity: batch.plannedQuantity,
      unit: batch.unit,
      totalCost: totalCost.toFixed(4),
      costPerPlannedUnit,
      byCostType: byType,
      entries,
    };
  }
}

@ApiTags('Finance')
@ApiBearerAuth()
@Controller('finance')
export class FinanceController {
  constructor(private readonly service: FinanceService) {}

  @Get('summary')
  @RequirePermissions('finance.summary.read')
  @ApiOperation({ summary: 'Get operational finance summary for date range' })
  summary(@Query() query: FinanceSummaryQueryDto) {
    return this.service.summary(query);
  }

  @Get('expense-categories')
  @RequirePermissions('finance.expense.read')
  @ApiOperation({ summary: 'List expense categories' })
  listExpenseCategories() {
    return this.service.listExpenseCategories();
  }

  @Post('expense-categories')
  @RequirePermissions('finance.expense.create')
  @ApiOperation({ summary: 'Create expense category' })
  createExpenseCategory(
    @Body() dto: CreateExpenseCategoryDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createExpenseCategory(dto, actor.id, req.requestId);
  }

  @Get('accounts')
  @RequirePermissions('finance.summary.read')
  @ApiOperation({ summary: 'List finance accounts' })
  listAccounts() {
    return this.service.listAccounts();
  }

  @Post('accounts')
  @RequirePermissions('finance.charge_rule.manage')
  @ApiOperation({ summary: 'Create finance account' })
  createAccount(
    @Body() dto: CreateAccountDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createAccount(dto, actor.id, req.requestId);
  }

  @Get('expenses')
  @RequirePermissions('finance.expense.read')
  @ApiOperation({ summary: 'List expenses' })
  listExpenses(@Query() query: PaginationQueryDto) {
    return this.service.listExpenses(query);
  }

  @Post('expenses')
  @RequirePermissions('finance.expense.create')
  @ApiOperation({ summary: 'Create expense entry' })
  createExpense(
    @Body() dto: CreateExpenseDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createExpense(dto, actor.id, req.requestId);
  }

  @Post('expenses/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('finance.expense.approve')
  @ApiOperation({ summary: 'Approve expense entry' })
  approveExpense(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.approveExpense(id, actor.id, req.requestId);
  }

  @Get('invoices')
  @RequirePermissions('finance.invoice.read')
  @ApiOperation({ summary: 'List customer invoices' })
  listInvoices(@Query() query: PaginationQueryDto) {
    return this.service.listInvoices(query);
  }

  @Post('invoices')
  @RequirePermissions('finance.invoice.create')
  @ApiOperation({ summary: 'Create draft customer invoice' })
  createInvoice(
    @Body() dto: CreateInvoiceDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createInvoice(dto, actor.id, req.requestId);
  }

  @Get('invoices/:id')
  @RequirePermissions('finance.invoice.read')
  @ApiOperation({ summary: 'Get customer invoice by ID' })
  getInvoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.service.getInvoice(id);
  }

  @Post('invoices/:id/issue')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('finance.invoice.issue')
  @ApiOperation({ summary: 'Issue a draft invoice' })
  issueInvoice(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.issueInvoice(id, actor.id, req.requestId);
  }

  @Get('payments')
  @RequirePermissions('finance.payment.read')
  @ApiOperation({ summary: 'List payments and receipts' })
  listPayments(@Query() query: PaginationQueryDto) {
    return this.service.listPayments(query);
  }

  @Post('payments')
  @RequirePermissions('finance.payment.create')
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiOperation({ summary: 'Post payment or receipt' })
  createPayment(
    @Body() dto: CreatePaymentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createPayment(dto, actor.id, idempotencyKey, req.requestId);
  }

  @Post('payments/:id/reverse')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions('finance.payment.reverse')
  @ApiOperation({ summary: 'Reverse a posted payment (never deletes)' })
  reversePayment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReversePaymentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.reversePayment(id, dto, actor.id, req.requestId);
  }

  @Get('supplier-bills')
  @RequirePermissions('finance.supplier_bill.read')
  @ApiOperation({ summary: 'List supplier bills' })
  listSupplierBills(@Query() query: PaginationQueryDto) {
    return this.service.listSupplierBills(query);
  }

  @Post('supplier-bills')
  @RequirePermissions('finance.supplier_bill.create')
  @ApiOperation({ summary: 'Create supplier bill' })
  createSupplierBill(
    @Body() dto: CreateSupplierBillDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createSupplierBill(dto, actor.id, req.requestId);
  }

  @Get('charge-rules')
  @RequirePermissions('finance.charge_rule.read')
  @ApiOperation({ summary: 'List effective-dated department charge rules' })
  listChargeRules() {
    return this.service.listChargeRules();
  }

  @Post('charge-rules')
  @RequirePermissions('finance.charge_rule.manage')
  @ApiOperation({ summary: 'Create department charge rule' })
  createChargeRule(
    @Body() dto: CreateChargeRuleDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createChargeRule(dto, actor.id, req.requestId);
  }

  @Get('batch-costs/:batchId')
  @RequirePermissions('finance.costing.read')
  @ApiOperation({ summary: 'Get aggregated batch cost entries' })
  batchCosts(@Param('batchId', ParseUUIDPipe) batchId: string) {
    return this.service.batchCosts(batchId);
  }
}

@Module({
  controllers: [FinanceController],
  providers: [FinanceService, IdempotencyService],
  exports: [FinanceService],
})
export class FinanceModule {}
