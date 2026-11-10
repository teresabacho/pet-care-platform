import { execSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { join, resolve } from "path";

export const REPO_ROOT = resolve(__dirname, "../../..");

/** Parses `--key value` / `--flag` arguments. */
export function parseArgs(
  argv: string[] = process.argv.slice(2),
): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      args.set(key.slice(2), "true");
    } else {
      args.set(key.slice(2), next);
      i++;
    }
  }
  return args;
}

export const OSRM_URLS: Record<string, string> = {
  car: process.env.OSRM_CAR_URL ?? "http://localhost:5100",
  foot: process.env.OSRM_FOOT_URL ?? "http://localhost:5101",
};

/** data/osrm/MANIFEST.txt written by prepare-osrm.sh → provenance for instances and logs. */
export function readOsrmManifest(): Record<string, string> {
  const file = join(
    process.env.OSRM_DATA_DIR ?? join(REPO_ROOT, "data/osrm"),
    "MANIFEST.txt",
  );
  if (!existsSync(file)) return {};
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.includes("="))
    .map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)] as [string, string];
    });
  return Object.fromEntries(entries);
}

export function gitCommit(): string {
  try {
    const sha = execSync("git rev-parse --short HEAD", { cwd: REPO_ROOT })
      .toString()
      .trim();
    const dirty =
      execSync("git status --porcelain", { cwd: REPO_ROOT })
        .toString()
        .trim() !== "";
    return dirty ? `${sha}-dirty` : sha;
  } catch {
    return "unknown";
  }
}

export function hhmm(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
