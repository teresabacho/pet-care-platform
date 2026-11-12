import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { STAFF_JWT } from '../staff-jwt.strategy';

/** Admin panel endpoints: a valid token of a staff account. Pair with PlatformRolesGuard for ADMIN-only routes. */
@Injectable()
export class StaffAuthGuard extends AuthGuard(STAFF_JWT) {}
