import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AdminUserDetailDto, AdminUserListItemDto, DeviceType, Paged, PlatformRole, UserRole } from '@pet-care/shared';
import { maskId } from '../devices/receiver/adapter';

interface UserRow {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    role: UserRole | null;
    platformRole: PlatformRole | null;
    createdAt: Date;
    isCaretaker: boolean;
    devicesCount: number;
    bookingsCount: number;
}

const SELECT = `
    SELECT u.id, u.email, u.first_name AS "firstName", u.last_name AS "lastName", u.role,
           u.platform_role AS "platformRole", u.created_at AS "createdAt",
           EXISTS (SELECT 1 FROM caretaker_profiles cp WHERE cp.user_id = u.id) AS "isCaretaker",
           (SELECT COUNT(*)::int FROM devices d WHERE d.user_id = u.id) AS "devicesCount",
           (SELECT COUNT(*)::int FROM bookings b WHERE b.owner_id = u.id OR b.caretaker_id = u.id) AS "bookingsCount"
      FROM users u`;

/** Users list and card for the admin panel ([L]). Read-only for now: block / delete are later (open item). */
@Injectable()
export class AdminUsersService {
    constructor(private readonly dataSource: DataSource) {}

    async list(search: string | undefined, page = 1, pageSize = 25): Promise<Paged<AdminUserListItemDto>> {
        const params: unknown[] = [];
        let where = '';
        const q = search?.trim();
        if (q) {
            params.push(`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
            where = `WHERE u.email ILIKE $1 OR u.first_name ILIKE $1 OR u.last_name ILIKE $1`;
        }
        const [{ n }] = (await this.dataSource.query(`SELECT COUNT(*)::int AS n FROM users u ${where}`, params)) as Array<{
            n: number;
        }>;
        const rows = (await this.dataSource.query(
            `${SELECT} ${where} ORDER BY u.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, pageSize, (page - 1) * pageSize],
        )) as UserRow[];
        return { items: rows.map(toItem), total: n, page, pageSize };
    }

    async get(id: string): Promise<AdminUserDetailDto> {
        const [row] = (await this.dataSource.query(`${SELECT} WHERE u.id = $1`, [id])) as UserRow[];
        if (!row) throw new NotFoundException('Користувача не знайдено');
        const [extra] = (await this.dataSource.query(
            `SELECT u.city,
                    (SELECT COUNT(*)::int FROM pets p WHERE p.owner_id = u.id) AS "petsCount",
                    (SELECT COUNT(*)::int FROM bookings b WHERE b.owner_id = u.id) AS "asOwner",
                    (SELECT COUNT(*)::int FROM bookings b WHERE b.caretaker_id = u.id) AS "asCaretaker",
                    (u.role IS NULL AND u.platform_role IS NOT NULL AND u.password_hash = '') AS "invitePending"
               FROM users u WHERE u.id = $1`,
            [id],
        )) as Array<{ city: string | null; petsCount: number; asOwner: number; asCaretaker: number; invitePending: boolean }>;
        const devices = (await this.dataSource.query(
            `SELECT id, name, type, external_id AS "externalId", is_active AS "isActive"
               FROM devices WHERE user_id = $1 ORDER BY created_at`,
            [id],
        )) as Array<{ id: string; name: string; type: DeviceType; externalId: string; isActive: boolean }>;
        return {
            ...toItem(row),
            city: extra.city,
            petsCount: extra.petsCount,
            bookingsAsOwner: extra.asOwner,
            bookingsAsCaretaker: extra.asCaretaker,
            invitePending: extra.invitePending,
            devices: devices.map((d) => ({
                id: d.id,
                name: d.name,
                type: d.type,
                externalIdMasked: maskId(d.externalId),
                isActive: d.isActive,
            })),
        };
    }
}

function toItem(r: UserRow): AdminUserListItemDto {
    return {
        id: r.id,
        email: r.email,
        firstName: r.firstName,
        lastName: r.lastName,
        role: r.role,
        platformRole: r.role === null ? r.platformRole : null,
        isCaretaker: r.isCaretaker,
        createdAt: new Date(r.createdAt).toISOString(),
        devicesCount: r.devicesCount,
        bookingsCount: r.bookingsCount,
    };
}
