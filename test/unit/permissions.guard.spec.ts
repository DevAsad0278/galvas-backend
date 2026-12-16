import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../src/common/guards/permissions.guard';

describe('PermissionsGuard', () => {
  function createMockContext(userPermissions: string[]): ExecutionContext {
    return {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({
          user: {
            id: 'u1',
            email: 'u1@example.com',
            displayName: 'User 1',
            roles: ['ROLE'],
            permissions: userPermissions,
            sessionId: 's1',
          },
        }),
      }),
    } as unknown as ExecutionContext;
  }

  it('allows access when user holds required permissions', () => {
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(['orders.read', 'orders.confirm']),
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    expect(guard.canActivate(createMockContext(['orders.read', 'orders.confirm']))).toBe(true);
  });

  it('denies access with 403 when user lacks any required permission', () => {
    const reflector = {
      getAllAndOverride: jest
        .fn()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(['finance.payment.reverse']),
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    expect(() => guard.canActivate(createMockContext(['finance.payment.read']))).toThrow(
      /Missing required permission/,
    );
  });
});
