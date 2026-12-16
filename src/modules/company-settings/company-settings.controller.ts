import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import {
  AuthenticatedUser,
  RequestWithContext,
} from '../../common/middleware/request-id.middleware';
import { CompanySettingsService } from './company-settings.service';
import { UpdateCompanySettingsDto, UpdateWorkflowSettingsDto } from './dto/settings.dto';

@ApiTags('Settings')
@ApiBearerAuth()
@Controller('settings')
export class CompanySettingsController {
  constructor(private readonly service: CompanySettingsService) {}

  @Get('company')
  @RequirePermissions('settings.company.read')
  @ApiOperation({ summary: 'Get company settings' })
  getCompany() {
    return this.service.getCompanySettings();
  }

  @Patch('company')
  @RequirePermissions('settings.company.manage')
  @ApiOperation({ summary: 'Update company settings' })
  updateCompany(
    @Body() dto: UpdateCompanySettingsDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateCompanySettings(dto, actor.id, req.requestId);
  }

  @Get('workflow')
  @RequirePermissions('settings.workflow.read')
  @ApiOperation({ summary: 'Get workflow configuration settings' })
  getWorkflow() {
    return this.service.getWorkflowSettings();
  }

  @Patch('workflow')
  @RequirePermissions('settings.workflow.manage')
  @ApiOperation({ summary: 'Update workflow configuration settings' })
  updateWorkflow(
    @Body() dto: UpdateWorkflowSettingsDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateWorkflowSettings(dto, actor.id, req.requestId);
  }
}
