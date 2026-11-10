/**
 * Runs the greedy VRPTW baseline on every instance in a folder and writes
 * per-instance solutions (JSON), a per-instance CSV and a per-size summary (CSV + markdown).
 *
 *   pnpm --filter @pet-care/routing-experiments greedy -- --in data/routing/instances/car --out data/routing/results/greedy
 *   options: --criteria nearest,earliest  --repeats 30 --batch 200
 *
 * Compute time: after a warm-up over all instances (JIT), each instance is solved in
 * `repeats` batches of `batch` runs; the reported time is the median of the per-run batch means.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import {
  GreedyCriterion,
  RoutingInstance,
  RoutingSolution,
  solveGreedy,
} from "../../../apps/api/src/modules/routing";
import { REPO_ROOT, gitCommit, hhmm, parseArgs } from "./cli";

interface Row {
  instance: string;
  size: number;
  seed: number;
  solver: string;
  distance_km: number;
  travel_min: number;
  wait_min: number;
  violated_windows: number;
  lateness_min: number;
  max_lateness_min: number;
  route_end: string;
  overtime_min: number;
  compute_ms: number;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const inDir = resolve(
    REPO_ROOT,
    args.get("in") ?? "data/routing/instances/car",
  );
  const outDir = resolve(
    REPO_ROOT,
    args.get("out") ?? "data/routing/results/greedy",
  );
  const criteria = (args.get("criteria") ?? "nearest,earliest").split(
    ",",
  ) as GreedyCriterion[];
  const repeats = Number(args.get("repeats") ?? 30);
  const batch = Number(args.get("batch") ?? 200);

  const files = readdirSync(inDir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  if (files.length === 0) throw new Error(`no instances in ${inDir}`);
  mkdirSync(join(outDir, "solutions"), { recursive: true });

  const instances = files.map(
    (file) =>
      JSON.parse(readFileSync(join(inDir, file), "utf8")) as RoutingInstance,
  );
  for (let w = 0; w < 200; w++) {
    for (const instance of instances) {
      for (const criterion of criteria) solveGreedy(instance, { criterion });
    }
  }

  const rows: Row[] = [];
  for (const instance of instances) {
    for (const criterion of criteria) {
      const times: number[] = [];
      let solution: RoutingSolution | null = null;
      for (let r = 0; r < repeats; r++) {
        const startedAt = process.hrtime.bigint();
        for (let b = 0; b < batch; b++) {
          solution = solveGreedy(instance, { criterion });
        }
        times.push(Number(process.hrtime.bigint() - startedAt) / 1e6 / batch);
      }
      const final = solution as RoutingSolution;
      final.computeTimeMs = median(times);
      writeFileSync(
        join(outDir, "solutions", `${instance.id}.${final.solver.name}.json`),
        JSON.stringify(final, null, 2) + "\n",
      );
      const m = final.metrics;
      rows.push({
        instance: instance.id,
        size: instance.clients.length,
        seed: instance.meta.seed ?? -1,
        solver: final.solver.name,
        distance_km: round(m.totalDistance / 1000, 2),
        travel_min: round(m.totalTravelTime / 60, 1),
        wait_min: round(m.totalWait / 60, 1),
        violated_windows: m.violatedWindows,
        lateness_min: round(m.totalLateness / 60, 1),
        max_lateness_min: round(m.maxLateness / 60, 1),
        route_end: hhmm(m.routeEnd),
        overtime_min: round(m.overtime / 60, 1),
        compute_ms: round(final.computeTimeMs, 6),
      });
    }
  }

  writeFileSync(join(outDir, "greedy-runs.csv"), toCsv(rows));
  const summary = summarize(rows);
  writeFileSync(join(outDir, "greedy-summary.csv"), toCsv(summary));
  writeFileSync(
    join(outDir, "run-info.json"),
    JSON.stringify(
      {
        inDir,
        criteria,
        repeats,
        batch,
        warmupRounds: 200,
        node: process.version,
        gitCommit: gitCommit(),
        finishedAt: new Date().toISOString(),
      },
      null,
      2,
    ) + "\n",
  );

  console.log(markdownTable(summary));
  console.log(`\n${rows.length} runs → ${outDir}`);
}

type SummaryRow = Record<string, string | number>;

function summarize(rows: Row[]): SummaryRow[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.size}|${row.solver}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()]
    .sort(
      (a, b) => a[0].size - b[0].size || a[0].solver.localeCompare(b[0].solver),
    )
    .map((group) => ({
      size: group[0].size,
      solver: group[0].solver,
      days: group.length,
      distance_km_mean: round(mean(group.map((r) => r.distance_km)), 2),
      travel_min_mean: round(mean(group.map((r) => r.travel_min)), 1),
      wait_min_mean: round(mean(group.map((r) => r.wait_min)), 1),
      violated_windows_mean: round(
        mean(group.map((r) => r.violated_windows)),
        2,
      ),
      violated_share_pct: round(
        (100 * sum(group.map((r) => r.violated_windows))) /
          sum(group.map((r) => r.size)),
        1,
      ),
      lateness_min_mean: round(mean(group.map((r) => r.lateness_min)), 1),
      overtime_min_mean: round(mean(group.map((r) => r.overtime_min)), 1),
      compute_ms_median: round(median(group.map((r) => r.compute_ms)), 6),
    }));
}

function markdownTable(rows: SummaryRow[]): string {
  const keys = Object.keys(rows[0]);
  return [
    `| ${keys.join(" | ")} |`,
    `| ${keys.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${keys.map((k) => row[k]).join(" | ")} |`),
  ].join("\n");
}

function toCsv(rows: object[]): string {
  const records = rows as Record<string, unknown>[];
  const keys = Object.keys(records[0]);
  return (
    [
      keys.join(","),
      ...records.map((r) => keys.map((k) => String(r[k])).join(",")),
    ].join("\n") + "\n"
  );
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => sum(xs) / xs.length;
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
const round = (x: number, digits: number) =>
  Math.round(x * 10 ** digits) / 10 ** digits;

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
