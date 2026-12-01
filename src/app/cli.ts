/**
 * mischief-og-motion CLI.
 *
 *   npm run motion                         build loops for every image in motion.config.json
 *   npm run motion -- --dry-run            list what would be made and what it would cost; sends nothing
 *   npm run motion -- --only wanderer      just these names (repeat --only)
 *   npm run motion -- --retry-failed       pay for a new try of clips that failed before
 *   npm run motion -- --strict             exit 1 when any image stayed still (default: exit 0, the build goes on)
 *   npm run motion -- --config other.json
 *   npm run motion:status                  every clip in the cache with its cost, and the total
 */

import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { build } from "./build.ts";
import { loadCache, spentUsd, totalSpent } from "./cache.ts";
import { hasFfmpeg } from "./media.ts";
import { loadConfig } from "./targets.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string", default: "motion.config.json" },
    "dry-run": { type: "boolean", default: false },
    "retry-failed": { type: "boolean", default: false },
    strict: { type: "boolean", default: false },
    only: { type: "string", multiple: true },
  },
});

const money = (n: number | null) => (n === null ? "cost unknown" : `$${n.toFixed(3)}`);

async function main() {
  const command = positionals[0] ?? "build";
  const config = await loadConfig(values.config!);

  if (command === "status") {
    const cache = await loadCache(config.cacheFile ?? "motion-cache.json");
    const entries = Object.values(cache.entries).sort((a, b) => a.at.localeCompare(b.at));
    if (!entries.length) return console.log("No clips yet.");
    for (const e of entries) {
      console.log(`${e.state.padEnd(9)} ${e.name.padEnd(24)} ${money(spentUsd(e)).padStart(10)}  ${e.wallTimeS ?? "-"} s  ${e.key}  ${e.error ?? e.gif ?? ""}`);
    }
    console.log(`total ${money(totalSpent(cache))} over ${entries.length} clip${entries.length === 1 ? "" : "s"}`);
    return;
  }
  if (command !== "build") throw new Error(`Unknown command ${command}. Use build or status.`);

  if (!values["dry-run"] && !hasFfmpeg()) {
    console.log("ffmpeg is not installed, so no loops can be made. Keeping every still. Install ffmpeg (brew install ffmpeg) and run again.");
    process.exitCode = values.strict ? 1 : 0;
    return;
  }

  const started = Date.now();
  const report = await build({
    config,
    dryRun: values["dry-run"],
    retryFailed: values["retry-failed"],
    only: values.only,
    log: (l) => console.log(l),
  });
  if (values["dry-run"]) {
    console.log(`Dry run: nothing sent. A real run costs about ${money(report.plannedUsd)}.`);
    return;
  }
  for (const s of report.still) console.log(`  still ${s.name}: ${s.reason}`);
  console.log(
    `Made ${report.made.length}, resumed ${report.resumed.length}, cached ${report.cached.length}, still ${report.still.length}. ` +
      `This build ${money(report.spentUsd)}, ${((Date.now() - started) / 1000).toFixed(1)} s. All clips so far ${money(report.totalUsd)}.`,
  );
  if (report.made.length || report.resumed.length) console.log("Commit motion-cache.json and the new files in the output folder, so nobody pays for these again.");
  if (values.strict && report.still.length) process.exitCode = 1;
}

main().catch((err) => {
  // Only a broken config or cache file gets here (API and ffmpeg problems keep the still
  // and are reported above), so fail loudly: it will not fix itself on the next build.
  console.error(`motion: ${(err as Error).message}`);
  process.exitCode = 1;
});
