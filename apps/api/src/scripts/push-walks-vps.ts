/**
 * Push a tracker's real past walks to the server as a backdated booking (see push-walks/push-walks.ts).
 *
 *   pnpm push-walks-vps --plan tools/walks-analysis/local/vps-push.json --check     # everything, then ROLLBACK
 *   pnpm push-walks-vps --plan tools/walks-analysis/local/vps-push.json             # backup on the VPS, then COMMIT
 *   pnpm push-walks-vps --plan … --target-db petcare_push_dryrun [--check]          # local DB instead of the VPS
 *
 * Options: --ssh root@<vps> (default root@2.29.170.154), --key ~/.ssh/hetzner_thesis,
 *          --source-container petcare-postgres, --source-db petcare, --source-user postgres.
 * The local data is read with `docker exec <container> psql -c "COPY … TO STDOUT"` and streamed to
 * the target psql; it never touches the disk and is never printed. Output: counts and times only.
 * No .env is read: the VPS is reached with the SSH key, the local DB through docker.
 */
import { spawn } from 'child_process';
import { readFileSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, resolve } from 'path';
import { parseArgs } from 'util';
import {
    assignPoints,
    buildScript,
    localDeviceCopySql,
    localPositionRefsSql,
    localPositionsCopySql,
    localToiletsCopySql,
    parsePositionRefs,
    pushIds,
    selectWalks,
    validatePlan,
    vpsApplyCommand,
    vpsBackupCommand,
} from './push-walks/push-walks';

const REPO_ROOT = resolve(__dirname, '../../../..');

function run(cmd: string, args: string[], stdin?: Buffer[]): Promise<Buffer> {
    return new Promise((ok, fail) => {
        const child = spawn(cmd, args, { stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'inherit'] });
        const chunks: Buffer[] = [];
        child.stdout.on('data', (c: Buffer) => chunks.push(c));
        child.on('error', fail);
        child.on('close', (code) =>
            code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`${cmd} exited with code ${code}`)),
        );
        if (stdin && child.stdin) {
            for (const part of stdin) child.stdin.write(part);
            child.stdin.end();
        }
    });
}

async function main(): Promise<void> {
    const { values } = parseArgs({
        options: {
            plan: { type: 'string' },
            check: { type: 'boolean' },
            ssh: { type: 'string' },
            key: { type: 'string' },
            'target-db': { type: 'string' },
            'source-container': { type: 'string' },
            'source-db': { type: 'string' },
            'source-user': { type: 'string' },
        },
    });
    if (!values.plan) throw new Error('usage: pnpm push-walks-vps --plan <plan.json> [--check] [--target-db <local db>]');
    const fromRoot = (p: string): string => (isAbsolute(p) ? p : resolve(REPO_ROOT, p));

    const plan = validatePlan(JSON.parse(readFileSync(fromRoot(values.plan), 'utf8')));
    const walks = selectWalks(JSON.parse(readFileSync(fromRoot(plan.walksConfig), 'utf8')), plan.device);
    const ids = pushIds(plan);
    const from = new Date(plan.positionsFrom);

    const container = values['source-container'] ?? 'petcare-postgres';
    const sourceDb = values['source-db'] ?? 'petcare';
    const sourceUser = values['source-user'] ?? 'postgres';
    const local = (sql: string): Promise<Buffer> =>
        run('docker', ['exec', container, 'psql', '-U', sourceUser, '-d', sourceDb, '-v', 'ON_ERROR_STOP=1', '-c', sql]);

    const [deviceCopy, positionsCopy, toiletsCopy, refsCsv] = [
        await local(localDeviceCopySql(plan.device)),
        await local(localPositionsCopySql(plan.device, from)),
        await local(localToiletsCopySql(plan.device, from)),
        await local(localPositionRefsSql(plan.device, from)),
    ];
    const refs = parsePositionRefs(refsCsv.toString('utf8'));
    const points = assignPoints(refs, walks, ids);
    console.log(
        `source: ${refs.length} positions, ${toiletsCopy.toString('utf8').split('\n').filter(Boolean).length} toilet notes, ` +
            `${walks.length} walks, ${points.length} walk points`,
    );
    console.log(`booking ${ids.bookingId}, session ${ids.sessionId}`);

    const script = buildScript({ plan, ids, walks, points, deviceCopy, positionsCopy, toiletsCopy, rollback: !!values.check });

    let out: Buffer;
    if (values['target-db']) {
        const db = values['target-db'];
        if (db === sourceDb) throw new Error('--target-db must differ from the source DB');
        console.log(`target: local DB ${db}${values.check ? ' (check: ROLLBACK)' : ''}`);
        out = await run(
            'docker',
            ['exec', '-i', container, 'psql', '-U', sourceUser, '-d', db, '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-f', '-'],
            script,
        );
    } else {
        const target = values.ssh ?? 'root@2.29.170.154';
        const key = (values.key ?? '~/.ssh/hetzner_thesis').replace(/^~(?=\/)/, homedir());
        const ssh = (cmd: string, stdin?: Buffer[]): Promise<Buffer> =>
            run('ssh', ['-i', key, '-o', 'BatchMode=yes', target, cmd], stdin);
        if (!values.check) {
            const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');
            process.stdout.write(await ssh(vpsBackupCommand(stamp)));
        }
        console.log(`target: VPS${values.check ? ' (check: ROLLBACK)' : ''}`);
        out = await ssh(vpsApplyCommand(), script);
    }
    process.stdout.write(out);
    console.log(values.check ? 'rolled back: nothing was written' : 'committed');
}

main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
});
