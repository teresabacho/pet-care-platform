/**
 * Re-scores solutions written by another solver (e.g. Python OR-Tools) with the TypeScript
 * `evaluateRoute()` and fails if any metric differs. Guarantees that greedy and OR-Tools are
 * compared by one and the same set of rules.
 *
 *   pnpm --filter @pet-care/routing-experiments check -- \
 *     --instances data/routing/instances/car/realistic --solutions data/routing/results/realistic/ortools-10s/solutions
 */
import { readFileSync, readdirSync } from "fs";
import { join, resolve } from "path";
import {
  RouteMetrics,
  RoutingInstance,
  RoutingSolution,
  evaluateRoute,
} from "../../../apps/api/src/modules/routing";
import { REPO_ROOT, parseArgs } from "./cli";

function main(): void {
  const args = parseArgs();
  const instancesDir = resolve(REPO_ROOT, required(args, "instances"));
  const solutionsDir = resolve(REPO_ROOT, required(args, "solutions"));

  const instances = new Map<string, RoutingInstance>();
  for (const file of readdirSync(instancesDir).filter((f) =>
    f.endsWith(".json"),
  )) {
    const instance = JSON.parse(
      readFileSync(join(instancesDir, file), "utf8"),
    ) as RoutingInstance;
    instances.set(instance.id, instance);
  }

  const files = readdirSync(solutionsDir).filter((f) => f.endsWith(".json"));
  if (files.length === 0) throw new Error(`no solutions in ${solutionsDir}`);
  const errors: string[] = [];
  for (const file of files) {
    const solution = JSON.parse(
      readFileSync(join(solutionsDir, file), "utf8"),
    ) as RoutingSolution;
    const instance = instances.get(solution.instanceId);
    if (!instance) {
      errors.push(`${file}: instance ${solution.instanceId} not found`);
      continue;
    }
    const indexById = new Map(instance.clients.map((c, i) => [c.id, i + 1]));
    const order = solution.order.map((id) => indexById.get(id) ?? -1);
    const expected = evaluateRoute(instance, order).metrics;
    for (const key of Object.keys(expected) as (keyof RouteMetrics)[]) {
      if (expected[key] !== solution.metrics[key]) {
        errors.push(
          `${file}: ${key} = ${solution.metrics[key]}, evaluateRoute() gives ${expected[key]}`,
        );
      }
    }
  }

  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
  console.log(
    `${files.length} solutions match evaluateRoute() (${solutionsDir})`,
  );
}

function required(args: Map<string, string>, key: string): string {
  const value = args.get(key);
  if (!value) throw new Error(`--${key} is required`);
  return value;
}

main();
