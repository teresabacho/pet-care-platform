import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { TrackingSession } from './entities/tracking-session.entity';
import { WalkSegment } from './entities/walk-segment.entity';
import { TrackPoint } from './entities/track-point.entity';
import { pickMainSource, TrackingSessionStatus, TrackPointSource, WalkSegmentStatus } from '@pet-care/shared';

// A GPS point as it sits in the Redis buffer (timestamp as ISO string).
// `id` is assigned when buffered and becomes the track_points primary key,
// which makes re-inserting the same batch a no-op.
export interface BufferedPoint {
    id: string;
    sessionId: string;
    walkSegmentId: string | null;
    lat: number;
    lng: number;
    altitude: number | null;
    speed: number | null;
    timestamp: string;
    source: TrackPointSource;
}

/** Walk length per source; `distanceMeters` is the main source's line. */
export interface SegmentDistances {
    distanceMeters: number | null;
    mainSource: TrackPointSource | null;
    distanceBySource: Partial<Record<TrackPointSource, number>>;
}

export type TrackPointInsert = Omit<BufferedPoint, 'timestamp'> & { timestamp: Date };

@Injectable()
export class TrackingRepository {
    constructor(
        @InjectRepository(TrackingSession)
        private readonly sessionRepo: Repository<TrackingSession>,
        @InjectRepository(WalkSegment)
        private readonly segmentRepo: Repository<WalkSegment>,
        @InjectRepository(TrackPoint)
        private readonly pointRepo: Repository<TrackPoint>,
        private readonly dataSource: DataSource,
    ) {}

    createSession(bookingId: string): Promise<TrackingSession> {
        return this.sessionRepo.save(
            this.sessionRepo.create({ bookingId, status: TrackingSessionStatus.ACTIVE }),
        );
    }

    findSessionByBookingId(bookingId: string): Promise<TrackingSession | null> {
        return this.sessionRepo.findOne({ where: { bookingId } });
    }

    findSessionById(id: string): Promise<TrackingSession | null> {
        return this.sessionRepo.findOne({ where: { id }, relations: ['booking'] });
    }

    createWalkSegment(sessionId: string): Promise<WalkSegment> {
        return this.segmentRepo.save(
            this.segmentRepo.create({
                sessionId,
                status: WalkSegmentStatus.ACTIVE,
                startedAt: new Date(),
            }),
        );
    }

    findActiveSegmentBySessionId(sessionId: string): Promise<WalkSegment | null> {
        return this.segmentRepo.findOne({
            where: { sessionId, status: WalkSegmentStatus.ACTIVE },
        });
    }

    findSegmentById(id: string): Promise<WalkSegment | null> {
        return this.segmentRepo.findOne({ where: { id } });
    }

    findSegmentsBySessionId(sessionId: string): Promise<WalkSegment[]> {
        return this.segmentRepo.find({ where: { sessionId }, order: { startedAt: 'ASC' } });
    }

    async updateSessionStatus(id: string, status: TrackingSessionStatus, endedAt?: Date): Promise<void> {
        await this.sessionRepo.update(id, { status, ...(endedAt && { endedAt }) });
    }

    async completeSegment(id: string, d: SegmentDistances): Promise<void> {
        await this.segmentRepo.update(id, {
            status: WalkSegmentStatus.COMPLETED,
            endedAt: new Date(),
            distanceMeters: d.distanceMeters,
            mainSource: d.mainSource,
            distanceBySource: d.distanceBySource,
        });
    }

    // Batch insert GPS points using raw SQL for PostGIS ST_SetSRID(ST_MakePoint(lng, lat), 4326).
    // Idempotent: points carry their own id, so a retried batch never inserts a point twice.
    async insertPoints(points: TrackPointInsert[]): Promise<void> {
        if (points.length === 0) return;

        const values = points.map((_, i) => {
            const b = i * 9;
            return `($${b + 1}::uuid, $${b + 2}::uuid, $${b + 3}::uuid, $${b + 4}::float8, $${b + 5}::float8, `
                + `$${b + 6}::float8, $${b + 7}::float8, $${b + 8}::timestamptz, $${b + 9}::varchar, `
                + `ST_SetSRID(ST_MakePoint($${b + 5}::float8, $${b + 4}::float8), 4326))`;
        }).join(', ');

        const params = points.flatMap(p => [
            p.id, p.sessionId, p.walkSegmentId, p.lat, p.lng,
            p.altitude, p.speed, p.timestamp, p.source,
        ]);

        await this.dataSource.query(
            `INSERT INTO track_points (id, session_id, walk_segment_id, latitude, longitude, altitude, speed, timestamp, source, geom)
             VALUES ${values}
             ON CONFLICT (id) DO NOTHING`,
            params,
        );
    }

    findPointsBySessionId(sessionId: string, segmentId?: string): Promise<TrackPoint[]> {
        const where: { sessionId: string; walkSegmentId?: string | null } = { sessionId };
        if (segmentId) {
            where.walkSegmentId = segmentId;
        }
        return this.pointRepo.find({ where, order: { timestamp: 'ASC' } });
    }

    // Walk length per source via PostGIS — called when completing a segment.
    // Each source is its own line: mixing tracker and phone points into one line would zigzag
    // between the two devices and inflate the length.
    async computeSegmentDistances(segmentId: string): Promise<SegmentDistances> {
        const rows = await this.dataSource.query<Array<{ source: TrackPointSource; points: string; distance: string | null }>>(
            `SELECT source, COUNT(*) AS points,
                    ST_Length(ST_MakeLine(geom ORDER BY timestamp)::geography) AS distance
             FROM track_points
             WHERE walk_segment_id = $1
             GROUP BY source`,
            [segmentId],
        );
        const counts: Partial<Record<TrackPointSource, number>> = {};
        const distanceBySource: Partial<Record<TrackPointSource, number>> = {};
        for (const r of rows) {
            counts[r.source] = Number(r.points);
            distanceBySource[r.source] = parseFloat(r.distance ?? '0');
        }
        const mainSource = pickMainSource(counts);
        return {
            mainSource,
            distanceBySource,
            distanceMeters: mainSource ? distanceBySource[mainSource] ?? 0 : 0,
        };
    }

    // Find all open (ACTIVE) segments — used in completeSession to close forgotten ones
    findActiveSegmentsBySessionId(sessionId: string): Promise<WalkSegment[]> {
        return this.segmentRepo.find({
            where: { sessionId, status: WalkSegmentStatus.ACTIVE },
        });
    }

    // Delete background points (walkSegmentId = NULL) older than ttlHours
    async deleteOldBackgroundPoints(ttlHours: number): Promise<void> {
        await this.dataSource.query(
            `DELETE FROM track_points
             WHERE walk_segment_id IS NULL
               AND timestamp < NOW() - make_interval(hours => $1)`,
            [ttlHours],
        );
    }
}
