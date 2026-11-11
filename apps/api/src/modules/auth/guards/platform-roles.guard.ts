import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PlatformRole } from '@pet-care/shared';
import { PLATFORM_ROLES_KEY } from '../decorators/platform-roles.decorator';
import { User } from '../entities/user.entity';

/**
 * Allows the request only when the authenticated user has one of the @PlatformRoles.
 * The role is read from the database on every request (JwtStrategy loads the user),
 * so a demotion takes effect at once, without waiting for the token to expire.
 */
@Injectable()
export class PlatformRolesGuard implements CanActivate {
    constructor(private readonly reflector: Reflector) {}

    canActivate(context: ExecutionContext): boolean {
        const roles = this.reflector.getAllAndOverride<PlatformRole[] | undefined>(PLATFORM_ROLES_KEY, [
            context.getHandler(),
            context.getClass(),
        ]);
        if (!roles?.length) return true;
        const user = context.switchToHttp().getRequest<{ user?: User }>().user;
        if (!user?.platformRole || !roles.includes(user.platformRole)) {
            throw new ForbiddenException('Доступ лише для адміністрації платформи');
        }
        return true;
    }
}
