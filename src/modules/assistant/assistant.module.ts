import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Injectable,
  Module,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AssistantRole, DiscrepancyStatus, Prisma } from '@prisma/client';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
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
import { AiProviderAdapter } from '../../integrations/ai/ai-provider.adapter';
import { AuditService } from '../audit/audit.service';
import { FinanceModule, FinanceService } from '../finance/finance.module';
import { InventoryModule, InventoryService } from '../inventory/inventory.module';

export class CreateConversationDto {
  @ApiPropertyOptional({ default: 'New ERP Assistant Session' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;
}

export class PostAssistantMessageDto {
  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  content!: string;
}

@Injectable()
export class AssistantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly aiAdapter: AiProviderAdapter,
    private readonly inventoryService: InventoryService,
    private readonly financeService: FinanceService,
    private readonly auditService: AuditService,
  ) {}

  async createConversation(dto: CreateConversationDto, user: AuthenticatedUser, requestId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.assistantConversation.create({
        data: {
          userId: user.id,
          title: dto.title?.trim() || 'New ERP Assistant Session',
        },
      });
      await this.auditService.record(
        {
          actorUserId: user.id,
          action: 'ASSISTANT_CONVERSATION_CREATED',
          entityType: 'assistant_conversation',
          entityId: created.id,
          requestId,
        },
        tx,
      );
      return created;
    });
  }

  async listConversations(user: AuthenticatedUser, query: PaginationQueryDto) {
    const where: Prisma.AssistantConversationWhereInput = { userId: user.id };
    const { skip, take } = getPaginationSkipTake(query.page, query.pageSize);
    const [items, total] = await Promise.all([
      this.prisma.assistantConversation.findMany({
        where,
        orderBy: { updatedAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.assistantConversation.count({ where }),
    ]);
    return buildPaginatedResult(items, total, query.page, query.pageSize);
  }

  async getMessages(conversationId: string, user: AuthenticatedUser) {
    const conv = await this.prisma.assistantConversation.findUnique({
      where: { id: conversationId },
    });
    if (!conv || conv.userId !== user.id) {
      throw new AppError('NOT_FOUND', 'Conversation not found.', HttpStatus.NOT_FOUND);
    }
    return this.prisma.assistantMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
    });
  }

  async postMessage(
    conversationId: string,
    dto: PostAssistantMessageDto,
    user: AuthenticatedUser,
    requestId?: string,
  ) {
    const conv = await this.prisma.assistantConversation.findUnique({
      where: { id: conversationId },
    });
    if (!conv || conv.userId !== user.id) {
      throw new AppError('NOT_FOUND', 'Conversation not found.', HttpStatus.NOT_FOUND);
    }

    const userMessage = await this.prisma.assistantMessage.create({
      data: {
        conversationId,
        role: AssistantRole.USER,
        content: dto.content.trim(),
      },
    });

    // Fixed, typed, permission-aware read-only business tools
    const groundedFacts = await this.gatherAuthorizedContext(dto.content, user);

    const completion = await this.aiAdapter.generateResponse({
      systemPrompt:
        'You are a read-only manufacturing ERP assistant. Answer strictly using the authorized database facts provided. Never invent records, balances, or financial figures. If a list is empty, state that no records exist yet.',
      userPrompt: dto.content.trim(),
      groundedFacts,
    });

    const assistantMessage = await this.prisma.$transaction(async (tx) => {
      const msg = await tx.assistantMessage.create({
        data: {
          conversationId,
          role: AssistantRole.ASSISTANT,
          content: completion.content,
          provider: completion.provider,
          model: completion.model,
          tokenUsage: completion.tokenUsage
            ? (completion.tokenUsage as Prisma.InputJsonValue)
            : Prisma.JsonNull,
        },
      });
      await tx.assistantConversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      });
      await this.auditService.record(
        {
          actorUserId: user.id,
          action: 'ASSISTANT_QUERY_EXECUTED',
          entityType: 'assistant_conversation',
          entityId: conversationId,
          afterData: { provider: completion.provider, model: completion.model },
          requestId,
        },
        tx,
      );
      return msg;
    });

    return {
      userMessage,
      assistantMessage,
      authorizedToolsUsed: Object.keys(groundedFacts),
    };
  }

  private async gatherAuthorizedContext(
    prompt: string,
    user: AuthenticatedUser,
  ): Promise<Record<string, unknown>> {
    const perms = new Set(user.permissions);
    const lower = prompt.toLowerCase();
    const facts: Record<string, unknown> = {};

    const wantsAll =
      !lower.includes('inventory') &&
      !lower.includes('stock') &&
      !lower.includes('finance') &&
      !lower.includes('invoice') &&
      !lower.includes('payment') &&
      !lower.includes('hr') &&
      !lower.includes('payroll') &&
      !lower.includes('employee') &&
      !lower.includes('production') &&
      !lower.includes('batch') &&
      !lower.includes('discrepancy');

    if (
      perms.has('production.batch.read') &&
      (wantsAll || lower.includes('production') || lower.includes('batch'))
    ) {
      const batches = await this.prisma.productionBatch.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        select: { batchNumber: true, status: true, plannedQuantity: true },
      });
      facts.getProductionStatus = { count: batches.length, recentBatches: batches };
    }

    if (
      perms.has('production.reconciliation.read') &&
      (wantsAll || lower.includes('discrepancy') || lower.includes('reconciliation'))
    ) {
      const discrepancies = await this.prisma.productionDiscrepancy.findMany({
        where: {
          status: { in: [DiscrepancyStatus.OPEN, DiscrepancyStatus.UNDER_INVESTIGATION] },
        },
        take: 10,
        select: { id: true, discrepancyType: true, expectedQty: true, actualQty: true, varianceQty: true, status: true },
      });
      facts.getDiscrepancies = { openCount: discrepancies.length, items: discrepancies };
    }

    if (
      perms.has('inventory.stock.read') &&
      (wantsAll || lower.includes('inventory') || lower.includes('stock') || lower.includes('material'))
    ) {
      const balances = await this.inventoryService.balances();
      facts.getInventoryBalances = { count: balances.length, balances: balances.slice(0, 20) };
    }

    if (
      perms.has('finance.summary.read') &&
      (wantsAll || lower.includes('finance') || lower.includes('invoice') || lower.includes('payment') || lower.includes('expense'))
    ) {
      facts.getFinanceSummary = await this.financeService.summary({});
    }

    if (
      perms.has('hr.employee.read') &&
      (wantsAll || lower.includes('hr') || lower.includes('employee') || lower.includes('payroll'))
    ) {
      const empCount = await this.prisma.employee.count();
      facts.getHrSummary = { totalEmployees: empCount };
    }

    return facts;
  }
}

@ApiTags('AI Assistant')
@ApiBearerAuth()
@Controller('assistant/conversations')
export class AssistantController {
  constructor(private readonly service: AssistantService) {}

  @Post()
  @RequirePermissions('assistant.use')
  @ApiOperation({ summary: 'Create AI assistant conversation' })
  create(
    @Body() dto: CreateConversationDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createConversation(dto, user, req.requestId);
  }

  @Get()
  @RequirePermissions('assistant.use')
  @ApiOperation({ summary: 'List user assistant conversations' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: PaginationQueryDto) {
    return this.service.listConversations(user, query);
  }

  @Get(':id/messages')
  @RequirePermissions('assistant.use')
  @ApiOperation({ summary: 'Get messages for an assistant conversation' })
  getMessages(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.service.getMessages(id, user);
  }

  @Post(':id/messages')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  @RequirePermissions('assistant.use')
  @ApiOperation({ summary: 'Send message to grounded read-only AI assistant' })
  postMessage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PostAssistantMessageDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.postMessage(id, dto, user, req.requestId);
  }
}

@Module({
  imports: [InventoryModule, FinanceModule],
  controllers: [AssistantController],
  providers: [AssistantService, AiProviderAdapter],
})
export class AssistantModule {}
