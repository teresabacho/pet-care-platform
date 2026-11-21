import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ToiletEventDto, ToiletEventSource, TrackingSessionStatus } from '@pet-care/shared';
import { ToiletNote } from './import/toilet-notes-parser';

// How far from the pressed / noted time we look for a matching GPS point.
export const BUTTON_MATCH_WINDOW_SECONDS = 120;
export const DEFAULT_IMPORT_MATCH_WINDOW_SECONDS = 300;

interface ToiletRow {
    id: string;
    device_id: string | null;
    session_id: string | null;
    occurred_at: Date;
    latitude: number | null;
    longitude: number | null;
    note: string | null;
    source: ToiletEventSource;
    created_at: Date;
}

const SELECT_COLUMNS = `id, device_id, session_id, occurred_at, ST_Y(geog::geometry) AS latitude,
    ST_X(geog::geometry) AS longitude, note, source, created_at`;

function toDto(r: ToiletRow): ToiletEventDto {
    return {
        id: r.id,
        deviceId: r.device_id,
        sessionId: r.session_id,
        occurredAt: new Date(r.occurred_at).toISOString(),
        latitude: r.latitude,
        longitude: r.longitude,
        note: r.note,
        source: r.source,
        createdAt: new Date(r.created_at).toISOString(),
    };
}

export interface ToiletImportStats {
    notes: number;
    inserted: number;
    updated: number;
    matched: number;
    unmatched: number;
}

@Injectable()
export class ToiletEventsService {
    constructor(private readonly dataSource: DataSource) {}

    /**
     * "Toilet" button during a walk. Coordinates come from the client (last live point)
     * or, if absent, from the session's nearest track point within ±2 minutes.
     */
    async createForSession(
        sessionId: string,
        sessionStatus: TrackingSessionStatus,
        userId: string,
        input: { occurredAt?: Date; latitude?: number; longitude?: number; note?: string },
    ): Promise<ToiletEventDto> {
        if (sessionStatus !== TrackingSessionStatus.ACTIVE) {
            throw new BadRequestException('Сесія трекінгу не активна');
        }
        const hasLat = input.latitude !== undefined;
        if (hasLat !== (input.longitude !== undefined)) {
            throw new BadRequestException('Потрібні обидві координати: latitude і longitude');
        }
        const occurredAt = input.occurredAt ?? new Date();
        // Client coordinates win (ST_MakePoint(lng, lat) — longitude first); otherwise the
        // session's track point nearest in time.
        const [row] = (await this.dataSource.query(
            `INSERT INTO toilet_events (session_id, occurred_at, note, source, created_by_id, geog)
             VALUES ($1, $2, $3, '${ToiletEventSource.BUTTON}', $4, COALESCE(
                CASE WHEN $5::float8 IS NOT NULL
                     THEN ST_SetSRID(ST_MakePoint($5::float8, $6::float8), 4326)::geography END,
                (SELECT tp.geom::geography FROM track_points tp
                 WHERE tp.session_id = $1
                   AND tp.timestamp BETWEEN $2::timestamptz - make_interval(secs => $7::int)
                                        AND $2::timestamptz + make_interval(secs => $7::int)
                 ORDER BY ABS(EXTRACT(EPOCH FROM tp.timestamp - $2::timestamptz)) LIMIT 1)))
             RETURNING ${SELECT_COLUMNS}`,
            [
                sessionId,
                occurredAt,
                input.note?.trim() || null,
                userId,
                hasLat ? input.longitude : null,
                hasLat ? input.latitude : null,
                BUTTON_MATCH_WINDOW_SECONDS,
            ],
        )) as ToiletRow[];
        return toDto(row);
    }

    /**
     * OI-154: a stop of a finished walk picked by its sitter. Time and place come from the
     * server-side stop (its middle and centre), never from the client.
     */
    async createFromStop(
        sessionId: string,
        userId: string,
        occurredAt: Date,
        latitude: number,
        longitude: number,
    ): Promise<ToiletEventDto> {
        const [row] = (await this.dataSource.query(
            `INSERT INTO toilet_events (session_id, occurred_at, source, created_by_id, geog)
             VALUES ($1, $2, '${ToiletEventSource.STOP}', $3,
                     ST_SetSRID(ST_MakePoint($4::float8, $5::float8), 4326)::geography)
             RETURNING ${SELECT_COLUMNS}`,
            [sessionId, occurredAt, userId, longitude, latitude],
        )) as ToiletRow[];
        return toDto(row);
    }

    async listForSession(sessionId: string): Promise<ToiletEventDto[]> {
        const rows = (await this.dataSource.query(
            `SELECT ${SELECT_COLUMNS} FROM toilet_events WHERE session_id = $1 ORDER BY occurred_at`,
            [sessionId],
        )) as ToiletRow[];
        return rows.map(toDto);
    }

    /**
     * Button/stop events of one walk only (OI-191): the walk's session, from its start to its end
     * (still running → up to now). The live counter must not count the earlier walks of a boarding.
     */
    async listForSegment(segment: { sessionId: string; startedAt: Date; endedAt: Date | null }): Promise<ToiletEventDto[]> {
        const rows = (await this.dataSource.query(
            `SELECT ${SELECT_COLUMNS} FROM toilet_events
             WHERE session_id = $1 AND occurred_at >= $2 AND ($3::timestamptz IS NULL OR occurred_at <= $3)
             ORDER BY occurred_at`,
            [segment.sessionId, segment.startedAt, segment.endedAt],
        )) as ToiletRow[];
        return rows.map(toDto);
    }

    async listForDevice(deviceId: string): Promise<ToiletEventDto[]> {
        const rows = (await this.dataSource.query(
            `SELECT ${SELECT_COLUMNS} FROM toilet_events WHERE device_id = $1 ORDER BY occurred_at`,
            [deviceId],
        )) as ToiletRow[];
        return rows.map(toDto);
    }

    /**
     * Import hand-written toilet times for a device. Each note gets the coordinates of
     * the device's raw position nearest in time (within `windowSeconds`). Coordinates are
     * copied inside SQL and never pass through application code or logs.
     * Idempotent: (device_id, occurred_at) is unique; a re-run fills in coordinates that
     * were missing because the walk had not been imported yet.
     */
    async importNotes(deviceId: string, notes: ToiletNote[], windowSeconds: number): Promise<ToiletImportStats> {
        const stats: ToiletImportStats = { notes: notes.length, inserted: 0, updated: 0, matched: 0, unmatched: 0 };
        for (const n of notes) {
            const [row] = (await this.dataSource.query(
                `WITH nearest AS (
                    SELECT dp.geog, ABS(EXTRACT(EPOCH FROM dp.fix_time - $2::timestamptz))::int AS delta
                    FROM device_positions dp
                    WHERE dp.device_id = $1
                      AND dp.fix_time BETWEEN $2::timestamptz - make_interval(secs => $4)
                                          AND $2::timestamptz + make_interval(secs => $4)
                    ORDER BY delta LIMIT 1
                 )
                 INSERT INTO toilet_events (device_id, occurred_at, note, source, geog, match_delta_seconds)
                 VALUES ($1, $2, $3, '${ToiletEventSource.IMPORT}',
                         (SELECT geog FROM nearest), (SELECT delta FROM nearest))
                 ON CONFLICT (device_id, occurred_at) WHERE device_id IS NOT NULL DO UPDATE SET
                    note = COALESCE(EXCLUDED.note, toilet_events.note),
                    geog = COALESCE(EXCLUDED.geog, toilet_events.geog),
                    match_delta_seconds = COALESCE(EXCLUDED.match_delta_seconds, toilet_events.match_delta_seconds)
                 RETURNING (xmax = 0) AS inserted, geog IS NOT NULL AS matched`,
                [deviceId, n.occurredAt, n.note, windowSeconds],
            )) as Array<{ inserted: boolean; matched: boolean }>;
            if (row.inserted) stats.inserted += 1;
            else stats.updated += 1;
            if (row.matched) stats.matched += 1;
            else stats.unmatched += 1;
        }
        return stats;
    }
}
