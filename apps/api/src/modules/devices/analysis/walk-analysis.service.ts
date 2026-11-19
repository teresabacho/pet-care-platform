import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
    DeviceType,
    ToiletEventSource,
    WalkAnalysisDto,
    WalkPointDto,
    WalkStopDto,
    WalkToiletDto,
} from '@pet-care/shared';
import { DeviceAccess, DeviceActor } from '../access/device-access.service';
import { DeviceAction } from '../access/device-access.policy';
import { clip, DeviceTrackService, intervalSql } from '../access/device-track.service';
import { cleanTrack, DEFAULT_CLEAN_PARAMS, AnalysisPoint } from './track-cleaning';
import { DEFAULT_STOP_PARAMS, detectStops, medianIntervalS, minPointsFor, StopParams } from './stop-detection';

export const WALK_ANALYSIS_MAX_RANGE_MS = 26 * 3600 * 1000;
export const WALK_ANALYSIS_MAX_POINTS = 20_000;
// A toilet event counts for a stop when it is within this many seconds of it (EXACT window in [H]).
export const TOILET_STOP_WINDOW_S = 60;
// A longer pause between two shown fixes breaks the line on the map.
const LINE_GAP_S = 120;

type ToiletRow = WalkToiletRow;
type Fix = WalkFix;

/**
 * Walk analysis for the track map ([I]): the caller's visible track (the same access windows as
 * `GET /devices/:id/track`, read through DeviceTrackService), cleaned with the 20 km/h speed filter,
 * ST-DBSCAN stops and «туалет» events. Nothing here logs coordinates.
 */
@Injectable()
export class WalkAnalysisService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly track: DeviceTrackService,
    ) {}

    async analyse(
        access: DeviceAccess,
        actor: DeviceActor,
        from: Date,
        to: Date,
        overrides: { epsM?: number; minStopS?: number } = {},
    ): Promise<WalkAnalysisDto> {
        const rows = await this.track.getAnalysisPoints(access, actor, from, to, WALK_ANALYSIS_MAX_POINTS);
        const raw: Fix[] = rows.map((r) => {
            const time = new Date(r.fix_time);
            return { t: time.getTime() / 1000, time, lat: Number(r.lat), lon: Number(r.lng), valid: r.valid, accuracyM: r.accuracy };
        });
        const toiletRows = await this.loadToilets(access, from, to);
        return {
            deviceId: access.device.id,
            from: from.toISOString(),
            to: to.toISOString(),
            ...analyseTrack(raw, toiletRows, overrides),
        };
    }

    /**
     * Toilet events in the caller's windows: imported notes of this device (owner only — research
     * notes, as `GET /devices/:id/toilet-events`) and the caretaker's button presses during walks
     * of bookings this device belongs to (the tracker's pet, or the phone's caretaker).
     */
    private async loadToilets(access: DeviceAccess, from: Date, to: Date): Promise<ToiletRow[]> {
        const intervals = clip(access.scope.windows, from, to);
        if (!intervals.length) return [];
        const device = access.device;
        const { where, params } = intervalSql(intervals, 2);
        const timeWhere = where.replace(/fix_time/g, 'te.occurred_at');
        const cols = `te.id, te.occurred_at, ST_Y(te.geog::geometry) AS latitude, ST_X(te.geog::geometry) AS longitude,
                      te.source, te.note`;
        const out: ToiletRow[] = [];
        if (access.actions.has(DeviceAction.MANAGE)) {
            out.push(
                ...((await this.dataSource.query(
                    `SELECT ${cols} FROM toilet_events te WHERE te.device_id = $1 AND (${timeWhere})`,
                    [device.id, ...params],
                )) as ToiletRow[]),
            );
        }
        let bookingWhere: string | null = null;
        const extra: string[] = [];
        if (device.type === DeviceType.TRACKER && device.petId && device.userId) {
            bookingWhere = `b.pet_id = $${params.length + 2} AND b.owner_id = $${params.length + 3}`;
            extra.push(device.petId, device.userId);
        } else if (device.type === DeviceType.PHONE && device.userId) {
            bookingWhere = `b.caretaker_id = $${params.length + 2}`;
            extra.push(device.userId);
        }
        if (bookingWhere) {
            // $1 is unused here but keeps the interval parameter numbering shared with the query above.
            out.push(
                ...((await this.dataSource.query(
                    `SELECT ${cols} FROM toilet_events te
                       JOIN tracking_sessions s ON s.id = te.session_id
                       JOIN bookings b ON b.id = s.booking_id
                      WHERE $1::uuid IS NOT NULL AND ${bookingWhere} AND (${timeWhere})`,
                    [device.id, ...params, ...extra],
                )) as ToiletRow[]),
            );
        }
        return out.sort((a, b) => new Date(a.occurred_at).getTime() - new Date(b.occurred_at).getTime());
    }
}

export type WalkFix = AnalysisPoint & { time: Date };

export interface WalkToiletRow {
    id: string;
    occurred_at: Date;
    latitude: number | null;
    longitude: number | null;
    source: ToiletEventSource;
    note: string | null;
}

export type TrackAnalysis = Omit<WalkAnalysisDto, 'deviceId' | 'from' | 'to'>;

/**
 * Pure part of the walk analysis: clean the fixes (20 km/h speed filter), find ST-DBSCAN stops,
 * and match toilet events to stops (±60 s).
 * Shared by the device page ([I]) and the sitter's stops of a finished walk (OI-154).
 */
export function analyseTrack(
    raw: WalkFix[],
    toiletRows: WalkToiletRow[],
    overrides: { epsM?: number; minStopS?: number } = {},
): TrackAnalysis {
    const { cleaned, removedSpeed } = cleanTrack(raw, DEFAULT_CLEAN_PARAMS);
    const intervalS = medianIntervalS(cleaned);
    const params: StopParams = {
        ...DEFAULT_STOP_PARAMS,
        epsM: overrides.epsM ?? DEFAULT_STOP_PARAMS.epsM,
        minStopS: overrides.minStopS ?? DEFAULT_STOP_PARAMS.minStopS,
    };
    const minPoints = minPointsFor(params.minStopS, intervalS);
    const detected = detectStops(cleaned, { ...params, minPoints });

    // Track pieces: break the line at long pauses.
    const segments: WalkPointDto[][] = [];
    let current: WalkPointDto[] = [];
    let prevT: number | null = null;
    for (const p of cleaned) {
        if (prevT !== null && p.t - prevT > LINE_GAP_S && current.length) {
            segments.push(current);
            current = [];
        }
        current.push({ fixTime: p.time.toISOString(), latitude: p.lat, longitude: p.lon });
        prevT = p.t;
    }
    if (current.length) segments.push(current);

    const stops: WalkStopDto[] = detected.map((s) => ({
        startTime: new Date(s.startT * 1000).toISOString(),
        endTime: new Date(s.endT * 1000).toISOString(),
        durationS: s.endT - s.startT,
        points: s.nPoints,
        radiusM: Math.round(s.radiusM * 10) / 10,
        latitude: s.lat,
        longitude: s.lon,
        toiletIds: [],
    }));
    const toilets: WalkToiletDto[] = toiletRows.map((r) => {
        const at = new Date(r.occurred_at).getTime() / 1000;
        const idx = detected.findIndex(
            (s) => s.startT - TOILET_STOP_WINDOW_S <= at && s.endT + TOILET_STOP_WINDOW_S >= at,
        );
        if (idx >= 0) stops[idx].toiletIds.push(r.id);
        return {
            id: r.id,
            occurredAt: new Date(r.occurred_at).toISOString(),
            latitude: r.latitude === null ? null : Number(r.latitude),
            longitude: r.longitude === null ? null : Number(r.longitude),
            source: r.source,
            note: r.note,
            stopIndex: idx >= 0 ? idx : null,
        };
    });

    return {
        params: {
            epsM: params.epsM,
            minStopS: params.minStopS,
            minPoints,
            timeEpsS: params.timeEpsS ?? 0,
            intervalS,
            vMaxKmh: DEFAULT_CLEAN_PARAMS.vMaxKmh,
        },
        totalPoints: raw.length,
        removedBySpeed: removedSpeed,
        segments,
        stops,
        toilets,
    };
}
