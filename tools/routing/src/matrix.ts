/**
 * Prints the OSRM travel-time / distance matrix for N points in Lviv.
 *
 *   pnpm --filter @pet-care/routing-experiments matrix -- --n 5 --seed 1
 *   pnpm --filter @pet-care/routing-experiments matrix -- --points "49.8419,24.0315;49.7955,24.0555"
 *   ... --profile foot   (default car)   ... --json
 */
import {
  GeoPoint,
  LVIV_RESIDENTIAL_AREAS,
  OsrmClient,
  createRng,
  randomPointInArea,
} from "../../../apps/api/src/modules/routing";
import { OSRM_URLS, parseArgs } from "./cli";

async function main(): Promise<void> {
  const args = parseArgs();
  const profile = args.get("profile") ?? "car";
  const osrm = new OsrmClient({
    baseUrl: args.get("osrm") ?? OSRM_URLS[profile],
    profile,
  });

  let points: GeoPoint[];
  const raw = args.get("points");
  if (raw) {
    points = raw.split(";").map((pair) => {
      const [lat, lng] = pair.split(",").map(Number);
      return { lat, lng };
    });
  } else {
    const rng = createRng(Number(args.get("seed") ?? 1));
    const n = Number(args.get("n") ?? 5);
    points = Array.from({ length: n }, () =>
      randomPointInArea(
        rng,
        LVIV_RESIDENTIAL_AREAS[
          Math.floor(rng() * LVIV_RESIDENTIAL_AREAS.length)
        ],
      ),
    );
  }

  const matrix = await osrm.table(points);
  if (args.has("json")) {
    console.log(JSON.stringify({ points, ...matrix }, null, 2));
    return;
  }
  console.log(`OSRM ${profile}, ${points.length} points`);
  points.forEach((p, i) =>
    console.log(`  [${i}] ${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`),
  );
  console.log("\nTravel time, min");
  matrix.durations.forEach((row, i) =>
    console.log(
      `  [${i}] ${row.map((s) => (s / 60).toFixed(1).padStart(6)).join("")}`,
    ),
  );
  console.log("\nDistance, km");
  matrix.distances.forEach((row, i) =>
    console.log(
      `  [${i}] ${row.map((m) => (m / 1000).toFixed(2).padStart(7)).join("")}`,
    ),
  );
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
