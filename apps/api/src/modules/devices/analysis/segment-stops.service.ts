import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
    DeviceType,
    pickMainSource,
    SegmentStopsDto,
    TOILET_FROM_STOP_WINDOW_HOURS,
    ToiletEventDto,
    ToiletEventSource,
    TrackPointSource,
    WalkSegmentStatus,
} from '@pet-care/shared';
import { TrackingAccessService } from '../../tracking/access/tracking-access.service';
import { WalkSegment } from '../../tracking/entities/walk-segment.entity';
import { ToiletEventsService } from '../toilet-events.service';
import {
    analyseTrack,
    TOILET_STOP_WINDOW_S,
    WALK_ANALYSIS_MAX_POINTS,
    WalkFix,
    WalkToiletRow,
} from './walk-analysis.service';

const HOUR_MS = 3600_000;
// The client sends back the `startTime` it got; allow for rounding of fractional seconds.
const STOP_MATCH_TOLERANCE_MS = 1000;

interface SegmentToiletRow extends WalkToiletRow {
    created_by_id: string | null;
}

/** When the sitter may still mark or undo: walk finished and at most 24 h ago. */
export function markWindow(
    segment: Pick<WalkSegment, 'status' | 'endedAt'>,
    now: Date,
): { open: boolean; until: Date | null } {
    if (segment.status !== WalkSegmentStatus.COMPLETED || !segment.endedAt) return { open: false, until: null };
    const until = new Date(segment.endedAt.getTime() + TOILET_FROM_STOP_WINDOW_HOURS * HOUR_MS);
    return { open: now <= until, until };
}

/** Index of the stop whose start matches `startTime` (±1 s), or -1. */
export function findStopIndex(stops: ReadonlyArray<{ startTime: string }>, startTime: Date): number {
    return stops.findIndex((s) => Math.abs(Date.parse(s.startTime) - startTime.getTime()) <= STOP_MATCH_TOLERANCE_MS);
}

/**
 * OI-154: the sitter forgot the «туалет» button, so after the walk they pick one of the stops the
 * algorithm found on this walk. The walk's own track points (its main line: tracker > phone >
 * browser) are analysed exactly like the device page; stops and coordinates never come from the
 * client — it only names a stop by its start time. Access: participants of the booking read,
 * only its sitter marks / undoes, within TOILET_FROM_STOP_WINDOW_HOURS after the walk.
 * Nothing here logs coordinates.
 */
@Injectable()
export class SegmentStopsService {
    constructor(
        private readonly dataSource: DataSource,
        private readonly access: TrackingAccessService,
        private readonly toilets: ToiletEventsService,
    ) {}

    async getStops(segmentId: string, userId: string, now = new Date()): Promise<SegmentStopsDto> {
        const segment = await this.access.assertSegmentParticipant(segmentId, userId);
        return this.analyse(segment, userId, now);
    }

    async markStop(segmentId: string, userId: string, stopStartTime: Date, now = new Date()): Promise<ToiletEventDto> {
        const segment = await this.access.assertSegmentCaretaker(segmentId, userId);
        this.assertWindow(segment, now);
        const analysis = await this.analyse(segment, userId, now);
        const idx = findStopIndex(analysis.stops, stopStartTime);
        if (idx < 0) throw new NotFoundException('Зупинку не знайдено на цій прогулянці');
        const stop = analysis.stops[idx];
        if (stop.toiletIds.length > 0) throw new ConflictException('На цій зупинці туалет уже позначено');
        // The middle of the stop: well inside the ±60 s window that ties toilets to stops.
        const occurredAt = new Date((Date.parse(stop.startTime) + Date.parse(stop.endTime)) / 2);
        return this.toilets.createFromStop(segment.sessionId, userId, occurredAt, stop.latitude, stop.longitude);
    }

    async undo(segmentId: string, eventId: string, userId: string, now = new Date()): Promise<void> {
        const segment = await this.access.assertSegmentCaretaker(segmentId, userId);
        const [row] = (await this.dataSource.query(
            `SELECT source, created_by_id FROM toilet_events
              WHERE id = $1 AND session_id = $2
                AND occurred_at BETWEEN $3::timestamptz AND $4::timestamptz`,
            [eventId, segment.sessionId, segment.startedAt, segment.endedAt ?? now],
        )) as Array<{ source: ToiletEventSource; created_by_id: string | null }>;
        if (!row) throw new NotFoundException('Позначку не знайдено на цій прогулянці');
        if (row.source !== ToiletEventSource.STOP || row.created_by_id !== userId) {
            throw new ForbiddenException('Скасувати можна лише свою позначку, зроблену після прогулянки');
        }
        this.assertWindow(segment, now);
        await this.dataSource.query('DELETE FROM toilet_events WHERE id = $1', [eventId]);
    }

    private assertWindow(segment: WalkSegment, now: Date): void {
        const w = markWindow(segment, now);
        if (!w.until) throw new BadRequestException('Прогулянка ще триває — позначте туалет кнопкою «Туалет»');
        if (!w.open) {
            throw new ForbiddenException(
                `Позначити чи скасувати туалет можна лише впродовж ${TOILET_FROM_STOP_WINDOW_HOURS} год після прогулянки`,
            );
        }
    }

    private async analyse(segment: WalkSegment, userId: string, now: Date): Promise<SegmentStopsDto> {
        const source = segment.mainSource ?? (await this.pickSource(segment.id));
        const points = source
            ? ((await this.dataSource.query(
                  `SELECT latitude, longitude, timestamp FROM track_points
                    WHERE walk_segment_id = $1 AND source = $2
                    ORDER BY timestamp LIMIT $3`,
                  [segment.id, source, WALK_ANALYSIS_MAX_POINTS],
              )) as Array<{ latitude: number; longitude: number; timestamp: Date }>)
            : [];
        const raw: WalkFix[] = points.map((p) => {
            const time = new Date(p.timestamp);
            return { t: time.getTime() / 1000, time, lat: Number(p.latitude), lon: Number(p.longitude), valid: true };
        });
        const end = segment.endedAt ?? now;
        const toiletRows = await this.loadToilets(segment, end);

        const analysis = analyseTrack(raw, toiletRows);
        const isSitter = segment.session.booking.caretakerId === userId;
        const window = markWindow(segment, now);
        const canMark = isSitter && window.open;
        const createdBy = new Map(toiletRows.map((r) => [r.id, r.created_by_id]));
        return {
            segmentId: segment.id,
            sessionId: segment.sessionId,
            from: segment.startedAt.toISOString(),
            to: end.toISOString(),
            source,
            ...analysis,
            toilets: analysis.toilets.map((t) => ({
                ...t,
                canUndo: canMark && t.source === ToiletEventSource.STOP && createdBy.get(t.id) === userId,
            })),
            canMark,
            markUntil: window.until ? window.until.toISOString() : null,
        };
    }

    /**
     * Toilet events of this walk's time window (±TOILET_STOP_WINDOW_S): the session's own events
     * (BUTTON, STOP) and the notes imported against a device whose points form walks of this booking
     * (IMPORT, `session_id` NULL) — the same device relation as DeviceWalkResolver: the booking pet's
     * tracker owned by the booking's owner, or a phone of its sitter. A device's events before its
     * `owned_since` belong to an earlier owner and stay hidden.
     */
    private async loadToilets(segment: WalkSegment, end: Date): Promise<SegmentToiletRow[]> {
        return (await this.dataSource.query(
            `SELECT te.id, te.occurred_at, ST_Y(te.geog::geometry) AS latitude, ST_X(te.geog::geometry) AS longitude,
                    te.source, te.note, te.created_by_id
               FROM toilet_events te
              WHERE te.occurred_at BETWEEN $2::timestamptz - make_interval(secs => $4)
                                       AND $3::timestamptz + make_interval(secs => $4)
                AND (te.session_id = $1
                     OR te.device_id IN (
                         SELECT d.id FROM devices d
                           JOIN tracking_sessions s ON s.id = $1
                           JOIN bookings b ON b.id = s.booking_id
                          WHERE (d.owned_since IS NULL OR d.owned_since <= te.occurred_at)
                            AND ((d.type::text = $5 AND d.pet_id = b.pet_id AND d.user_id = b.owner_id)
                                 OR (d.type::text = $6 AND d.user_id = b.caretaker_id))))
              ORDER BY te.occurred_at`,
            [segment.sessionId, segment.startedAt, end, TOILET_STOP_WINDOW_S, DeviceType.TRACKER, DeviceType.PHONE],
        )) as SegmentToiletRow[];
    }

    private async pickSource(segmentId: string): Promise<TrackPointSource | null> {
        const rows = (await this.dataSource.query(
            'SELECT source, COUNT(*)::int AS n FROM track_points WHERE walk_segment_id = $1 GROUP BY source',
            [segmentId],
        )) as Array<{ source: TrackPointSource; n: number }>;
        return pickMainSource(Object.fromEntries(rows.map((r) => [r.source, r.n])));
    }
}
