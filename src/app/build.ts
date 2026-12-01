/**
 * The build step: for every image in the config (or in post front matter), make a 3 s
 * mischief clip, loop it, and write an MP4, a GIF under 5 MB and a poster frame.
 *
 * It never pays twice and never fails the build:
 *   - an image whose bytes, prompt and settings are already in motion-cache.json is skipped
 *   - a clip submitted by an interrupted build is resumed by its job id, not submitted again
 *   - a failed clip is not retried until you pass --retry-failed
 *   - with no OPENROUTER_API_KEY, new images keep their still and the build goes on
 */

import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  billingOutcome,
  createBatchGuard,
  download,
  estimateCostUsd,
  mapWithConcurrency,
  poll,
  resumableJob,
  shouldStopBatch,
  submit,
  MISCHIEF_MODEL,
  type ClientOptions,
  type VideoJob,
} from "../mischief.ts";
import { cacheKey, loadCache, round, saveCache, spentUsd, totalSpent, type Cache, type Entry } from "./cache.ts";
import { makeGif, makeLoop, padTo16x9, posterFrame } from "./media.ts";
import { collectTargets, type Config, type Target } from "./targets.ts";
import { writeSnippets } from "./snippets.ts";

export type Log = (line: string) => void;

/** Turns a downloaded clip into the published files. Swappable in tests. */
export type Finisher = (rawMp4: string, out: { mp4: string; gif: string; poster: string }, loop: Target["loop"]) => Promise<void> | void;

export const ffmpegFinisher: Finisher = (raw, out, loop) => {
  makeLoop(raw, out.mp4, loop);
  makeGif(out.mp4, out.gif);
  posterFrame(out.mp4, out.poster);
};

/** Pads to 16:9 when needed. Swappable in tests. Returns the file to send and whether it padded. */
export type Preparer = (src: string, tmpPng: string) => Promise<{ file: string; padded: boolean }> | { file: string; padded: boolean };

export const ffmpegPreparer: Preparer = (src, tmpPng) => {
  const { padded } = padTo16x9(src, tmpPng);
  return { file: padded ? tmpPng : src, padded };
};

export interface BuildOptions {
  config: Config;
  /** Project root; config paths are relative to it. */
  root?: string;
  dryRun?: boolean;
  retryFailed?: boolean;
  /** Only these names. */
  only?: string[];
  log: Log;
  client?: ClientOptions;
  finish?: Finisher;
  prepare?: Preparer;
}

export interface BuildReport {
  cached: string[];
  made: string[];
  resumed: string[];
  /** Kept as stills, with the reason. */
  still: { name: string; reason: string }[];
  /** Spent in this build, including failures that may have been billed. */
  spentUsd: number;
  /** Everything in the cache file. */
  totalUsd: number;
  /** Estimate for what a real run would make (dry run), or what this run planned. */
  plannedUsd: number;
}

const usd = (n: number | null | undefined) => (n === null || n === undefined ? "cost unknown" : `$${n.toFixed(3)}`);

export async function build(opts: BuildOptions): Promise<BuildReport> {
  const root = resolve(opts.root ?? ".");
  const at = (p: string) => resolve(root, p);
  const outDir = opts.config.defaults?.outDir ?? "media/motion";
  const cacheFile = at(opts.config.cacheFile ?? "motion-cache.json");
  const tmpDir = at(".motion-tmp");
  const finish = opts.finish ?? ffmpegFinisher;
  const prepare = opts.prepare ?? ffmpegPreparer;
  const log = opts.log;

  let targets = await collectTargets(opts.config, root);
  if (opts.only?.length) targets = targets.filter((t) => opts.only!.includes(t.name));
  const cache = await loadCache(cacheFile);
  const report: BuildReport = { cached: [], made: [], resumed: [], still: [], spentUsd: 0, totalUsd: 0, plannedUsd: 0 };

  type Work = { target: Target; key: string; entry?: Entry };
  const toMake: Work[] = [];
  const toResume: Work[] = [];
  const keyOf = new Map<Target, string>();
  const firstFor = new Map<string, Target>();

  for (const target of targets) {
    const key = cacheKey(await readFile(at(target.src)), target);
    keyOf.set(target, key);
    // Two targets with the same image bytes and settings are one clip: make it once and share it.
    const first = firstFor.get(key);
    if (first) {
      log(`  same ${target.name}: same image and settings as ${first.name}, shares its clip`);
      continue;
    }
    firstFor.set(key, target);
    const entry = cache.entries[key];
    if (entry?.state === "completed") {
      if (entry.mp4 && existsSync(at(entry.mp4)) && entry.gif && existsSync(at(entry.gif))) report.cached.push(target.name);
      else report.still.push({ name: target.name, reason: `cached, but ${entry.mp4} is missing. Restore it from git, or delete entry ${key} in the cache file to pay for a new clip.` });
    } else if (entry?.state === "submitted" && entry.jobId) {
      toResume.push({ target, key, entry });
    } else if (entry?.state === "failed" && !opts.retryFailed) {
      const billed = entry.billing === "may_be_billed" ? " It may have been charged; check https://openrouter.ai/activity." : "";
      report.still.push({ name: target.name, reason: `failed last time (${entry.error}).${billed} Pass --retry-failed to pay for a new try.` });
    } else {
      toMake.push({ target, key });
    }
  }

  const each = (t: Target) => estimateCostUsd(t.duration, t.resolution);
  report.plannedUsd = round(toMake.reduce((s, w) => s + each(w.target), 0));
  const shared = targets.length - firstFor.size;
  log(`${targets.length} image${targets.length === 1 ? "" : "s"}${shared ? ` (${shared} sharing a clip)` : ""}: ${report.cached.length} cached, ${toResume.length} to resume, ${toMake.length} new (about ${usd(report.plannedUsd)}).`);
  for (const w of toMake) log(`  new  ${w.target.name}  ${w.target.duration} s ${w.target.resolution} ${w.target.loop}  ${usd(each(w.target))}  "${w.target.prompt}"`);

  if (opts.dryRun) {
    report.totalUsd = totalSpent(cache);
    return report;
  }

  const hasKey = Boolean(opts.client?.apiKey ?? process.env.OPENROUTER_API_KEY);
  if (!hasKey && (toMake.length || toResume.length)) {
    for (const w of [...toResume, ...toMake]) report.still.push({ name: w.target.name, reason: "no OPENROUTER_API_KEY, so the still stays. Add the key to .env or as a CI secret." });
    toMake.length = 0;
    toResume.length = 0;
  }

  await mkdir(at(outDir), { recursive: true });
  await mkdir(tmpDir, { recursive: true });
  const before = new Map(Object.entries(cache.entries).map(([k, e]) => [k, spentUsd(e) ?? 0]));

  const outputs = (name: string) => ({
    mp4: join(outDir, `${name}.mp4`),
    gif: join(outDir, `${name}.gif`),
    poster: join(outDir, `${name}.jpg`),
  });

  /** Polls, downloads, loops; marks the entry completed only once the files are written. */
  const complete = async (w: Work, entry: Entry, job: VideoJob, started: number) => {
    const raw = join(tmpDir, `${w.key}.raw.mp4`);
    // A clip that downloaded before ffmpeg failed is still on disk: no need to fetch it again.
    if (!(existsSync(raw) && entry.costUsd !== undefined)) {
      const done = await poll(job, opts.client);
      const video = await download(done, opts.client);
      entry.costUsd = typeof done.usage?.cost === "number" ? done.usage.cost : null;
      await writeFile(raw, video);
      await saveCache(cacheFile, cache);
    }
    const out = outputs(w.target.name);
    await finish(raw, { mp4: at(out.mp4), gif: at(out.gif), poster: at(out.poster) }, w.target.loop);
    Object.assign(entry, { state: "completed", mp4: out.mp4, gif: out.gif, wallTimeS: Math.round((Date.now() - started) / 100) / 10 });
    delete entry.pollingUrl;
    delete entry.error;
    await saveCache(cacheFile, cache);
    log(`  done ${w.target.name}: ${usd(entry.costUsd ?? entry.estimatedCostUsd)}${entry.costUsd === null ? " (estimated)" : ""}, ${entry.wallTimeS} s  ${out.gif}`);
  };

  const onError = async (w: Work, entry: Entry, err: unknown) => {
    const message = (err as Error).message;
    const expired = (err as { status?: number }).status === 410;
    if (!expired && (resumableJob(err) || (entry.jobId && !(err as { phase?: string }).phase))) {
      // The job exists at OpenRouter (or the clip downloaded and only ffmpeg failed): keep it
      // submitted, so the next build resumes it without paying.
      entry.error = message;
      report.still.push({ name: w.target.name, reason: `not finished (${message}). The next build resumes job ${entry.jobId} for free.` });
    } else {
      entry.state = "failed";
      entry.error = message;
      entry.billing = billingOutcome(err);
      report.still.push({ name: w.target.name, reason: `failed: ${message}` });
    }
    await saveCache(cacheFile, cache);
  };

  // Resume first: these are already paid for.
  await mapWithConcurrency(toResume, 3, async (w) => {
    const entry = w.entry!;
    const started = Date.now();
    log(`  resume ${w.target.name} (job ${entry.jobId})`);
    try {
      await complete(w, entry, { id: entry.jobId!, polling_url: entry.pollingUrl ?? `/api/v1/videos/${entry.jobId}`, status: "pending" }, started);
      report.resumed.push(w.target.name);
    } catch (err) {
      await onError(w, entry, err);
    }
  });

  const guard = createBatchGuard();
  await mapWithConcurrency(toMake, 3, async (w) => {
    if (guard.stopped) {
      report.still.push({ name: w.target.name, reason: "not sent: the batch stopped after an earlier error." });
      return;
    }
    const t = w.target;
    const entry: Entry = {
      key: w.key,
      name: t.name,
      src: relative(root, at(t.src)),
      prompt: t.prompt,
      duration: t.duration,
      resolution: t.resolution,
      loop: t.loop,
      state: "submitted",
      model: MISCHIEF_MODEL,
      estimatedCostUsd: each(t),
      at: new Date().toISOString(),
    };
    const started = Date.now();
    let job: VideoJob;
    try {
      const prepared = await prepare(at(t.src), join(tmpDir, `${w.key}.png`));
      if (prepared.padded) entry.padded = true;
      job = await submit({ image: prepared.file, prompt: t.prompt, duration: t.duration, resolution: t.resolution }, opts.client);
    } catch (err) {
      entry.state = "failed";
      entry.error = (err as Error).message;
      entry.billing = billingOutcome(err);
      // A bad key, no credits or a rate limit says nothing about this image: do not record it,
      // so the next build tries again once the key or the account is fixed.
      const aboutTheAccount = shouldStopBatch(err) || (err as { status?: number }).status === 429;
      if (!aboutTheAccount) {
        cache.entries[w.key] = entry;
        await saveCache(cacheFile, cache);
      }
      report.still.push({ name: t.name, reason: `failed: ${entry.error}` });
      if (guard.failed(err)) log(`Stopping: ${entry.error}`);
      return;
    }
    // Save the job id before polling, so a crash or Ctrl-C resumes it instead of paying again.
    entry.jobId = job.id;
    entry.pollingUrl = job.polling_url;
    cache.entries[w.key] = entry;
    await saveCache(cacheFile, cache);
    guard.succeeded();
    try {
      await complete(w, entry, job, started);
      report.made.push(t.name);
    } catch (err) {
      await onError(w, entry, err);
    }
  });

  report.spentUsd = round(Object.entries(cache.entries).reduce((s, [k, e]) => s + (spentUsd(e) ?? 0) - (before.get(k) ?? 0), 0));
  report.totalUsd = totalSpent(cache);
  await writeSnippets(join(root, outDir, "snippets.md"), targets.map((t) => {
    const e = cache.entries[keyOf.get(t)!];
    return { target: t, entry: e?.state === "completed" ? e : undefined };
  }), outDir);
  return report;
}
