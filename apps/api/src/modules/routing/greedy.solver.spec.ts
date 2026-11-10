import { greedyOrder, solveGreedy } from './greedy.solver';
import { H, MIN, lineInstance, manualInstance } from './test-instances';

describe('solveGreedy', () => {
  it('visits the nearest client first when all windows are wide', () => {
    const instance = lineInstance([{ pos: 3 }, { pos: 1 }, { pos: 2 }]);
    const solution = solveGreedy(instance);

    expect(solution.order).toEqual(['c2', 'c3', 'c1']);
    expect(solution.metrics.totalDistance).toBe(6000);
    expect(solution.metrics.violatedWindows).toBe(0);
    expect(solution.solver).toMatchObject({
      name: 'greedy-nearest',
      params: { criterion: 'nearest' },
    });
    expect(solution.stops).toHaveLength(3);
    expect(solution.computeTimeMs).toBeGreaterThanOrEqual(0);
  });

  it('serves a client late (and counts it) when no feasible client is left', () => {
    // both clients 10 min from home and 10 min from each other, windows close at 08:20
    const window = { start: 8 * H, end: 8 * H + 20 * MIN };
    const d = 10 * MIN;
    const instance = manualInstance(
      [{ window }, { window }],
      [
        [0, d, d],
        [d, 0, d],
        [d, d, 0],
      ],
    );
    const solution = solveGreedy(instance);

    expect(solution.order).toEqual(['c1', 'c2']); // tie → lower index
    // c1 08:10–08:40, c2 arrives 08:50 → 30 min late
    expect(solution.metrics.violatedWindows).toBe(1);
    expect(solution.metrics.totalLateness).toBe(30 * MIN);
  });

  it('when everything is already late, picks the least late client', () => {
    const instance = lineInstance([
      { pos: 3, window: { start: 8 * H, end: 8 * H } }, // arrival 08:30 → 30 min late
      { pos: 3, window: { start: 8 * H, end: 8 * H + 10 * MIN } }, // 20 min late
    ]);
    expect(greedyOrder(instance, 'nearest')).toEqual([2, 1]);
  });

  it('nearest waits for a close client that opens late; earliest serves the urgent one first', () => {
    // c1: 5 min away, opens at 12:00. c2: 20 min away, must start by 09:00. c1↔c2: 15 min.
    const instance = manualInstance(
      [
        { window: { start: 12 * H, end: 14 * H } },
        { window: { start: 8 * H, end: 9 * H } },
      ],
      [
        [0, 5 * MIN, 20 * MIN],
        [5 * MIN, 0, 15 * MIN],
        [20 * MIN, 15 * MIN, 0],
      ],
    );

    const nearest = solveGreedy(instance, { criterion: 'nearest' });
    expect(nearest.order).toEqual(['c1', 'c2']);
    expect(nearest.metrics.violatedWindows).toBe(1);
    // c1 12:00–12:30, c2 arrives 12:45 → 3 h 45 min late
    expect(nearest.metrics.totalLateness).toBe(3 * H + 45 * MIN);

    const earliest = solveGreedy(instance, { criterion: 'earliest' });
    expect(earliest.order).toEqual(['c2', 'c1']);
    expect(earliest.metrics.violatedWindows).toBe(0);
    expect(earliest.solver.name).toBe('greedy-earliest');
  });

  it('skips a closer client whose window is already closed in favour of a feasible one', () => {
    const instance = lineInstance([
      { pos: 1, window: { start: 8 * H, end: 8 * H + 5 * MIN } }, // arrival 08:10 → infeasible
      { pos: 2, window: { start: 8 * H, end: 10 * H } },
    ]);
    expect(greedyOrder(instance, 'nearest')).toEqual([2, 1]);
  });

  it('is deterministic', () => {
    const instance = lineInstance([
      { pos: 2 },
      { pos: -2 },
      { pos: 1 },
      { pos: -1 },
    ]);
    expect(solveGreedy(instance).order).toEqual(solveGreedy(instance).order);
  });
});
