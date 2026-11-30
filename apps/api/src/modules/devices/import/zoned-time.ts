// Parse timestamps from Traccar exports and hand-written notes.
// Strings with an explicit offset ("Z", "+01:00", as the REST API returns) are absolute.
// Naive wall-clock strings ("2026-11-10 14:33:53", as in manual exports and notes) are
// interpreted in the given IANA time zone via the ICU tz database built into Node (Intl),
// so CET/CEST switches are handled per date, never with a fixed offset.
// DST edge cases: a nonexistent spring-forward time (02:30 on the last Sunday of March)
// lands one hour later; the repeated autumn hour (02:00–02:59) resolves to the winter offset.

// Manual Traccar exports and toilet notes use the walker's local wall clock.
// The zone comes from EXPORT_TIME_ZONE (or the CLI --tz flag); Kyiv time by default.
export const DEFAULT_EXPORT_TIME_ZONE = process.env.EXPORT_TIME_ZONE || 'Europe/Kyiv';

const NAIVE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;
const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

function offsetMinutes(utcMs: number, timeZone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    }).formatToParts(new Date(utcMs));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** Wall-clock fields in `timeZone` → UTC Date. Handles DST by re-checking the offset. */
export function wallTimeToUtc(
    fields: { year: number; month: number; day: number; hour: number; minute: number; second?: number; ms?: number },
    timeZone: string,
): Date {
    const naiveUtc = Date.UTC(
        fields.year,
        fields.month - 1,
        fields.day,
        fields.hour,
        fields.minute,
        fields.second ?? 0,
        fields.ms ?? 0,
    );
    let guess = naiveUtc - offsetMinutes(naiveUtc, timeZone) * 60000;
    guess = naiveUtc - offsetMinutes(guess, timeZone) * 60000;
    return new Date(guess);
}

export function assertTimeZone(timeZone: string): void {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
    } catch {
        throw new Error(`Unknown time zone: ${timeZone}`);
    }
}

/** Parse a timestamp cell/field. Returns null for empty or unparseable values. */
export function parseTimestamp(value: unknown, timeZone: string): Date | null {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) {
        // Spreadsheet date cells carry the wall clock as if it were UTC.
        if (Number.isNaN(value.getTime())) return null;
        return wallTimeToUtc(
            {
                year: value.getUTCFullYear(),
                month: value.getUTCMonth() + 1,
                day: value.getUTCDate(),
                hour: value.getUTCHours(),
                minute: value.getUTCMinutes(),
                second: value.getUTCSeconds(),
                ms: value.getUTCMilliseconds(),
            },
            timeZone,
        );
    }
    const s = String(value).trim();
    if (HAS_OFFSET.test(s)) {
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    const m = NAIVE.exec(s);
    if (!m) return null;
    return wallTimeToUtc(
        {
            year: Number(m[1]),
            month: Number(m[2]),
            day: Number(m[3]),
            hour: Number(m[4]),
            minute: Number(m[5]),
            second: m[6] ? Number(m[6]) : 0,
            ms: m[7] ? Number(m[7].padEnd(3, '0')) : 0,
        },
        timeZone,
    );
}
