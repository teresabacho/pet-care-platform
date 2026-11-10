/**
 * Generates reproducible VRPTW test days for Lviv and writes solver-ready JSON instances
 * (points snapped via OSRM /nearest, matrix via OSRM /table embedded).
 *
 *   pnpm --filter @pet-care/routing-experiments generate -- --sizes 5,10,20 --days 5 --seed 2026
 *   options: --profile car|foot  --out data/routing/instances
 *
 * Seed of a day = seed + size * 1000 + day index, so adding sizes or days never changes
 * the already generated ones.
 */
import { mkdirSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import {
  LVIV_RESIDENTIAL_AREAS,
  OsrmClient,
  buildInstance,
  generateDayDraft,
} from "../../../apps/api/src/modules/routing";
import {
  OSRM_URLS,
  REPO_ROOT,
  gitCommit,
  parseArgs,
  readOsrmManifest,
} from "./cli";

async function main(): Promise<void> {
  const args = parseArgs();
  const sizes = (args.get("sizes") ?? "5,10,20").split(",").map(Number);
  const days = Number(args.get("days") ?? 5);
  const baseSeed = Number(args.get("seed") ?? 2026);
  const profile = args.get("profile") ?? "car";
  const outDir = resolve(
    REPO_ROOT,
    args.get("out") ?? `data/routing/instances/${profile}`,
  );
  const osrm = new OsrmClient({
    baseUrl: args.get("osrm") ?? OSRM_URLS[profile],
    profile,
  });
  const dataset = {
    ...readOsrmManifest(),
    osrm_profile: profile,
    git_commit: gitCommit(),
  };

  mkdirSync(outDir, { recursive: true });
  for (const size of sizes) {
    for (let day = 0; day < days; day++) {
      const seed = baseSeed + size * 1000 + day;
      const draft = generateDayDraft({
        size,
        seed,
        areas: LVIV_RESIDENTIAL_AREAS,
      });
      let maxSnap = 0;
      const instance = await buildInstance(draft, {
        snap: async (point) => {
          const snapped = await osrm.nearest(point);
          maxSnap = Math.max(maxSnap, snapped.distance);
          return snapped;
        },
        matrix: (points) => osrm.table(points),
        dataset,
      });
      instance.meta.createdAt = new Date().toISOString();
      const file = join(outDir, `${instance.id}.json`);
      writeFileSync(file, JSON.stringify(instance, null, 2) + "\n");
      console.log(
        `${instance.id}: ${size} clients, max snap ${maxSnap.toFixed(0)} m → ${file}`,
      );
    }
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
