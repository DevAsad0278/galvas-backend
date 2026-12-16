import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class WorkflowConfigurationDto {
  @ApiPropertyOptional({ example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  reconciliationTolerance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowNegativeStock?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enforceSeparationOfDuties?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowRework?: boolean;

  @ApiPropertyOptional({ enum: ['PER_PIECE', 'PER_PAIR', 'PER_DOZEN', 'PER_CARTON', null] })
  @IsOptional()
  @IsIn(['PER_PIECE', 'PER_PAIR', 'PER_DOZEN', 'PER_CARTON', null])
  weightBasis?: string | null;

  @ApiPropertyOptional({ enum: ['MONTHLY', 'BIWEEKLY', 'WEEKLY', null] })
  @IsOptional()
  @IsIn(['MONTHLY', 'BIWEEKLY', 'WEEKLY', null])
  payrollFrequency?: string | null;

  @ApiPropertyOptional({ enum: ['FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC', null] })
  @IsOptional()
  @IsIn(['FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC', null])
  inventoryValuationPolicy?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowMultiMachineSplit?: boolean;
}

export class UpdateCompanySettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  legalName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(255)
  displayName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  taxId?: string;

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
  @MaxLength(500)
  address?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(10)
  baseCurrency?: string;
}

export class UpdateWorkflowSettingsDto {
  @ApiPropertyOptional({ type: WorkflowConfigurationDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => WorkflowConfigurationDto)
  configuration?: WorkflowConfigurationDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  reconciliationTolerance?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowNegativeStock?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  enforceSeparationOfDuties?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowRework?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['PER_PIECE', 'PER_PAIR', 'PER_DOZEN', 'PER_CARTON', null])
  weightBasis?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['MONTHLY', 'BIWEEKLY', 'WEEKLY', null])
  payrollFrequency?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsIn(['FIFO', 'WEIGHTED_AVERAGE', 'SPECIFIC', null])
  inventoryValuationPolicy?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  allowMultiMachineSplit?: boolean;
}
