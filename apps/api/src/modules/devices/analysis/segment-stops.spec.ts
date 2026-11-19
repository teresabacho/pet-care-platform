import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ToiletEventDto, ToiletEventSource, TrackPointSource, WalkSegmentStatus } from '@pet-care/shared';
import { TrackingAccessService } from '../../tracking/access/tracking-access.service';
import { WalkSegment } from '../../tracking/entities/walk-segment.entity';
import { ToiletEventsService } from '../toilet-events.service';
import { buildDemoWalk } from './demo-walk';
import { findStopIndex, markWindow, SegmentStopsService } from './segment-stops.service';

const HOUR = 3600_000;

describe('OI-154 marking window', () => {
    const ended = new Date('2026-11-10T12:00:00Z');

    it('is closed while the walk runs', () => {
        expect(markWindow({ status: WalkSegmentStatus.ACTIVE, endedAt: null }, ended)).toEqual({ open: false, until: null });
    });

    it('is open for 24 h after the walk ends, then closes', () => {
        const seg = { status: WalkSegmentStatus.COMPLETED, endedAt: ended };
        const until = new Date(ended.getTime() + 24 * HOUR);
        expect(markWindow(seg, new Date(ended.getTime() + HOUR))).toEqual({ open: true, until });
        expect(markWindow(seg, until).open).toBe(true);
        expect(markWindow(seg, new Date(until.getTime() + 1)).open).toBe(false);
    });
});

describe('findStopIndex', () => {
    const stops = [{ startTime: '2026-11-10T12:00:00.000Z' }, { startTime: '2026-11-10T12:05:00.000Z' }];
    it('matches a stop by its start time within ±1 s', () => {
        expect(findStopIndex(stops, new Date('2026-11-10T12:05:00.400Z'))).toBe(1);
        expect(findStopIndex(stops, new Date('2026-11-10T12:00:00Z'))).toBe(0);
        expect(findStopIndex(stops, new Date('2026-11-10T12:02:00Z'))).toBe(-1);
    });
});

/** Service with the synthetic Lviv demo walk as the segment's track points; DB and access mocked. */
describe('SegmentStopsService', () => {
    const SITTER = 'sitter-1';
    const OWNER = 'owner-1';
    const start = new Date('2030-01-01T10:00:00Z');
    const walk = buildDemoWalk(start);
    const last = walk.positions[walk.positions.length - 1].fixTime;
    const endedAt = new Date(last.getTime() + 60_000);
    const soon = new Date(endedAt.getTime() + HOUR);

    let toiletRows: Array<Record<string, unknown>>;
    let segment: WalkSegment;
    let created: { occurredAt: Date; lat: number; lon: number } | null;
    let deleted: string[];
    let service: SegmentStopsService;
    let access: { assertSegmentParticipant: jest.Mock; assertSegmentCaretaker: jest.Mock };
    let query: jest.Mock<Promise<unknown[]>, [string, unknown[]?]>;

    beforeEach(() => {
        toiletRows = [];
        created = null;
        deleted = [];
        segment = {
            id: 'seg-1',
            sessionId: 'sess-1',
            status: WalkSegmentStatus.COMPLETED,
            startedAt: start,
            endedAt,
            mainSource: TrackPointSource.TRACKER,
            session: { booking: { caretakerId: SITTER, ownerId: OWNER } },
        } as unknown as WalkSegment;
        query = jest.fn(async (sql: string): Promise<unknown[]> => {
            if (sql.includes('FROM track_points')) {
                return walk.positions.map((p) => ({ latitude: p.latitude, longitude: p.longitude, timestamp: p.fixTime }));
            }
            if (sql.startsWith('SELECT source, created_by_id')) return toiletRows.slice(0, 1);
            if (sql.startsWith('DELETE')) {
                deleted.push('x');
                return [];
            }
            if (sql.includes('FROM toilet_events')) return toiletRows;
            throw new Error(`unexpected query: ${sql}`);
        });
        access = {
            assertSegmentParticipant: jest.fn(async () => segment),
            assertSegmentCaretaker: jest.fn(async (_id: string, userId: string) => {
                if (userId !== SITTER) throw new ForbiddenException();
                return segment;
            }),
        };
        const toilets = {
            createFromStop: jest.fn(async (_s: string, _u: string, occurredAt: Date, lat: number, lon: number) => {
                created = { occurredAt, lat, lon };
                return { id: 'te-1', source: ToiletEventSource.STOP } as ToiletEventDto;
            }),
        };
        service = new SegmentStopsService(
            { query } as unknown as DataSource,
            access as unknown as TrackingAccessService,
            toilets as unknown as ToiletEventsService,
        );
    });

    it('finds the demo walk’s four stops; the sitter may mark, the owner only sees', async () => {
        const forSitter = await service.getStops('seg-1', SITTER, soon);
        expect(forSitter.stops).toHaveLength(4);
        expect(forSitter.source).toBe(TrackPointSource.TRACKER);
        expect(forSitter.canMark).toBe(true);
        expect(forSitter.markUntil).toBe(new Date(endedAt.getTime() + 24 * HOUR).toISOString());
        const forOwner = await service.getStops('seg-1', OWNER, soon);
        expect(forOwner.canMark).toBe(false);
    });

    it('marks the middle and centre of the chosen stop', async () => {
        const { stops } = await service.getStops('seg-1', SITTER, soon);
        const s = stops[2];
        await service.markStop('seg-1', SITTER, new Date(s.startTime), soon);
        expect(created).toEqual({
            occurredAt: new Date((Date.parse(s.startTime) + Date.parse(s.endTime)) / 2),
            lat: s.latitude,
            lon: s.longitude,
        });
    });

    it('rejects: not the sitter 403, walk running 400, after 24 h 403, unknown stop 404, stop with a toilet 409', async () => {
        const { stops } = await service.getStops('seg-1', SITTER, soon);
        const at = new Date(stops[0].startTime);
        await expect(service.markStop('seg-1', OWNER, at, soon)).rejects.toBeInstanceOf(ForbiddenException);
        await expect(service.markStop('seg-1', SITTER, at, new Date(endedAt.getTime() + 25 * HOUR))).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        await expect(service.markStop('seg-1', SITTER, new Date(start.getTime() + 1000), soon)).rejects.toBeInstanceOf(
            NotFoundException,
        );
        toiletRows = [
            { id: 'te-0', occurred_at: new Date(Date.parse(stops[0].startTime) + 5000), latitude: null, longitude: null, source: ToiletEventSource.BUTTON, note: null, created_by_id: SITTER },
        ];
        await expect(service.markStop('seg-1', SITTER, at, soon)).rejects.toBeInstanceOf(ConflictException);
        segment.status = WalkSegmentStatus.ACTIVE;
        segment.endedAt = null;
        await expect(service.markStop('seg-1', SITTER, at, soon)).rejects.toBeInstanceOf(BadRequestException);
        expect(created).toBeNull();
    });

    it('an IMPORT note of the pet’s tracker counts for its stop, cannot be undone and blocks a new mark', async () => {
        const imported = {
            id: 'te-imp',
            occurred_at: new Date(walk.stops[1].start.getTime() + 20_000),
            latitude: null,
            longitude: null,
            source: ToiletEventSource.IMPORT,
            note: 'туалет',
            created_by_id: null,
        };
        toiletRows = [imported];
        const view = await service.getStops('seg-1', SITTER, soon);
        expect(view.stops[1].toiletIds).toEqual(['te-imp']);
        expect(view.toilets).toEqual([expect.objectContaining({ id: 'te-imp', stopIndex: 1, source: ToiletEventSource.IMPORT, canUndo: false })]);
        await expect(service.markStop('seg-1', SITTER, new Date(view.stops[1].startTime), soon)).rejects.toBeInstanceOf(
            ConflictException,
        );
        const toiletSql = query.mock.calls.map((c) => c[0]).find((sql) => sql.includes('FROM toilet_events te'));
        expect(toiletSql).toContain('te.session_id = $1');
        expect(toiletSql).toContain('te.device_id IN');
        expect(toiletSql).toContain('owned_since');
    });

    it('undo: own STOP mark within 24 h only; a button press cannot be undone here', async () => {
        const own = { id: 'te-1', occurred_at: walk.stops[0].start, latitude: null, longitude: null, source: ToiletEventSource.STOP, note: null, created_by_id: SITTER };
        toiletRows = [own];
        const view = await service.getStops('seg-1', SITTER, soon);
        expect(view.toilets[0].canUndo).toBe(true);
        expect((await service.getStops('seg-1', OWNER, soon)).toilets[0].canUndo).toBe(false);

        await expect(service.undo('seg-1', 'te-1', SITTER, new Date(endedAt.getTime() + 25 * HOUR))).rejects.toBeInstanceOf(
            ForbiddenException,
        );
        toiletRows = [{ ...own, source: ToiletEventSource.BUTTON }];
        await expect(service.undo('seg-1', 'te-1', SITTER, soon)).rejects.toBeInstanceOf(ForbiddenException);
        toiletRows = [];
        await expect(service.undo('seg-1', 'te-1', SITTER, soon)).rejects.toBeInstanceOf(NotFoundException);
        expect(deleted).toHaveLength(0);
        toiletRows = [own];
        await service.undo('seg-1', 'te-1', SITTER, soon);
        expect(deleted).toHaveLength(1);
    });
});
