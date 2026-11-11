#!/usr/bin/env node
// Sends SYNTHETIC points (a made-up spot near Lviv, fake device ids) to a running receiver:
// one MT710 (tlt2h) TCP frame with 3 records + a no-fix row, one phone (osmand) query request
// and one phone JSON request. Prints status codes / counts only.
//
// Usage: node deploy/send-test-points.mjs <host> [osmand base URL]
//   node deploy/send-test-points.mjs localhost
//   node deploy/send-test-points.mjs <server> https://<public host>/osmand
// Devices must be registered first (devices CLI): tracker 860000000000001 (tlt2h),
// phone test-phone-0042 (osmand). Ids are overridable with TEST_IMEI / TEST_PHONE_ID.
import { connect } from 'node:net';

const host = process.argv[2];
if (!host) {
    console.error('usage: send-test-points.mjs <host> [osmand base URL]');
    process.exit(1);
}
const osmandUrl = process.argv[3] ?? `http://${host}:5055/`;
const IMEI = process.env.TEST_IMEI ?? '860000000000001';
const PHONE = process.env.TEST_PHONE_ID ?? 'test-phone-0042';

const now = Date.now();
const pad = (n) => String(n).padStart(2, '0');
const rmc = (t, i) => {
    const d = new Date(t);
    const time = `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}.00`;
    const date = `${pad(d.getUTCDate())}${pad(d.getUTCMonth() + 1)}${String(d.getUTCFullYear()).slice(2)}`;
    // 49°48.00xx' N, 24°00.00xx' E — a few metres apart.
    const lat = (4948 + i * 0.001).toFixed(4);
    const lng = `0${(2400 + i * 0.001).toFixed(4)}`;
    return `#4106#$GPRMC,${time},A,${lat},N,${lng},E,1.10,90.00,${date},,,A*00`;
};

async function sendTlt2h() {
    const records = [rmc(now - 30_000, 1), rmc(now - 20_000, 2), rmc(now - 10_000, 3), '#36$GPRMC,,V,,,,,,,,,,A*5C'];
    const frame = [`#${IMEI}#MT710#0000#AUTO#${records.length}`, ...records, '##', ''].join('\r\n');
    await new Promise((resolve, reject) => {
        const socket = connect(5030, host, () => socket.end(frame));
        socket.setTimeout(10_000, () => socket.destroy(new Error('timeout')));
        socket.on('error', reject);
        socket.on('close', resolve);
    });
    console.log(`tlt2h: sent 1 frame (3 fixes + 1 no-fix row) to ${host}:5030`);
}

async function sendOsmand() {
    const q = new URLSearchParams({
        id: PHONE,
        timestamp: String(Math.floor((now - 15_000) / 1000)),
        lat: '49.80001',
        lon: '24.00001',
        speed: '1.0',
        accuracy: '5',
        batt: '80',
    });
    const a = await fetch(`${osmandUrl}?${q}`, { method: 'POST' });
    console.log(`osmand query: HTTP ${a.status}`);
    const b = await fetch(osmandUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            device_id: PHONE,
            location: {
                timestamp: new Date(now - 5_000).toISOString(),
                coords: { latitude: 49.80002, longitude: 24.00002, speed: 0.6, heading: 90, accuracy: 4 },
                is_moving: true,
                battery: { level: 0.8, is_charging: false },
            },
        }),
    });
    console.log(`osmand json:  HTTP ${b.status}`);
}

await sendTlt2h();
await sendOsmand();
