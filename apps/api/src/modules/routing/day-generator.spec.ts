import {
  buildInstance,
  createRng,
  generateDayDraft,
  randomPointInArea,
} from './day-generator';
import { LVIV_RESIDENTIAL_AREAS, ResidentialArea } from './lviv-areas';
import { GeoPoint, TravelMatrix } from './routing.types';

const H = 3600;

function metresBetween(a: GeoPoint, b: GeoPoint): number {
  const dLat = (b.lat - a.lat) * 111_320;
  const dLng = (b.lng - a.lng) * 111_320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dLat, dLng);
}

const fakeMatrix = async (points: GeoPoint[]): Promise<TravelMatrix> => {
  const m = points.map((a) =>
    points.map((b) => Math.round(metresBetween(a, b))),
  );
  return { durations: m, distances: m, source: 'manual' };
};

describe('createRng', () => {
  it('repeats the same sequence for the same seed and stays in [0, 1)', () => {
    const a = createRng(42);
    const b = createRng(42);
    const xs = Array.from({ length: 100 }, () => a());
    expect(Array.from({ length: 100 }, () => b())).toEqual(xs);
    expect(xs.every((x) => x >= 0 && x < 1)).toBe(true);
    expect(createRng(43)()).not.toBe(xs[0]);
  });
});

describe('randomPointInArea', () => {
  it('samples inside the area radius', () => {
    const rng = createRng(1);
    const area: ResidentialArea = {
      name: 'X',
      district: 'Y',
      center: { lat: 49.84, lng: 24.03 },
      radius: 500,
    };
    for (let i = 0; i < 500; i++) {
      expect(
        metresBetween(area.center, randomPointInArea(rng, area)),
      ).toBeLessThanOrEqual(501);
    }
  });
});

describe('generateDayDraft', () => {
  const config = { size: 20, seed: 7, areas: LVIV_RESIDENTIAL_AREAS };

  it('is reproducible for a seed and differs between seeds', () => {
    expect(generateDayDraft(config)).toEqual(generateDayDraft(config));
    expect(generateDayDraft({ ...config, seed: 8 }).clients).not.toEqual(
      generateDayDraft(config).clients,
    );
  });

  it('creates the requested number of clients with valid windows and walk lengths', () => {
    const draft = generateDayDraft(config);
    const shift = { start: 8 * H, end: 21 * H };

    expect(draft.id).toBe('lviv-n20-s7');
    expect(draft.depot.shift).toEqual(shift);
    expect(draft.clients).toHaveLength(20);
    expect(new Set(draft.clients.map((c) => c.id)).size).toBe(20);
    for (const c of draft.clients) {
      expect([1800, 2700, 3600]).toContain(c.serviceDuration);
      expect([3600, 7200, 10800]).toContain(
        c.timeWindow.end - c.timeWindow.start,
      );
      expect(c.timeWindow.start % 1800).toBe(0);
      expect(c.timeWindow.start).toBeGreaterThanOrEqual(shift.start);
      // a service that starts at the window end still finishes within the shift
      expect(c.timeWindow.end + c.serviceDuration).toBeLessThanOrEqual(
        shift.end,
      );
      const area = LVIV_RESIDENTIAL_AREAS.find(
        (a) => a.name === c.area,
      ) as ResidentialArea;
      expect(metresBetween(area.center, c.location)).toBeLessThanOrEqual(
        area.radius + 1,
      );
    }
  });

  it('respects custom parameters', () => {
    const draft = generateDayDraft({
      ...config,
      size: 5,
      shift: { start: 9 * H, end: 12 * H },
      serviceDurationsMin: [30],
      windowWidthsMin: [60],
      windowStepMin: 60,
    });
    // latest window start = 12:00 − 30 min − 60 min = 10:30 → grid 09:00, 10:00
    for (const c of draft.clients)
      expect([9 * H, 10 * H]).toContain(c.timeWindow.start);
    expect(draft.clients.every((c) => c.serviceDuration === 1800)).toBe(true);
  });

  it('fails when the shift cannot fit a window and a walk', () => {
    expect(() =>
      generateDayDraft({ ...config, shift: { start: 8 * H, end: 9 * H } }),
    ).toThrow('shift is too short');
  });
});

describe('buildInstance', () => {
  it('snaps every point and builds the matrix with the depot first', async () => {
    const draft = generateDayDraft({
      size: 3,
      seed: 1,
      areas: LVIV_RESIDENTIAL_AREAS,
    });
    const snapped = (p: GeoPoint) => ({ lat: p.lat + 0.001, lng: p.lng });
    const matrix = jest.fn(fakeMatrix);

    const instance = await buildInstance(draft, {
      snap: async (p) => ({ location: snapped(p), distance: 111 }),
      matrix,
      dataset: { source: 'test' },
    });

    expect(matrix).toHaveBeenCalledWith([
      snapped(draft.depot.location),
      ...draft.clients.map((c) => snapped(c.location)),
    ]);
    expect(instance.depot.location).toEqual(snapped(draft.depot.location));
    expect(instance.clients.map((c) => c.timeWindow)).toEqual(
      draft.clients.map((c) => c.timeWindow),
    );
    expect(instance.matrix.durations).toHaveLength(4);
    expect(instance.meta).toMatchObject({
      size: 3,
      seed: 1,
      dataset: { source: 'test' },
    });
  });

  it('rejects a matrix of the wrong size', async () => {
    const draft = generateDayDraft({
      size: 3,
      seed: 1,
      areas: LVIV_RESIDENTIAL_AREAS,
    });
    await expect(
      buildInstance(draft, {
        matrix: async (points) => fakeMatrix(points.slice(1)),
      }),
    ).rejects.toThrow('matrix must be 4x4');
  });
});
