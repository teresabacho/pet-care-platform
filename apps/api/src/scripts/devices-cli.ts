/**
 * Devices CLI: register GPS devices and import raw research positions.
 *
 *   pnpm devices list
 *   pnpm devices add --email <user> --type TRACKER|PHONE --protocol tlt2h|osmand \
 *                    --external-id <IMEI or identifier> --name mt710_dog [--model "Mictrack MT710"] [--pet <pet name>]
 *   pnpm devices import-api [--days 2 | --from 2026-11-10 --to 2026-11-11] [--device mt710_dog]
 *   pnpm devices import-files <file.csv|file.xlsx|folder>... [--device mt710_dog] [--tz Europe/Warsaw]
 *   pnpm devices import-toilets <notes.txt> --device mt710_dog [--tz Europe/Warsaw] [--window 300]
 *
 * Output contains counts and times only, never coordinates or full device identifiers.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { parseArgs } from 'util';
import { readdir, stat } from 'fs/promises';
import { join, extname, basename, resolve } from 'path';
import { DeviceProtocol, DeviceType } from '@pet-care/shared';
import { buildTypeOrmOptions } from '../config/typeorm.config';
import { DevicesModule } from '../modules/devices/devices.module';
import { DevicesService } from '../modules/devices/devices.service';
import { DeviceImportService, PositionImportResult } from '../modules/devices/import/device-import.service';
import { DevicePositionsRepository } from '../modules/devices/device-positions.repository';
import { DEFAULT_IMPORT_MATCH_WINDOW_SECONDS } from '../modules/devices/toilet-events.service';
import { User } from '../modules/auth/entities/user.entity';
import { Pet } from '../modules/pets/entities/pet.entity';
import { DEFAULT_EXPORT_TIME_ZONE, wallTimeToUtc } from '../modules/devices/import/zoned-time';

@Module({
    imports: [
        ConfigModule.forRoot({ isGlobal: true, envFilePath: '../../.env' }),
        TypeOrmModule.forRootAsync({ inject: [ConfigService], useFactory: buildTypeOrmOptions }),
        TypeOrmModule.forFeature([User, Pet]),
        DevicesModule,
    ],
})
class DevicesCliModule {}

const USAGE = `Usage:
  pnpm devices list
  pnpm devices add --email <user email> --type TRACKER|PHONE --protocol tlt2h|osmand --external-id <id> --name <name> [--model <model>] [--pet <pet name>]
  pnpm devices import-api [--days N | --from YYYY-MM-DD [--to YYYY-MM-DD]] [--device <name>]
  pnpm devices import-files <file or folder>... [--device <name>] [--tz Europe/Warsaw]
  pnpm devices import-toilets <notes file> --device <name> [--tz Europe/Warsaw] [--window 300]`;

function mask(id: string): string {
    return id.length <= 4 ? '****' : `…${id.slice(-4)}`;
}

function printPositionResult(r: PositionImportResult, label: string): void {
    const c = r.cleaning;
    console.log(
        `${label}: device=${r.device} rows=${c.input + r.unreadableRows} kept=${c.kept} ` +
            `inserted=${r.inserted} already-stored=${r.alreadyStored} ` +
            `skipped[no-fix=${c.noFix} bad-time=${c.badTime} duplicate-fix-time=${c.duplicateFixTime} unreadable=${r.unreadableRows}]` +
            (r.firstFix ? ` range=${r.firstFix} … ${r.lastFix}` : ''),
    );
    for (const w of r.waitingForFix) {
        const mins = Math.round((Date.parse(w.to) - Date.parse(w.from)) / 60_000);
        console.log(
            `  waiting-for-gps: ${localTime(w.from)}–${localTime(w.to)} (${mins} min, ${w.rows} rows, ` +
                `repeated old fix ${localTime(w.staleFix)}) [Europe/Warsaw]`,
        );
    }
}

function localTime(iso: string): string {
    return new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Warsaw',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
    }).format(new Date(iso));
}

function parseDay(s: string, endOfDay: boolean): Date {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (m) {
        const d = { year: +m[1], month: +m[2], day: +m[3], hour: 0, minute: 0 };
        const start = wallTimeToUtc(d, DEFAULT_EXPORT_TIME_ZONE);
        return endOfDay ? new Date(start.getTime() + 24 * 3600 * 1000) : start;
    }
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`Bad date: ${s}`);
    return d;
}

async function expandFiles(paths: string[]): Promise<string[]> {
    const out: string[] = [];
    // `pnpm devices` runs inside apps/api; resolve paths against where the user typed the command.
    const base = process.env.INIT_CWD ?? process.cwd();
    for (const p of paths.map((x) => resolve(base, x))) {
        if ((await stat(p)).isDirectory()) {
            const names = (await readdir(p)).filter((n) => ['.csv', '.xlsx'].includes(extname(n).toLowerCase()));
            out.push(...names.sort().map((n) => join(p, n)));
        } else out.push(p);
    }
    return out;
}

async function main(): Promise<void> {
    const [command, ...rest] = process.argv.slice(2);
    const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
            email: { type: 'string' },
            type: { type: 'string' },
            protocol: { type: 'string' },
            'external-id': { type: 'string' },
            name: { type: 'string' },
            model: { type: 'string' },
            pet: { type: 'string' },
            device: { type: 'string' },
            days: { type: 'string' },
            from: { type: 'string' },
            to: { type: 'string' },
            tz: { type: 'string' },
            window: { type: 'string' },
        },
    });
    if (!command || command === 'help' || command === '--help') {
        console.log(USAGE);
        return;
    }

    const app = await NestFactory.createApplicationContext(DevicesCliModule, { logger: ['error', 'warn'] });
    try {
        const importer = app.get(DeviceImportService);
        switch (command) {
            case 'list': {
                const positions = app.get(DevicePositionsRepository);
                const devices = await importer.resolveDevices();
                if (!devices.length) console.log('No devices registered yet. Use: pnpm devices add …');
                for (const d of devices) {
                    const n = await positions.countForDevice(d.id);
                    const last = await positions.latestFixTime(d.id);
                    console.log(
                        `${d.name}  ${d.type}/${d.protocol}  id=${d.id}  external=${mask(d.externalId)}  ` +
                            `positions=${n}${last ? `  last-fix=${new Date(last).toISOString()}` : ''}`,
                    );
                }
                break;
            }
            case 'add': {
                const { email, type, protocol, name } = values;
                const externalId = values['external-id'];
                if (!email || !type || !protocol || !name || !externalId) throw new Error(USAGE);
                const user = await app.get<Repository<User>>(getRepositoryToken(User)).findOne({ where: { email } });
                if (!user) throw new Error(`No user with email ${email}`);
                let petId: string | undefined;
                if (values.pet) {
                    const pet = await app
                        .get<Repository<Pet>>(getRepositoryToken(Pet))
                        .findOne({ where: { ownerId: user.id, name: values.pet } });
                    if (!pet) throw new Error(`This user has no pet named "${values.pet}"`);
                    petId = pet.id;
                }
                const device = await app.get(DevicesService).create(user.id, {
                    type: type.toUpperCase() as DeviceType,
                    protocol: protocol.toLowerCase() as DeviceProtocol,
                    name,
                    externalId,
                    model: values.model,
                    petId,
                });
                console.log(`Registered ${device.name} (${device.type}/${device.protocol}) id=${device.id}`);
                break;
            }
            case 'import-api': {
                const to = values.to ? parseDay(values.to, true) : new Date();
                const from = values.from
                    ? parseDay(values.from, false)
                    : new Date(to.getTime() - Number(values.days ?? '1') * 24 * 3600 * 1000);
                const devices = await importer.resolveDevices(values.device);
                if (!devices.length) throw new Error('No active devices registered. Use: pnpm devices add …');
                console.log(`Traccar API import ${from.toISOString()} … ${to.toISOString()}`);
                for (const d of devices) printPositionResult(await importer.importFromApi(d, from, to), 'api');
                break;
            }
            case 'import-files': {
                if (!positionals.length) throw new Error(USAGE);
                // Traccar CSV/XLSX exports carry the account's local wall clock without an offset.
                const tz = values.tz ?? DEFAULT_EXPORT_TIME_ZONE;
                for (const file of await expandFiles(positionals)) {
                    printPositionResult(await importer.importFromFile(file, tz, values.device), basename(file));
                }
                break;
            }
            case 'import-toilets': {
                if (positionals.length !== 1 || !values.device) throw new Error(USAGE);
                const r = await importer.importToiletNotes(
                    resolve(process.env.INIT_CWD ?? process.cwd(), positionals[0]),
                    values.device,
                    values.tz ?? DEFAULT_EXPORT_TIME_ZONE,
                    Number(values.window ?? DEFAULT_IMPORT_MATCH_WINDOW_SECONDS),
                );
                console.log(
                    `toilets: device=${r.device} notes=${r.notes} inserted=${r.inserted} updated=${r.updated} ` +
                        `with-position=${r.matched} without-position=${r.unmatched}` +
                        (r.undatedLines.length ? ` lines-without-date=${r.undatedLines.join(',')}` : ''),
                );
                break;
            }
            default:
                throw new Error(`Unknown command "${command}"\n${USAGE}`);
        }
    } finally {
        await app.close();
    }
}

main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
