import { SetMetadata } from '@nestjs/common';
import { PlatformRole } from '@pet-care/shared';

export const PLATFORM_ROLES_KEY = 'platformRoles';

/** Restrict a route to platform staff; pair with StaffAuthGuard + PlatformRolesGuard. */
export const PlatformRoles = (...roles: PlatformRole[]) => SetMetadata(PLATFORM_ROLES_KEY, roles);
