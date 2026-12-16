import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { UpdateCompanySettingsDto, UpdateWorkflowSettingsDto } from './dto/settings.dto';

export interface WorkflowConfig {
  reconciliationTolerance: string;
  allowNegativeStock: boolean;
  enforceSeparationOfDuties: boolean;
  allowRework: boolean;
  weightBasis: string | null;
  payrollFrequency: string | null;
  inventoryValuationPolicy: string | null;
  allowMultiMachineSplit: boolean;
}

const DEFAULT_WORKFLOW_CONFIG: WorkflowConfig = {
  reconciliationTolerance: '0',
  allowNegativeStock: false,
  enforceSeparationOfDuties: true,
  allowRework: false,
  weightBasis: null,
  payrollFrequency: null,
  inventoryValuationPolicy: null,
  allowMultiMachineSplit: true,
};

@Injectable()
export class CompanySettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async getOrCreateSettings() {
    let settings = await this.prisma.companySetting.findFirst();
    if (!settings) {
      settings = await this.prisma.companySetting.create({
        data: {
          legalName: '',
          displayName: '',
          timezone: 'UTC',
          baseCurrency: 'PKR',
          configuration: DEFAULT_WORKFLOW_CONFIG as unknown as Prisma.InputJsonValue,
        },
      });
    }
    return settings;
  }

  async getCompanySettings() {
    return this.getOrCreateSettings();
  }

  async updateCompanySettings(dto: UpdateCompanySettingsDto, actorId: string, requestId?: string) {
    const existing = await this.getOrCreateSettings();
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.companySetting.update({
        where: { id: existing.id },
        data: {
          legalName: dto.legalName !== undefined ? dto.legalName.trim() : undefined,
          displayName: dto.displayName !== undefined ? dto.displayName.trim() : undefined,
          taxId: dto.taxId !== undefined ? dto.taxId.trim() : undefined,
          email: dto.email !== undefined ? dto.email.trim().toLowerCase() : undefined,
          phone: dto.phone !== undefined ? dto.phone.trim() : undefined,
          address: dto.address !== undefined ? dto.address.trim() : undefined,
          timezone: dto.timezone !== undefined ? dto.timezone.trim() : undefined,
          baseCurrency: dto.baseCurrency !== undefined ? dto.baseCurrency.trim().toUpperCase() : undefined,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'COMPANY_SETTINGS_UPDATED',
          entityType: 'company_settings',
          entityId: updated.id,
          beforeData: existing,
          afterData: updated,
          requestId,
        },
        tx,
      );
      return updated;
    });
  }

  async getWorkflowSettings(): Promise<WorkflowConfig> {
    const settings = await this.getOrCreateSettings();
    const raw = (settings.configuration as Record<string, unknown>) ?? {};
    return {
      ...DEFAULT_WORKFLOW_CONFIG,
      ...raw,
    } as WorkflowConfig;
  }

  async updateWorkflowSettings(dto: UpdateWorkflowSettingsDto, actorId: string, requestId?: string) {
    const existing = await this.getOrCreateSettings();
    const currentConfig = await this.getWorkflowSettings();
    const patch = dto.configuration ?? dto;
    const nextConfig: WorkflowConfig = {
      ...currentConfig,
      ...(patch.reconciliationTolerance !== undefined
        ? { reconciliationTolerance: patch.reconciliationTolerance }
        : {}),
      ...(patch.allowNegativeStock !== undefined
        ? { allowNegativeStock: patch.allowNegativeStock }
        : {}),
      ...(patch.enforceSeparationOfDuties !== undefined
        ? { enforceSeparationOfDuties: patch.enforceSeparationOfDuties }
        : {}),
      ...(patch.allowRework !== undefined ? { allowRework: patch.allowRework } : {}),
      ...(patch.weightBasis !== undefined ? { weightBasis: patch.weightBasis } : {}),
      ...(patch.payrollFrequency !== undefined
        ? { payrollFrequency: patch.payrollFrequency }
        : {}),
      ...(patch.inventoryValuationPolicy !== undefined
        ? { inventoryValuationPolicy: patch.inventoryValuationPolicy }
        : {}),
      ...(patch.allowMultiMachineSplit !== undefined
        ? { allowMultiMachineSplit: patch.allowMultiMachineSplit }
        : {}),
    };

    return this.prisma.$transaction(async (tx) => {
      await tx.companySetting.update({
        where: { id: existing.id },
        data: {
          configuration: nextConfig as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });
      await this.auditService.record(
        {
          actorUserId: actorId,
          action: 'WORKFLOW_SETTINGS_UPDATED',
          entityType: 'company_settings',
          entityId: existing.id,
          beforeData: currentConfig,
          afterData: nextConfig,
          requestId,
        },
        tx,
      );
      return nextConfig;
    });
  }
}
