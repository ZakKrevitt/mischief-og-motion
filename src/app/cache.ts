/**
 * motion-cache.json: one entry per (image bytes, prompt, settings). Commit it with the
 * outputs, so a rebuild, a teammate or CI never pays for a clip that already exists.
 *
 * Each entry moves through one explicit state:
 *   submitted  the job id is saved; the loop is not written yet (the next build resumes it, free)
 *   completed  the loop MP4 and GIF are written and the cost is known
 *   failed     the job failed or was refused; `billing` says whether it may still have cost money
 */

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { MISCHIEF_MODEL } from "../mischief.ts";
import type { LoopMode } from "./media.ts";

export type EntryState = "submitted" | "completed" | "failed";

export interface Settings {
  prompt: string;
  duration: 3 | 5;
  resolution: "480p" | "720p";
  loop: LoopMode;
}

export interface Entry extends Settings {
  key: string;
  name: string;
  /** The source image, relative to the project root. */
  src: string;
  state: EntryState;
  model: string;
  jobId?: string;
  pollingUrl?: string;
  /** Outputs, relative to the project root. */
  mp4?: string;
  gif?: string;
  /** Set when the image was padded to 16:9 before it was sent. */
  padded?: boolean;
  costUsd?: number | null;
  estimatedCostUsd: number;
  wallTimeS?: number;
  error?: string;
  billing?: "not_billed" | "may_be_billed";
  at: string;
}

export interface Cache {
  version: 1;
  entries: Record<string, Entry>;
}

/** Bump when the output format changes in a way that should regenerate clips. */
const CACHE_FORMAT = 1;

/** A short stable key from the image bytes and everything that changes the clip. */
export function cacheKey(imageBytes: Uint8Array, s: Settings): string {
  const h = createHash("sha256");
  h.update(imageBytes);
  h.update(JSON.stringify({ f: CACHE_FORMAT, model: MISCHIEF_MODEL, prompt: s.prompt.trim(), duration: s.duration, resolution: s.resolution, loop: s.loop }));
  return h.digest("hex").slice(0, 16);
}

export async function loadCache(file: string): Promise<Cache> {
  if (!existsSync(file)) return { version: 1, entries: {} };
  const parsed = JSON.parse(await readFile(file, "utf8")) as Cache;
  if (parsed.version !== 1 || typeof parsed.entries !== "object") throw new Error(`${file} is not a motion cache file.`);
  return parsed;
}

let saves = 0;
const writing = new Map<string, Promise<void>>();
/** Writes through a temp file, so a crash never leaves half a cache. Keys are sorted to keep diffs small. */
export async function saveCache(file: string, cache: Cache): Promise<void> {
  file = resolve(file);
  const sorted: Cache = { version: 1, entries: Object.fromEntries(Object.entries(cache.entries).sort(([a], [b]) => a.localeCompare(b))) };
  const tmp = `${file}.${process.pid}-${++saves}.tmp`;
  const snapshot = JSON.stringify(sorted, null, 2) + "\n";
  const pending = (writing.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    await writeFile(tmp, snapshot);
    await rename(tmp, file);
  });
  writing.set(file, pending);
  try { await pending; }
  finally { if (writing.get(file) === pending) writing.delete(file); }
}

/** What an entry has cost or may have cost. null means it may have cost money but nobody reported how much. */
export function spentUsd(e: Entry): number | null {
  if (e.state === "completed") return e.costUsd ?? e.estimatedCostUsd;
  if (e.state === "submitted") return e.estimatedCostUsd;
  return e.billing === "may_be_billed" ? e.estimatedCostUsd : 0;
}

export function totalSpent(cache: Cache): number {
  return round(Object.values(cache.entries).reduce((sum, e) => sum + (spentUsd(e) ?? 0), 0));
}

export const round = (usd: number) => Math.round(usd * 10_000) / 10_000;
