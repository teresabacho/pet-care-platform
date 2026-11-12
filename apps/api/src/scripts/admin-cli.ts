/**
 * Staff accounts CLI ([L]). Run by the platform owner in her own terminal — the invite link is
 * printed only here (stdout), never logged or stored; the invitee sets the password on that page.
 *
 *   pnpm admin invite   --email <e-mail> [--role ADMIN|SUPPORT] [--url https://pawmate.duckdns.org]
 *   pnpm admin reinvite --email <e-mail> [--url …]     new link (old ones stop working; also a password reset)
 *   pnpm admin revoke   --email <e-mail>               open links stop working
 *   pnpm admin demote   --email <e-mail>               staff → removed (no sign-in); old owner+ADMIN → plain owner
 *   pnpm admin list
 *
 * On the server: docker compose exec api node dist/scripts/admin-cli.js invite --email …
 * (the link base is FRONTEND_URL from host.conf unless --url is given).
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { parseArgs } from 'util';
import { PlatformRole } from '@pet-care/shared';
import { buildTypeOrmOptions } from '../config/typeorm.config';
import { User } from '../modules/auth/entities/user.entity';
import { Session } from '../modules/auth/entities/session.entity';
import { StaffInvite } from '../modules/admin/entities/staff-invite.entity';
import { StaffAccountsService } from '../modules/admin/staff-accounts.service';

@Module({
    imports: [
        ConfigModule.forRoot({ isGlobal: true, envFilePath: '../../.env' }),
        TypeOrmModule.forRootAsync({ inject: [ConfigService], useFactory: buildTypeOrmOptions }),
        TypeOrmModule.forFeature([User, Session, StaffInvite]),
    ],
    providers: [StaffAccountsService],
})
class AdminCliModule {}

const USAGE = `Usage:
  pnpm admin invite   --email <e-mail> [--role ADMIN|SUPPORT] [--url <site address>]
  pnpm admin reinvite --email <e-mail> [--url <site address>]
  pnpm admin revoke   --email <e-mail>
  pnpm admin demote   --email <e-mail>
  pnpm admin list`;

function printInvite(r: { email: string; platformRole: string; link: string; expiresAt: Date }): void {
    console.log(`Invite for ${r.email} (${r.platformRole}), valid until ${r.expiresAt.toISOString()}:`);
    console.log('');
    console.log(`  ${r.link}`);
    console.log('');
    console.log('Посилання одноразове: відкрийте його самі або передайте адміністратору особисто.');
    console.log('Не надсилайте його в чати з ботами чи публічні місця.');
}

async function main(): Promise<void> {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            email: { type: 'string' },
            role: { type: 'string' },
            url: { type: 'string' },
        },
    });
    const command = positionals[0];
    if (!command || command === 'help' || command === '--help') {
        console.log(USAGE);
        return;
    }
    const needEmail = (): string => {
        if (!values.email) throw new Error(USAGE);
        return values.email;
    };

    const app = await NestFactory.createApplicationContext(AdminCliModule, { logger: ['error', 'warn'] });
    try {
        const staff = app.get(StaffAccountsService);
        switch (command) {
            case 'invite': {
                const role = (values.role ?? 'ADMIN').toUpperCase();
                if (role !== PlatformRole.ADMIN && role !== PlatformRole.SUPPORT) throw new Error(USAGE);
                printInvite(await staff.invite(needEmail(), role, values.url));
                break;
            }
            case 'reinvite':
                printInvite(await staff.reinvite(needEmail(), values.url));
                break;
            case 'revoke': {
                const n = await staff.revokeInvites(needEmail());
                console.log(`${values.email}: ${n} open invite link(s) revoked`);
                break;
            }
            case 'demote': {
                const r = await staff.demote(needEmail());
                console.log(
                    r.result === 'member-cleared'
                        ? `${values.email}: platform role removed — a plain member account now`
                        : `${values.email}: staff account removed (cannot sign in; devices kept: ${r.devices})`,
                );
                break;
            }
            case 'list': {
                const rows = await staff.list();
                if (!rows.length) console.log('No staff accounts.');
                for (const r of rows) {
                    console.log(`${r.email}  ${r.platformRole ?? '-'}  ${r.status}  since ${r.createdAt.toISOString().slice(0, 10)}`);
                }
                break;
            }
            default:
                throw new Error(USAGE);
        }
    } finally {
        await app.close();
    }
}

main().catch((err: Error) => {
    const msg = (err as { response?: { message?: string } }).response?.message ?? err.message;
    console.error(msg);
    process.exit(1);
});
