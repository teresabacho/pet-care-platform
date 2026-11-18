/**
 * Devices CLI: register GPS devices and import raw research positions.
 *
 *   pnpm devices list
 *   pnpm devices add --email <user> --type TRACKER|PHONE --protocol tlt2h|osmand \
 *                    --external-id <IMEI or identifier> --name mt710_dog [--model "Mictrack MT710"] [--pet <pet name>]
 *   pnpm devices import-api [--days 2 | --from 2026-11-10 --to 2026-11-11] [--device mt710_dog]
 *   pnpm devices import-files <file.csv|file.xlsx|folder>... [--device mt710_dog] [--tz Europe/Warsaw]
 *   pnpm devices import-toilets <notes.txt> --device mt710_dog [--tz Europe/Warsaw] [--window 300]
 *   pnpm devices pull-vps --ssh root@<vps> [--key ~/.ssh/hetzner_thesis] [--days 2 | --from 2026-11-10]
 *   pnpm devices command --device mt710_dog --type START_WALK|STOP_WALK|WALK_60_MIN|CUSTOM [--text "RCONF,1"]
 *   pnpm devices status [--device mt710_dog]
 *
 * Platform administration ([K2]; on the server: docker compose exec api node dist/scripts/devices-cli.js …):
 *   (staff accounts: pnpm admin invite … — see src/scripts/admin-cli.ts; `promote` is gone since [L])
 *   pnpm devices models
 *   pnpm devices model-add --name "Mictrack MT710" --type TRACKER --protocol tlt2h
 *   pnpm devices free-add --model "Mictrack MT710" --external-id <IMEI> [--name …]   (prints the box code once)
 *   pnpm devices claim-code --device <name>                                          (new code for a free device)
 *   pnpm devices transfer --device <name> --email <new owner> [--pet <pet name>] [--keep-history]
 *
 * Demo ([I]): pnpm devices demo-walk --device <demo device> [--from <ISO>]   (synthetic Lviv walk + «туалет» notes)
 *
 * Output contains counts and times only, never coordinates or full device identifiers.
 */
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule, getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { parseArgs } from 'util';
import { readdir, stat } from 'fs/promises';
import { spawn } from 'child_process';
import { homedir } from 'os';
import { join, extname, basename, resolve } from 'path';
import { DeviceCommandType, DeviceProtocol, DeviceType, PositionSource } from '@pet-care/shared';
import { buildTypeOrmOptions } from '../config/typeorm.config';
import { DevicesModule } from '../modules/devices/devices.module';
import { DevicesService } from '../modules/devices/devices.service';
import { DeviceImportService, PositionImportResult } from '../modules/devices/import/device-import.service';
import { DevicePositionsRepository } from '../modules/devices/device-positions.repository';
import { DEFAULT_IMPORT_MATCH_WINDOW_SECONDS, ToiletEventsService } from '../modules/devices/toilet-events.service';
import { buildDemoWalk } from '../modules/devices/analysis/demo-walk';
import { WalkAnalysisService } from '../modules/devices/analysis/walk-analysis.service';
import { DeviceAccessService } from '../modules/devices/access/device-access.service';
import { User } from '../modules/auth/entities/user.entity';
import { Pet } from '../modules/pets/entities/pet.entity';
import { DEFAULT_EXPORT_TIME_ZONE, wallTimeToUtc } from '../modules/devices/import/zoned-time';
import { receiverExportCommand } from '../modules/devices/import/vps-export';
import { DeviceCommandsService } from '../modules/devices/control/device-commands.service';
import { DeviceStatusService } from '../modules/devices/control/device-status.service';
import { DeviceCatalogService } from '../modules/devices/catalog/device-catalog.service';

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
  pnpm devices import-toilets <notes file> --device <name> [--tz Europe/Warsaw] [--window 300]
  pnpm devices pull-vps --ssh <user@vps> [--key <ssh key>] [--days N | --from YYYY-MM-DD]
  pnpm devices command --device <name> --type START_WALK|STOP_WALK|WALK_60_MIN|CUSTOM [--text <custom command>]
  pnpm devices status [--device <name>]
  pnpm devices models
  pnpm devices model-add --name <model name> --type TRACKER|PHONE --protocol tlt2h|osmand
  pnpm devices free-add --model <model name> --external-id <id> [--name <name>]
  pnpm devices claim-code --device <name>
  pnpm devices transfer --device <name> --email <new owner email> [--pet <pet name>] [--keep-history]
  pnpm devices demo-walk --device <demo device name> [--from <ISO time>]   (synthetic walk in Lviv; refuses devices with real data)
  pnpm devices walk-stops --device <name> --from <ISO> --to <ISO>          (stops/toilets as on the map; counts and times only)`;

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
            ssh: { type: 'string' },
            key: { type: 'string' },
            text: { type: 'string' },
            'keep-history': { type: 'boolean' },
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
                // Admin path: the CLI may register a tracker directly (research devices).
                const device = await app.get(DevicesService).create(user.id, {
                    type: type.toUpperCase() as DeviceType,
                    protocol: protocol.toLowerCase() as DeviceProtocol,
                    name,
                    externalId,
                    model: values.model,
                    petId,
                }, { allowTracker: true });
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
            case 'pull-vps': {
                // OI-069: our server's RECEIVER points → local DB, over the existing SSH key (no new secrets).
                if (!values.ssh) throw new Error(USAGE);
                const since = values.from
                    ? parseDay(values.from, false)
                    : new Date(Date.now() - Number(values.days ?? '2') * 24 * 3600 * 1000);
                const key = (values.key ?? process.env.SSH_KEY ?? '~/.ssh/hetzner_thesis').replace(/^~(?=\/)/, homedir());
                console.log(`VPS receiver points since ${since.toISOString()}`);
                const csv = await runSsh(values.ssh, key, receiverExportCommand(since));
                const r = await importer.importReceiverExport(csv);
                for (const res of r.results) printPositionResult(res, 'vps');
                for (const u of r.unknown) {
                    console.log(`vps: device ${u.device} is not registered locally, ${u.rows} rows skipped (pnpm devices add …)`);
                }
                if (!r.results.length && !r.unknown.length) console.log('vps: no receiver points in this period');
                if (r.unreadable) console.log(`vps: ${r.unreadable} unreadable rows skipped`);
                break;
            }
            case 'command': {
                // Admin path on the server: queued in the DB; the API process sends it when the device next reports.
                const type = values.type?.toUpperCase() as DeviceCommandType | undefined;
                if (!values.device || !type || !Object.values(DeviceCommandType).includes(type)) throw new Error(USAGE);
                const [device] = await importer.resolveDevices(values.device);
                const c = await app.get(DeviceCommandsService).enqueue(device, type, values.text, null);
                console.log(
                    `${device.name}: ${c.type} "${c.text}" queued (${c.status}); ` +
                        'the running API sends it when the device next connects',
                );
                break;
            }
            case 'status': {
                const statusService = app.get(DeviceStatusService);
                for (const d of await importer.resolveDevices(values.device)) {
                    // The CLI has no receiver: "connected" is always false here; "online" uses the last message time.
                    const s = await statusService.getStatus(d);
                    const cmd = s.lastCommand;
                    console.log(
                        `${d.name}: online=${s.online} last-message=${s.lastMessageAt ?? '-'} last-fix=${s.lastFixAt ?? '-'} ` +
                            `battery=${s.batteryLevel ?? '-'}% ${s.batteryVoltage ?? '-'}V waiting-for-gps=${s.waitingForGps}` +
                            (cmd ? ` last-command=${cmd.type}:${cmd.status}${cmd.acknowledgedAt ? ':acknowledged' : ''}` : ''),
                    );
                }
                break;
            }
            case 'promote': {
                // Removed in [L]: staff is a separate account created by invite.
                throw new Error(
                    'promote is gone: staff accounts are created with "pnpm admin invite --email …" ' +
                        '(server: docker compose exec api node dist/scripts/admin-cli.js invite …); ' +
                        'to clear an old platform role use "admin demote --email …".',
                );
            }
            case 'models': {
                const models = await app.get(DeviceCatalogService).listModels(true);
                if (!models.length) console.log('Catalog is empty. Use: pnpm devices model-add …');
                for (const m of models) {
                    console.log(`${m.name}  ${m.type}/${m.protocol}  id=${m.id}${m.isActive ? '' : '  (not supported)'}`);
                }
                break;
            }
            case 'model-add': {
                const { name, type, protocol } = values;
                if (!name || !type || !protocol) throw new Error(USAGE);
                const m = await app.get(DeviceCatalogService).createModel({
                    name,
                    type: type.toUpperCase() as DeviceType,
                    protocol: protocol.toLowerCase() as DeviceProtocol,
                });
                console.log(`Model added: ${m.name} (${m.type}/${m.protocol}) id=${m.id}`);
                break;
            }
            case 'free-add': {
                const externalId = values['external-id'];
                if (!values.model || !externalId) throw new Error(USAGE);
                const catalog = app.get(DeviceCatalogService);
                const model = await catalog.findModelByName(values.model);
                if (!model) throw new Error(`No model "${values.model}" in the catalog (pnpm devices models)`);
                const { device, claimCode } = await catalog.createFreeDevice({
                    modelId: model.id,
                    externalId,
                    name: values.name,
                });
                console.log(`Free device ${device.name} external=${mask(device.externalId)} id=${device.id}`);
                console.log(`Claim code (print on the box / QR; shown only now): ${claimCode}`);
                break;
            }
            case 'claim-code': {
                if (!values.device) throw new Error(USAGE);
                const [device] = await importer.resolveDevices(values.device);
                const r = await app.get(DeviceCatalogService).regenerateClaimCode(device.id);
                console.log(`${device.name}: new claim code (the old one no longer works): ${r.claimCode}`);
                break;
            }
            case 'transfer': {
                // OI-068: research devices registered on the service account → the user's real account.
                if (!values.device || !values.email) throw new Error(USAGE);
                const [device] = await importer.resolveDevices(values.device);
                let petId: string | null = null;
                if (values.pet) {
                    const user = await app.get<Repository<User>>(getRepositoryToken(User)).findOne({ where: { email: values.email } });
                    if (!user) throw new Error(`No user with email ${values.email}`);
                    const pet = await app
                        .get<Repository<Pet>>(getRepositoryToken(Pet))
                        .findOne({ where: { ownerId: user.id, name: values.pet } });
                    if (!pet) throw new Error(`This user has no pet named "${values.pet}"`);
                    petId = pet.id;
                }
                const moved = await app.get(DeviceCatalogService).transfer(device.id, values.email, {
                    keepHistory: values['keep-history'] === true,
                    petId,
                });
                console.log(
                    `${moved.name} → ${values.email}` +
                        (values['keep-history'] ? ' (earlier positions stay visible)' : ' (new owner sees positions from now on)'),
                );
                break;
            }
            case 'walk-stops': {
                // [I]: the map's analysis as the device owner sees it — counts and times only, never coordinates.
                if (!values.device || !values.from || !values.to) throw new Error(USAGE);
                const [device] = await importer.resolveDevices(values.device);
                if (!device.userId) throw new Error(`${device.name} has no owner`);
                const owner = await app.get<Repository<User>>(getRepositoryToken(User)).findOne({ where: { id: device.userId } });
                if (!owner) throw new Error(`${device.name}: owner not found`);
                const actor = { id: owner.id, role: owner.role, platformRole: owner.platformRole ?? null };
                const access = await app.get(DeviceAccessService).evaluate(actor, device);
                if (!access) throw new Error('no access');
                const a = await app.get(WalkAnalysisService).analyse(access, actor, new Date(values.from), new Date(values.to));
                console.log(
                    `walk-stops: device=${device.name} fixes=${a.totalPoints} removed-by-speed=${a.removedBySpeed} ` +
                        `interval=${a.params.intervalS}s min-points=${a.params.minPoints} stops=${a.stops.length} ` +
                        `with-toilet=${a.stops.filter((s) => s.toiletIds.length).length} toilets=${a.toilets.length} ` +
                        `toilets-in-stops=${a.toilets.filter((t) => t.stopIndex !== null).length} ` +
                        `privacy=${a.privacy.applied ? `on(${a.privacy.radiusM} m)` : 'off'} hidden[points=${a.privacy.hiddenPoints} ` +
                        `stops=${a.privacy.hiddenStops} toilets=${a.privacy.hiddenToilets}]`,
                );
                for (const s of a.stops) {
                    console.log(`  stop ${localTime(s.startTime)} ${Math.round(s.durationS)} s${s.toiletIds.length ? ' toilet' : ''}`);
                }
                break;
            }
            case 'demo-walk': {
                // [I]: a synthetic walk in a Lviv park (+ «туалет» notes) for a privacy-safe demo.
                if (!values.device) throw new Error(USAGE);
                const [device] = await importer.resolveDevices(values.device);
                const [{ n: realRows }] = (await app
                    .get(DataSource)
                    .query(`SELECT COUNT(*)::int AS n FROM device_positions WHERE device_id = $1 AND source <> $2`, [
                        device.id,
                        PositionSource.DEMO,
                    ])) as Array<{ n: number }>;
                if (realRows > 0) {
                    throw new Error(`${device.name} has ${realRows} real positions; demo walks go to a separate demo device only`);
                }
                const probe = buildDemoWalk(new Date(0));
                const durationMs = probe.positions[probe.positions.length - 1].fixTime.getTime();
                const start = values.from ? new Date(values.from) : new Date(Date.now() - durationMs - 60_000);
                if (Number.isNaN(start.getTime())) throw new Error(`Bad --from: ${values.from}`);
                const walk = buildDemoWalk(start);
                const inserted = await app.get(DevicePositionsRepository).insertMany(device.id, PositionSource.DEMO, walk.positions);
                const toilets = await app.get(ToiletEventsService).importNotes(
                    device.id,
                    walk.toilets.map((occurredAt, i) => ({ occurredAt, note: 'туалет (демо)', line: i + 1 })),
                    DEFAULT_IMPORT_MATCH_WINDOW_SECONDS,
                );
                console.log(
                    `demo walk: device=${device.name} ${walk.positions[0].fixTime.toISOString()} … ` +
                        `${walk.positions[walk.positions.length - 1].fixTime.toISOString()} fixes=${walk.positions.length} ` +
                        `inserted=${inserted} stops=${walk.stops.length} toilets=${toilets.inserted + toilets.updated}`,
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

/** Run one command over SSH (BatchMode: never prompts) and return its stdout. stderr goes to ours. */
function runSsh(target: string, key: string, remoteCommand: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const child = spawn('ssh', ['-i', key, '-o', 'BatchMode=yes', target, remoteCommand], {
            stdio: ['ignore', 'pipe', 'inherit'],
        });
        const chunks: Buffer[] = [];
        child.stdout.on('data', (c: Buffer) => chunks.push(c));
        child.on('error', reject);
        child.on('close', (code) =>
            code === 0 ? resolve(Buffer.concat(chunks).toString('utf8')) : reject(new Error(`ssh exited with code ${code}`)),
        );
    });
}

main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
