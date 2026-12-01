/**
 * The demo: animates the sample hero image in motion.config.json (3 s at 480p, $0.015)
 * and writes the loop, GIF and poster to media/motion/.
 *
 *   npm run make-still -- samples/wanderer   once, about $0.14: makes samples/wanderer.png from wanderer.still.txt
 *   npm run test-run                          about $0.015; a second run is free (cached)
 */

import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (!existsSync("samples/wanderer.png")) {
  console.log("samples/wanderer.png is not there yet. Make it first (one paid image call, about $0.14):");
  console.log("  npm run make-still -- samples/wanderer");
  process.exit(1);
}
process.exit(spawnSync("npx", ["tsx", "src/app/cli.ts", "build", "--strict"], { stdio: "inherit" }).status ?? 1);
