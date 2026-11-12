import { PlatformRole, UserRole } from '@pet-care/shared';

/**
 * Two kinds of accounts share the users table ([L]):
 *   member — role OWNER / CARETAKER, signs in on /login, may own pets, book, offer services;
 *   staff  — role NULL + platform_role ADMIN / SUPPORT, created only by an invite (admin CLI),
 *            signs in only on /admin and only reaches /admin endpoints.
 * A row with role NULL and no platform role is a removed staff account: it can sign in nowhere.
 * A member row that still carries a platform role (made by the old `devices promote`) is a plain
 * member: the platform role is ignored until `admin demote` clears it.
 */
export interface AccountKindFields {
    role: UserRole | null;
    platformRole: PlatformRole | null;
}

export function isStaffAccount(u: AccountKindFields): boolean {
    return u.role === null && u.platformRole !== null;
}

export function isMemberAccount(u: AccountKindFields): boolean {
    return u.role !== null;
}

/** The staff role that counts for access decisions; null for members (even legacy ones). */
export function staffRoleOf(u: AccountKindFields): PlatformRole | null {
    return isStaffAccount(u) ? u.platformRole : null;
}

/** JWT claim that marks a staff token, so sockets can refuse it without a DB round trip. */
export const STAFF_TOKEN_KIND = 'staff';
