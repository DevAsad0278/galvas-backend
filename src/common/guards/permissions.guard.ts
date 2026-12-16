import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { AppError } from '../errors/app-error';
import { RequestWithContext } from '../middleware/request-id.middleware';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<RequestWithContext>();
    const user = req.user;
    if (!user) {
      throw new AppError('UNAUTHORIZED', 'Authentication is required.', HttpStatus.UNAUTHORIZED);
    }

    const userPermissions = new Set(user.permissions);
    const missing = requiredPermissions.filter((perm) => !userPermissions.has(perm));
    if (missing.length > 0) {
      throw new AppError(
        'FORBIDDEN',
        `Missing required permission(s): ${missing.join(', ')}`,
        HttpStatus.FORBIDDEN,
      );
    }

    return true;
  }
}
