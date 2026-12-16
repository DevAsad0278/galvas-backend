import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import {
  AuthenticatedUser,
  RequestWithContext,
} from '../../common/middleware/request-id.middleware';
import { CreateRoleDto, UpdateRoleDto } from './dto/role.dto';
import { RolesPermissionsService } from './roles-permissions.service';

@ApiTags('Roles & Permissions')
@ApiBearerAuth()
@Controller()
export class RolesPermissionsController {
  constructor(private readonly service: RolesPermissionsService) {}

  @Get('roles')
  @RequirePermissions('admin.roles.read')
  @ApiOperation({ summary: 'List all roles with assigned permissions' })
  listRoles() {
    return this.service.listRoles();
  }

  @Post('roles')
  @RequirePermissions('admin.roles.manage')
  @ApiOperation({ summary: 'Create a custom role' })
  createRole(
    @Body() dto: CreateRoleDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.createRole(dto, actor.id, req.requestId);
  }

  @Patch('roles/:id')
  @RequirePermissions('admin.roles.manage')
  @ApiOperation({ summary: 'Update a role and its permissions' })
  updateRole(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRoleDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: RequestWithContext,
  ) {
    return this.service.updateRole(id, dto, actor.id, req.requestId);
  }

  @Get('permissions')
  @RequirePermissions('admin.roles.read')
  @ApiOperation({ summary: 'List all system permission codes' })
  listPermissions() {
    return this.service.listPermissions();
  }
}
