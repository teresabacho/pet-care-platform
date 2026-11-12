import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import * as bcrypt from 'bcrypt';
import { PlatformRole, StaffAccountDto, StaffInviteInfoDto } from '@pet-care/shared';
import { User } from '../auth/entities/user.entity';
import { Session } from '../auth/entities/session.entity';
import { isMemberAccount, isStaffAccount } from '../auth/account';
import { StaffInvite } from './entities/staff-invite.entity';

const DEFAULT_INVITE_TTL_HOURS = 24;
const INVALID_LINK = 'Посилання-запрошення недійсне, уже використане або застаріле';

export interface CreatedInvite {
    email: string;
    platformRole: PlatformRole;
    // Full one-time link. Shown once to whoever runs the CLI; never logged, never stored.
    link: string;
    expiresAt: Date;
}

export type StaffStatus = 'pending' | 'active' | 'removed';

export interface StaffListItem {
    email: string;
    platformRole: PlatformRole | null;
    status: StaffStatus;
    createdAt: Date;
}

export function hashInviteToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Staff accounts ([L]): created only by an invite from the admin CLI, which the platform owner
 * runs in her own terminal. The invitee sets the password on /admin/invite/<token>, so no
 * password ever passes through anyone else. A pending account has an empty password hash and
 * cannot sign in.
 */
@Injectable()
export class StaffAccountsService {
    constructor(
        @InjectRepository(User) private readonly users: Repository<User>,
        @InjectRepository(StaffInvite) private readonly invites: Repository<StaffInvite>,
        @InjectRepository(Session) private readonly sessions: Repository<Session>,
        private readonly dataSource: DataSource,
        private readonly config: ConfigService,
    ) {}

    /**
     * New staff account + invite. A member e-mail is refused: staff is a separate account, so the
     * person uses another address. A removed staff account is re-activated with a new invite.
     */
    async invite(email: string, role: PlatformRole, baseUrl?: string, now = new Date()): Promise<CreatedInvite> {
        const normalized = email.trim().toLowerCase();
        let user = await this.findByEmail(normalized);
        if (user && isMemberAccount(user)) {
            throw new BadRequestException(
                `${normalized} is a member (owner / caretaker) account. Staff is a separate account: use another e-mail.`,
            );
        }
        if (user && isStaffAccount(user)) {
            throw new BadRequestException(`${normalized} is already staff. Use "reinvite" for a new link.`);
        }
        if (user) {
            await this.users.update(user.id, { platformRole: role, passwordHash: '' });
            user = { ...user, platformRole: role, passwordHash: '' };
        } else {
            user = await this.users.save(
                this.users.create({ email: normalized, role: null, platformRole: role, passwordHash: '' }),
            );
        }
        return this.issue(user, role, baseUrl, now);
    }

    /** New link for a staff account (old links stop working). Also a password reset for an active one. */
    async reinvite(email: string, baseUrl?: string, now = new Date()): Promise<CreatedInvite> {
        const user = await this.requireStaff(email);
        return this.issue(user, user.platformRole as PlatformRole, baseUrl, now);
    }

    /** Open links of the account stop working. Returns how many were revoked. */
    async revokeInvites(email: string, now = new Date()): Promise<number> {
        const user = await this.findByEmail(email.trim().toLowerCase());
        if (!user) throw new NotFoundException(`No account with e-mail ${email}`);
        const res = await this.invites.update(
            { userId: user.id, usedAt: IsNull(), revokedAt: IsNull() },
            { revokedAt: now },
        );
        return res.affected ?? 0;
    }

    /**
     * Staff account → removed (no sign-in anywhere; devices stay, sessions and links end).
     * Legacy member with a platform role (old `devices promote`) → plain member.
     */
    async demote(email: string, now = new Date()): Promise<{ result: 'staff-removed' | 'member-cleared'; devices: number }> {
        const user = await this.findByEmail(email.trim().toLowerCase());
        if (!user) throw new NotFoundException(`No account with e-mail ${email}`);
        const [{ n: devices }] = (await this.dataSource.query(
            'SELECT COUNT(*)::int AS n FROM devices WHERE user_id = $1',
            [user.id],
        )) as Array<{ n: number }>;
        if (isMemberAccount(user)) {
            if (user.platformRole === null) throw new BadRequestException(`${email} has no platform role`);
            await this.users.update(user.id, { platformRole: null });
            return { result: 'member-cleared', devices };
        }
        if (!isStaffAccount(user)) throw new BadRequestException(`${email} is already removed`);
        await this.dataSource.transaction(async (m) => {
            await m.update(User, user.id, { platformRole: null, passwordHash: '' });
            await m.update(StaffInvite, { userId: user.id, usedAt: IsNull(), revokedAt: IsNull() }, { revokedAt: now });
            await m.delete(Session, { userId: user.id });
        });
        return { result: 'staff-removed', devices };
    }

    async list(): Promise<StaffListItem[]> {
        const rows = await this.users
            .createQueryBuilder('u')
            .where('u.role IS NULL OR u.platform_role IS NOT NULL')
            .orderBy('u.created_at', 'ASC')
            .getMany();
        return rows.map((u) => ({
            email: u.email,
            platformRole: u.platformRole,
            status: isStaffAccount(u) ? (u.passwordHash ? 'active' : 'pending') : isMemberAccount(u) ? 'active' : 'removed',
            createdAt: u.createdAt,
        }));
    }

    /** What the invite page shows. Wrong, used, revoked and expired links all give the same 404. */
    async inviteInfo(token: string, now = new Date()): Promise<StaffInviteInfoDto> {
        const invite = await this.invites.findOne({ where: { tokenHash: hashInviteToken(token) }, relations: ['user'] });
        if (!invite || invite.usedAt || invite.revokedAt || invite.expiresAt <= now || !isStaffAccount(invite.user)) {
            throw new NotFoundException(INVALID_LINK);
        }
        return {
            email: invite.user.email,
            platformRole: invite.user.platformRole as PlatformRole,
            expiresAt: invite.expiresAt.toISOString(),
        };
    }

    /**
     * Sets the password and uses the link up. The conditional UPDATE makes the link single-use
     * even under two simultaneous requests. Other open links and old sessions of the account end.
     */
    async accept(token: string, password: string, now = new Date()): Promise<User> {
        const hash = await bcrypt.hash(password, 10);
        return this.dataSource.transaction(async (m) => {
            const rows = (await m.query(
                `UPDATE staff_invites SET used_at = $2
                  WHERE token_hash = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > $2
                  RETURNING user_id`,
                [hashInviteToken(token), now],
            )) as [Array<{ user_id: string }>, number];
            const userId = rows[0]?.[0]?.user_id;
            if (!userId) throw new NotFoundException(INVALID_LINK);
            const user = await m.findOne(User, { where: { id: userId } });
            if (!user || !isStaffAccount(user)) throw new NotFoundException(INVALID_LINK);
            await m.update(User, user.id, { passwordHash: hash });
            await m.update(StaffInvite, { userId: user.id, usedAt: IsNull(), revokedAt: IsNull() }, { revokedAt: now });
            await m.delete(Session, { userId: user.id });
            return { ...user, passwordHash: hash };
        });
    }

    toDto(u: User): StaffAccountDto {
        return {
            id: u.id,
            email: u.email,
            platformRole: u.platformRole as PlatformRole,
            firstName: u.firstName ?? null,
            lastName: u.lastName ?? null,
            createdAt: u.createdAt.toISOString(),
        };
    }

    private async issue(user: User, role: PlatformRole, baseUrl: string | undefined, now: Date): Promise<CreatedInvite> {
        const token = randomBytes(32).toString('base64url');
        const ttlHours = Number(this.config.get<string>('STAFF_INVITE_TTL_HOURS', String(DEFAULT_INVITE_TTL_HOURS)));
        const expiresAt = new Date(
            now.getTime() + (Number.isFinite(ttlHours) && ttlHours > 0 ? ttlHours : DEFAULT_INVITE_TTL_HOURS) * 3600_000,
        );
        await this.dataSource.transaction(async (m) => {
            // Only the newest link works.
            await m.update(StaffInvite, { userId: user.id, usedAt: IsNull(), revokedAt: IsNull() }, { revokedAt: now });
            await m.insert(StaffInvite, { userId: user.id, tokenHash: hashInviteToken(token), expiresAt });
        });
        const base = (baseUrl || this.config.get<string>('FRONTEND_URL') || 'http://localhost:5173').replace(/\/+$/, '');
        return { email: user.email, platformRole: role, link: `${base}/admin/invite/${token}`, expiresAt };
    }

    private async requireStaff(email: string): Promise<User> {
        const user = await this.findByEmail(email.trim().toLowerCase());
        if (!user) throw new NotFoundException(`No account with e-mail ${email}`);
        if (!isStaffAccount(user)) throw new BadRequestException(`${email} is not a staff account`);
        return user;
    }

    private findByEmail(email: string): Promise<User | null> {
        // Sign-up keeps the e-mail as typed; compare case-insensitively.
        return this.users.createQueryBuilder('u').where('LOWER(u.email) = :email', { email }).getOne();
    }
}
