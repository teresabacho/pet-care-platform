import { DeviceType, pickMainSource, TrackPointSource } from '@pet-care/shared';
import {
    chooseWalkTargets,
    FeedingDevice,
    KNOTS_TO_MS,
    sourceOf,
    trackPointIdFor,
    WalkCandidate,
} from './device-walk.policy';
import { DevicePositionsListener } from './device-positions.listener';
import { DevicePoint, DeviceWalkResolver, ResolvableDevice } from './device-walk.resolver';
import { DeviceFeedService } from './device-feed.service';
import { LivePointInput, TrackingGateway } from '../tracking.gateway';

const { TRACKER, PHONE, BROWSER } = TrackPointSource;

const walk = (segmentId: string, startedAt: string, sessionId = `s-${segmentId}`): WalkCandidate => ({
    bookingId: `b-${segmentId}`,
    sessionId,
    segmentId,
    segmentStartedAt: new Date(startedAt),
});

const tracker: FeedingDevice = { type: DeviceType.TRACKER, userId: 'owner', petId: 'pet', isActive: true };
const phone: FeedingDevice = { type: DeviceType.PHONE, userId: 'caretaker', petId: null, isActive: true };

describe('chooseWalkTargets', () => {
    const older = walk('a', '2026-11-12T09:00:00Z');
    const newer = walk('b', '2026-11-12T10:00:00Z');

    it('tracker → the one walk of its pet; several → the walk started last', () => {
        expect(chooseWalkTargets(tracker, [older])).toEqual([older]);
        expect(chooseWalkTargets(tracker, [older, newer])).toEqual([newer]);
        expect(chooseWalkTargets(tracker, [newer, older])).toEqual([newer]);
    });

    it('ties are broken by segment id, so the result never depends on SQL row order', () => {
        const x = walk('x', '2026-11-12T10:00:00Z');
        const y = walk('y', '2026-11-12T10:00:00Z');
        expect(chooseWalkTargets(tracker, [y, x])).toEqual([x]);
        expect(chooseWalkTargets(tracker, [x, y])).toEqual([x]);
    });

    it('phone → every walk the caretaker runs now (group walk)', () => {
        expect(chooseWalkTargets(phone, [older, newer])).toEqual([newer, older]);
    });

    it('nothing for a free, inactive or pet-less device, or without a running walk', () => {
        expect(chooseWalkTargets({ ...tracker, userId: null }, [older])).toEqual([]);
        expect(chooseWalkTargets({ ...tracker, isActive: false }, [older])).toEqual([]);
        expect(chooseWalkTargets({ ...tracker, petId: null }, [older])).toEqual([]);
        expect(chooseWalkTargets({ ...phone, userId: null }, [older])).toEqual([]);
        expect(chooseWalkTargets(tracker, [])).toEqual([]);
    });
});

describe('pickMainSource (tracker > phone > browser)', () => {
    it.each([
        [{ TRACKER: 10, PHONE: 12 }, TRACKER],
        [{ PHONE: 12, BROWSER: 30 }, PHONE],
        [{ BROWSER: 3 }, BROWSER],
        // A single tracker point is no line yet: the phone line counts.
        [{ TRACKER: 1, PHONE: 5 }, PHONE],
        // No line anywhere: the best source that has a point.
        [{ TRACKER: 1, PHONE: 1 }, TRACKER],
        [{}, null],
    ] as const)('%j → %s', (counts, expected) => {
        expect(pickMainSource(counts)).toBe(expected);
    });
});

describe('helpers', () => {
    it('sourceOf maps device types', () => {
        expect(sourceOf(DeviceType.TRACKER)).toBe(TRACKER);
        expect(sourceOf(DeviceType.PHONE)).toBe(PHONE);
    });

    it('trackPointIdFor is a stable UUID per (row, session)', () => {
        const a = trackPointIdFor('row-1', 'session-1');
        expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        expect(trackPointIdFor('row-1', 'session-1')).toBe(a);
        expect(trackPointIdFor('row-1', 'session-2')).not.toBe(a);
        expect(trackPointIdFor('row-2', 'session-1')).not.toBe(a);
    });

    it('knots → m/s', () => {
        expect(10 * KNOTS_TO_MS).toBeCloseTo(5.144, 3);
    });
});

describe('DevicePositionsListener', () => {
    const walkStart = '2026-11-12T10:00:00Z';
    const target = walk('seg', walkStart, 'sess');
    const point = (id: string, iso: string): DevicePoint => ({
        positionId: id,
        fixTime: new Date(iso),
        lat: 49.8,
        lng: 24.0,
        altitude: null,
        speedKnots: 2,
    });

    function setup(device: ResolvableDevice, opts: { targets?: WalkCandidate[]; points?: DevicePoint[] } = {}) {
        const published: LivePointInput[] = [];
        const resolver = {
            findDevice: jest.fn().mockResolvedValue(device),
            resolve: jest.fn().mockResolvedValue(opts.targets ?? [target]),
            latestPositions: jest.fn().mockResolvedValue(opts.points ?? []),
        };
        const feed = { mark: jest.fn().mockResolvedValue(undefined) };
        const gateway = { publishPoint: jest.fn(async (p: LivePointInput) => void published.push(p)) };
        const listener = new DevicePositionsListener(
            resolver as unknown as DeviceWalkResolver,
            feed as unknown as DeviceFeedService,
            gateway as unknown as TrackingGateway,
        );
        return { listener, resolver, feed, gateway, published };
    }

    it('publishes fixes taken during the walk to its segment, with a stable id, m/s speed and source', async () => {
        const { listener, published, feed } = setup(
            { id: 'dev-1', ...tracker },
            { points: [point('early', '2026-11-12T09:59:00Z'), point('p1', '2026-11-12T10:00:30Z')] },
        );
        expect(await listener.handle({ deviceId: 'dev-1', inserted: 2 })).toBe(1);
        expect(feed.mark).toHaveBeenCalledWith('sess', TRACKER);
        expect(published).toEqual([
            expect.objectContaining({
                id: trackPointIdFor('p1', 'sess'),
                sessionId: 'sess',
                walkSegmentId: 'seg',
                timestamp: '2026-11-12T10:00:30.000Z',
                source: TRACKER,
                speed: 2 * KNOTS_TO_MS,
            }),
        ]);
    });

    it('a phone feeds the walk too, as its own source (no priority between devices)', async () => {
        const { listener, published, feed } = setup(
            { id: 'phone-1', ...phone },
            { points: [point('p2', '2026-11-12T10:01:00Z')] },
        );
        expect(await listener.handle({ deviceId: 'phone-1', inserted: 1 })).toBe(1);
        expect(feed.mark).toHaveBeenCalledWith('sess', PHONE);
        expect(published[0]).toMatchObject({ source: PHONE, walkSegmentId: 'seg' });
    });

    it('does nothing outside a walk', async () => {
        const { listener, resolver, gateway, feed } = setup({ id: 'dev-1', ...tracker }, { targets: [] });
        expect(await listener.handle({ deviceId: 'dev-1', inserted: 3 })).toBe(0);
        expect(resolver.latestPositions).not.toHaveBeenCalled();
        expect(gateway.publishPoint).not.toHaveBeenCalled();
        expect(feed.mark).not.toHaveBeenCalled();
    });

    it('errors never escape the event handler', async () => {
        const { listener, resolver } = setup({ id: 'dev-1', ...tracker });
        resolver.resolve.mockRejectedValue(new Error('db down'));
        await expect(listener.onPositionsReceived({ deviceId: 'dev-1', inserted: 1 })).resolves.toBeUndefined();
    });
});
