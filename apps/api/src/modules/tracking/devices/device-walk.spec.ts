import { DeviceType } from '@pet-care/shared';
import {
    chooseWalkTargets,
    FeedingDevice,
    KNOTS_TO_MS,
    mayFeed,
    sourceOf,
    trackPointIdFor,
    WalkCandidate,
} from './device-walk.policy';
import { DevicePositionsListener } from './device-positions.listener';
import { DevicePoint, DeviceWalkResolver, ResolvableDevice } from './device-walk.resolver';
import { DeviceFeedService } from './device-feed.service';
import { LivePointInput, TrackingGateway } from '../tracking.gateway';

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

describe('mayFeed (TRACKER > PHONE > BROWSER)', () => {
    it.each([
        ['TRACKER', null, true],
        ['TRACKER', 'PHONE', true],
        ['TRACKER', 'TRACKER', true],
        ['PHONE', null, true],
        ['PHONE', 'PHONE', true],
        ['PHONE', 'TRACKER', false],
        ['BROWSER', null, true],
        ['BROWSER', 'PHONE', false],
        ['BROWSER', 'TRACKER', false],
    ] as const)('%s while %s feeds → %s', (source, current, expected) => {
        expect(mayFeed(source, current)).toBe(expected);
    });
});

describe('helpers', () => {
    it('sourceOf maps device types', () => {
        expect(sourceOf(DeviceType.TRACKER)).toBe('TRACKER');
        expect(sourceOf(DeviceType.PHONE)).toBe('PHONE');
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
    const device: ResolvableDevice = { id: 'dev-1', ...tracker };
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

    function setup(opts: { targets?: WalkCandidate[]; claim?: boolean; points?: DevicePoint[] } = {}) {
        const published: LivePointInput[] = [];
        const resolver = {
            findDevice: jest.fn().mockResolvedValue(device),
            resolve: jest.fn().mockResolvedValue(opts.targets ?? [target]),
            latestPositions: jest.fn().mockResolvedValue(opts.points ?? []),
        };
        const feed = { claim: jest.fn().mockResolvedValue(opts.claim ?? true) };
        const gateway = { publishPoint: jest.fn(async (p: LivePointInput) => void published.push(p)) };
        const listener = new DevicePositionsListener(
            resolver as unknown as DeviceWalkResolver,
            feed as unknown as DeviceFeedService,
            gateway as unknown as TrackingGateway,
        );
        return { listener, resolver, feed, gateway, published };
    }

    it('publishes fixes taken during the walk to its segment, with a stable id and m/s speed', async () => {
        const { listener, published, feed } = setup({
            points: [point('early', '2026-11-12T09:59:00Z'), point('p1', '2026-11-12T10:00:30Z')],
        });
        expect(await listener.handle({ deviceId: 'dev-1', inserted: 2 })).toBe(1);
        expect(feed.claim).toHaveBeenCalledWith('sess', 'TRACKER');
        expect(published).toEqual([
            expect.objectContaining({
                id: trackPointIdFor('p1', 'sess'),
                sessionId: 'sess',
                walkSegmentId: 'seg',
                timestamp: '2026-11-12T10:00:30.000Z',
                source: 'TRACKER',
                speed: 2 * KNOTS_TO_MS,
            }),
        ]);
    });

    it('does nothing outside a walk', async () => {
        const { listener, resolver, gateway } = setup({ targets: [] });
        expect(await listener.handle({ deviceId: 'dev-1', inserted: 3 })).toBe(0);
        expect(resolver.latestPositions).not.toHaveBeenCalled();
        expect(gateway.publishPoint).not.toHaveBeenCalled();
    });

    it('a phone yields to the tracker that feeds the session', async () => {
        const { listener, gateway } = setup({ claim: false, points: [point('p1', '2026-11-12T10:01:00Z')] });
        expect(await listener.handle({ deviceId: 'dev-1', inserted: 1 })).toBe(0);
        expect(gateway.publishPoint).not.toHaveBeenCalled();
    });

    it('errors never escape the event handler', async () => {
        const { listener, resolver } = setup();
        resolver.resolve.mockRejectedValue(new Error('db down'));
        await expect(listener.onPositionsReceived({ deviceId: 'dev-1', inserted: 1 })).resolves.toBeUndefined();
    });
});
