import { evaluateRoute } from './evaluate-route';
import { H, MIN, lineInstance } from './test-instances';

describe('evaluateRoute', () => {
  it('computes the timeline, distance and travel time of an on-time route', () => {
    const instance = lineInstance([{ pos: 1 }, { pos: 2 }, { pos: 3 }]);
    const result = evaluateRoute(instance, [1, 2, 3]);

    expect(
      result.stops.map((s) => [s.arrival, s.serviceStart, s.serviceEnd]),
    ).toEqual([
      [8 * H + 10 * MIN, 8 * H + 10 * MIN, 8 * H + 40 * MIN],
      [8 * H + 50 * MIN, 8 * H + 50 * MIN, 9 * H + 20 * MIN],
      [9 * H + 30 * MIN, 9 * H + 30 * MIN, 10 * H],
    ]);
    expect(result.returnArrival).toBe(10 * H + 30 * MIN);
    expect(result.metrics).toMatchObject({
      totalDistance: 6000,
      totalTravelTime: 60 * MIN,
      totalWait: 0,
      totalService: 90 * MIN,
      violatedWindows: 0,
      totalLateness: 0,
      departure: 8 * H,
      routeEnd: 10 * H + 30 * MIN,
      overtime: 0,
    });
  });

  it('waits for an early arrival and leaves the depot just in time for the first client', () => {
    const instance = lineInstance([
      { pos: 1, window: { start: 9 * H, end: 10 * H } },
      { pos: 2, window: { start: 11 * H, end: 12 * H } },
    ]);
    const result = evaluateRoute(instance, [1, 2]);

    expect(result.metrics.departure).toBe(8 * H + 50 * MIN);
    expect(result.stops[0]).toMatchObject({
      arrival: 9 * H,
      wait: 0,
      lateness: 0,
    });
    // leaves c1 at 09:30, arrives 09:40, waits until 11:00
    expect(result.stops[1]).toMatchObject({
      arrival: 9 * H + 40 * MIN,
      serviceStart: 11 * H,
      wait: 80 * MIN,
    });
    expect(result.metrics.totalWait).toBe(80 * MIN);
  });

  it('counts violated windows, lateness and overtime', () => {
    const instance = lineInstance(
      [
        { pos: 1, window: { start: 8 * H, end: 8 * H + 20 * MIN } },
        { pos: 1, window: { start: 8 * H, end: 8 * H + 20 * MIN } },
      ],
      { shift: { start: 8 * H, end: 9 * H } },
    );
    const result = evaluateRoute(instance, [1, 2]);

    // c2 starts right after c1 (same position): 08:40 → 20 min late
    expect(result.metrics.violatedWindows).toBe(1);
    expect(result.metrics.totalLateness).toBe(20 * MIN);
    expect(result.metrics.maxLateness).toBe(20 * MIN);
    // back home 09:10 + 10 min = 09:20 → 20 min overtime
    expect(result.metrics.overtime).toBe(20 * MIN);
  });

  it('does not add the return leg when returnToDepot is false', () => {
    const instance = lineInstance([{ pos: 2 }], { returnToDepot: false });
    const result = evaluateRoute(instance, [1]);

    expect(result.returnArrival).toBeNull();
    expect(result.metrics.totalDistance).toBe(2000);
    expect(result.metrics.routeEnd).toBe(8 * H + 50 * MIN);
  });

  it('rejects orders that are not a permutation of the clients', () => {
    const instance = lineInstance([{ pos: 1 }, { pos: 2 }]);
    expect(() => evaluateRoute(instance, [1])).toThrow('exactly once');
    expect(() => evaluateRoute(instance, [1, 1])).toThrow('exactly once');
    expect(() => evaluateRoute(instance, [0, 1])).toThrow('exactly once');
  });
});
