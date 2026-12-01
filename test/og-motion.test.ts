// Offline tests for the build step: fetch is a fake OpenRouter, so nothing is billed.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Finisher, type Preparer } from "../src/app/build.ts";
import { cacheKey, loadCache } from "../src/app/cache.ts";
import { makeGif, makeLoop, padTo16x9, probe } from "../src/app/media.ts";
import { collectTargets, parseFrontMatter, type Config } from "../src/app/targets.ts";

const fast = { apiKey: "test-key", pollIntervalMs: 1, timeoutMs: 2_000, retryBaseMs: 1 };
const quiet = () => {};
let hasFfmpeg = false;
let CLIP = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);

/** Writes the three outputs without ffmpeg, so most tests stay fast. */
const fakeFinish: Finisher = (raw, out) => {
  for (const f of [out.mp4, out.gif, out.poster]) writeFileSync(f, readFileSync(raw));
};
const fakePrepare: Preparer = (src) => ({ file: src, padded: false });

before(() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    hasFfmpeg = true;
    const dir = mkdtempSync(join(tmpdir(), "ogm-clip-"));
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=832x480:rate=16", "-t", "3.06", "-pix_fmt", "yuv420p", join(dir, "c.mp4")]);
    CLIP = new Uint8Array(readFileSync(join(dir, "c.mp4")));
  } catch {}
});

/** A project folder with one or more PNG images and a config. */
function project(images: string[] = ["hero.png"], config: Partial<Config> = {}) {
  const root = mkdtempSync(join(tmpdir(), "ogm-"));
  mkdirSync(join(root, "img"));
  images.forEach((name, i) => writeFileSync(join(root, "img", name), new Uint8Array([0x89, 0x50, 0x4e, 0x47, i])));
  const cfg: Config = { images: images.map((n) => ({ src: `img/${n}` })), ...config };
  return { root, config: cfg };
}

interface Call { method: string; url: string; body?: any }

function fakeOpenRouter(opts: { submitStatus?: number; pollFail?: boolean; cost?: number | null } = {}) {
  const calls: Call[] = [];
  let next = 0;
  globalThis.fetch = (async (input: URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (init.method === "POST") {
      if (opts.submitStatus) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: opts.submitStatus });
      const id = `job-${++next}`;
      return Response.json({ id, polling_url: `/api/v1/videos/${id}`, status: "pending" });
    }
    if (url.includes("/content")) return new Response(CLIP as BodyInit);
    if (opts.pollFail) return new Response(JSON.stringify({ error: { message: "bad gateway" } }), { status: 400 });
    const id = url.split("/").pop()!;
    const cost = opts.cost === undefined ? 0.015 : opts.cost;
    return Response.json({ id, polling_url: `/api/v1/videos/${id}`, status: "completed", ...(cost !== null ? { usage: { cost } } : {}) });
  }) as typeof fetch;
  return calls;
}

const run = (root: string, config: Config, extra: object = {}) =>
  build({ config, root, log: quiet, client: fast, finish: fakeFinish, prepare: fakePrepare, ...extra });
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST").length;

test("the cache key follows image bytes, prompt and settings, and nothing else", () => {
  const s = { prompt: "push in", duration: 3 as const, resolution: "480p" as const, loop: "crossfade" as const };
  const a = new Uint8Array([1, 2, 3]);
  assert.equal(cacheKey(a, s), cacheKey(new Uint8Array([1, 2, 3]), { ...s, prompt: " push in " }));
  assert.notEqual(cacheKey(a, s), cacheKey(new Uint8Array([1, 2, 4]), s));
  assert.notEqual(cacheKey(a, s), cacheKey(a, { ...s, prompt: "pan left" }));
  assert.notEqual(cacheKey(a, s), cacheKey(a, { ...s, loop: "pingpong" }));
  assert.notEqual(cacheKey(a, s), cacheKey(a, { ...s, resolution: "720p" }));
});

test("front matter: image path, per-post prompt, off switch", async () => {
  assert.deepEqual(parseFrontMatter('---\ntitle: "Hi"\nhero: ./a.png\nhero_motion: slow pan\n---\nbody'), { title: "Hi", hero: "./a.png", hero_motion: "slow pan" });
  assert.deepEqual(parseFrontMatter("no front matter"), {});

  const { root } = project([]);
  mkdirSync(join(root, "posts", "2026"), { recursive: true });
  mkdirSync(join(root, "public", "images"), { recursive: true });
  writeFileSync(join(root, "posts", "2026", "cover.png"), "x");
  writeFileSync(join(root, "public", "images", "abs.png"), "x");
  writeFileSync(join(root, "posts", "2026", "First Post.md"), "---\nhero: ./cover.png\nhero_motion: clouds drift\n---\n");
  writeFileSync(join(root, "posts", "second.md"), "---\nhero: /images/abs.png\n---\n");
  writeFileSync(join(root, "posts", "third.md"), "---\nhero: /images/abs.png\nhero_motion: off\n---\n");
  writeFileSync(join(root, "posts", "fourth.md"), "---\ntitle: no image\n---\n");
  const targets = await collectTargets({ posts: { dir: "posts", publicDir: "public" } }, root);
  assert.deepEqual(targets.map((t) => [t.name, t.src, t.prompt.startsWith("clouds")]), [
    ["first-post", join("posts", "2026", "cover.png"), true],
    ["second", join("public", "images", "abs.png"), false],
  ]);
});

test("bad settings fail before anything is sent", async () => {
  const { root } = project();
  await assert.rejects(collectTargets({ images: [{ src: "img/hero.png", duration: 4 as 3 }] }, root), /duration must be 3 or 5/);
  await assert.rejects(collectTargets({ images: [{ src: "img/missing.png" }] }, root), /not found/);
  await assert.rejects(collectTargets({ images: [{ src: "img/hero.png" }], defaults: { prompt: "  " } }, root), /prompt is empty/);
});

test("duplicate names get a number, so outputs never overwrite each other", async () => {
  const { root } = project(["hero.png"]);
  const targets = await collectTargets({ images: [{ src: "img/hero.png" }, { src: "img/hero.png", prompt: "pan" }] }, root);
  assert.deepEqual(targets.map((t) => t.name), ["hero", "hero-2"]);
});

test("a build makes each clip once, records its cost, and a second build pays nothing", async () => {
  const { root, config } = project(["hero.png", "card.png"]);
  const calls = fakeOpenRouter();
  const first = await run(root, config);
  assert.deepEqual(first.made.sort(), ["card", "hero"]);
  assert.equal(posts(calls), 2);
  assert.equal(first.spentUsd, 0.03);
  const body = calls.find((c) => c.method === "POST")!.body;
  assert.equal(body.model, "tbc/mischief-1");
  assert.equal(body.duration, 3);
  assert.equal(body.resolution, "480p");
  assert.ok(existsSync(join(root, "media/motion/hero.gif")));
  assert.ok(existsSync(join(root, "media/motion/hero.jpg")));
  const cache = await loadCache(join(root, "motion-cache.json"));
  assert.ok(Object.values(cache.entries).every((e) => e.state === "completed" && e.costUsd === 0.015 && e.mp4 && !e.pollingUrl));
  assert.match(readFileSync(join(root, "media/motion/snippets.md"), "utf8"), /!\[hero\]\(media\/motion\/hero\.gif\)/);

  const again = fakeOpenRouter();
  const second = await run(root, config);
  assert.equal(again.length, 0);
  assert.deepEqual(second.cached.sort(), ["card", "hero"]);
  assert.equal(second.spentUsd, 0);
  assert.equal(second.totalUsd, 0.03);
});

test("two images with the same bytes and settings pay for one clip and both get its snippet", async () => {
  const root = mkdtempSync(join(tmpdir(), "ogm-"));
  mkdirSync(join(root, "img"));
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 7]);
  writeFileSync(join(root, "img", "a.png"), bytes);
  writeFileSync(join(root, "img", "b.png"), bytes);
  const config: Config = { images: [{ src: "img/a.png" }, { src: "img/b.png" }] };
  const calls = fakeOpenRouter();
  const first = await run(root, config);
  assert.equal(posts(calls), 1, "one submit for one clip");
  assert.equal(first.spentUsd, 0.015);
  const snippets = readFileSync(join(root, "media/motion/snippets.md"), "utf8");
  assert.match(snippets, /## a\n/);
  assert.match(snippets, /## b\n/);
  assert.doesNotMatch(snippets, /Still \(no loop yet\)/);
  const again = fakeOpenRouter();
  await run(root, config);
  assert.equal(again.length, 0);
});

test("changing a prompt makes only that image again", async () => {
  const { root, config } = project(["hero.png", "card.png"]);
  fakeOpenRouter();
  await run(root, config);
  const calls = fakeOpenRouter();
  const next = await run(root, { ...config, images: [{ src: "img/hero.png", prompt: "slow pan right" }, { src: "img/card.png" }] });
  assert.equal(posts(calls), 1);
  assert.deepEqual(next.made, ["hero"]);
  assert.deepEqual(next.cached, ["card"]);
});

test("with no key the build keeps the stills, sends nothing, and does not throw", async () => {
  const { root, config } = project();
  const calls = fakeOpenRouter();
  const saved = process.env.OPENROUTER_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  try {
    const report = await build({ config, root, log: quiet, client: { pollIntervalMs: 1 }, finish: fakeFinish, prepare: fakePrepare });
    assert.equal(calls.length, 0);
    assert.equal(report.still.length, 1);
    assert.match(report.still[0]!.reason, /no OPENROUTER_API_KEY/);
    assert.match(readFileSync(join(root, "media/motion/snippets.md"), "utf8"), /Still \(no loop yet\)/);
  } finally {
    if (saved !== undefined) process.env.OPENROUTER_API_KEY = saved;
  }
});

test("a dry run sends nothing and prices the new images", async () => {
  const { root, config } = project(["a.png", "b.png"], { defaults: { duration: 5 } });
  const calls = fakeOpenRouter();
  const report = await run(root, config, { dryRun: true });
  assert.equal(calls.length, 0);
  assert.equal(report.plannedUsd, 0.05);
  assert.equal(existsSync(join(root, "motion-cache.json")), false);
});

test("an interrupted clip is resumed by its job id on the next build, never submitted again", async () => {
  const { root, config } = project();
  fakeOpenRouter({ pollFail: true });
  const first = await run(root, config, { client: { ...fast, timeoutMs: 50 } });
  assert.match(first.still[0]!.reason, /resumes job job-1/);
  let cache = await loadCache(join(root, "motion-cache.json"));
  assert.equal(Object.values(cache.entries)[0]!.state, "submitted");
  assert.equal(first.spentUsd, 0.015, "a submitted clip counts as spent");

  const calls = fakeOpenRouter();
  const second = await run(root, config);
  assert.equal(posts(calls), 0);
  assert.deepEqual(second.resumed, ["hero"]);
  cache = await loadCache(join(root, "motion-cache.json"));
  assert.equal(Object.values(cache.entries)[0]!.state, "completed");
});

test("a clip that downloaded but failed in ffmpeg is finished from the saved file, with no new download", async () => {
  const { root, config } = project();
  fakeOpenRouter();
  const broken: Finisher = () => {
    throw new Error("ffmpeg exploded");
  };
  const first = await run(root, config, { finish: broken });
  assert.match(first.still[0]!.reason, /ffmpeg exploded/);
  const calls = fakeOpenRouter();
  const second = await run(root, config);
  assert.equal(calls.length, 0, "no submit, no poll, no download");
  assert.deepEqual(second.resumed, ["hero"]);
});

test("a refused clip is not retried until --retry-failed, and is marked not billed", async () => {
  const { root, config } = project();
  fakeOpenRouter({ submitStatus: 400 });
  await run(root, config);
  const cache = await loadCache(join(root, "motion-cache.json"));
  const entry = Object.values(cache.entries)[0]!;
  assert.equal(entry.state, "failed");
  assert.equal(entry.billing, "not_billed");

  let calls = fakeOpenRouter();
  const skipped = await run(root, config);
  assert.equal(posts(calls), 0);
  assert.match(skipped.still[0]!.reason, /--retry-failed/);

  calls = fakeOpenRouter();
  const retried = await run(root, config, { retryFailed: true });
  assert.equal(posts(calls), 1);
  assert.deepEqual(retried.made, ["hero"]);
});

test("a bad key stops the batch after the first submit", async () => {
  const { root, config } = project(["a.png", "b.png", "c.png", "d.png", "e.png"]);
  const calls = fakeOpenRouter({ submitStatus: 401 });
  const report = await run(root, config);
  // Up to 3 are in flight when the first 401 lands; none after that.
  assert.ok(posts(calls) <= 3, `sent ${posts(calls)}`);
  assert.equal(report.still.length, 5);
  assert.ok(report.still.some((s) => /batch stopped/.test(s.reason)));
  // Nothing about the images was learned, so nothing is cached: the next build tries again.
  assert.equal(existsSync(join(root, "motion-cache.json")) ? Object.keys((await loadCache(join(root, "motion-cache.json"))).entries).length : 0, 0);
  const retry = fakeOpenRouter();
  assert.equal((await run(root, config)).made.length, 5);
  assert.equal(posts(retry), 5);
});

test("a 5xx on submit counts as may have been billed", async () => {
  const { root, config } = project();
  fakeOpenRouter({ submitStatus: 502 });
  const report = await run(root, config);
  const entry = Object.values((await loadCache(join(root, "motion-cache.json"))).entries)[0]!;
  assert.equal(entry.billing, "may_be_billed");
  assert.equal(report.spentUsd, 0.015);
  assert.match(entry.error!, /openrouter\.ai\/activity/);
});

test("an unreported cost falls back to the price table", async () => {
  const { root, config } = project();
  fakeOpenRouter({ cost: null });
  const report = await run(root, config);
  assert.equal(report.spentUsd, 0.015);
});

test("ffmpeg: pad to 16:9, ping-pong and crossfade loops, GIF under the limit, end to end", async (t) => {
  if (!hasFfmpeg) return t.skip("ffmpeg not installed");
  const dir = mkdtempSync(join(tmpdir(), "ogm-ff-"));
  const clip = join(dir, "clip.mp4");
  writeFileSync(clip, CLIP);
  const frames = probe(clip).frames;

  const pp = makeLoop(clip, join(dir, "pp.mp4"), "pingpong");
  assert.equal(pp.frames, frames * 2 - 2, "the turn-around frames are not doubled");
  const xf = makeLoop(clip, join(dir, "xf.mp4"), "crossfade");
  assert.ok(Math.abs(xf.duration - (probe(clip).duration - 0.5)) < 0.1);
  const gif = makeGif(join(dir, "xf.mp4"), join(dir, "xf.gif"));
  assert.ok(gif.bytes <= 5 * 1024 * 1024);

  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=teal:size=600x900", "-frames:v", "1", join(dir, "tall.png")]);
  const padded = padTo16x9(join(dir, "tall.png"), join(dir, "tall-16x9.png"));
  assert.equal(padded.padded, true);
  const info = probe(join(dir, "tall-16x9.png"));
  assert.ok(Math.abs(info.width / info.height - 16 / 9) < 0.01);

  // The whole build with the real ffmpeg steps.
  const root = mkdtempSync(join(tmpdir(), "ogm-e2e-"));
  writeFileSync(join(root, "tall.png"), readFileSync(join(dir, "tall.png")));
  const calls = fakeOpenRouter();
  const report = await build({ config: { images: [{ src: "tall.png" }] }, root, log: quiet, client: fast });
  assert.deepEqual(report.made, ["tall"]);
  const sent = calls.find((c) => c.method === "POST")!.body.frame_images[0].image_url.url as string;
  const png = join(dir, "sent.png");
  writeFileSync(png, Buffer.from(sent.split(",")[1]!, "base64"));
  const sentInfo = probe(png);
  assert.ok(Math.abs(sentInfo.width / sentInfo.height - 16 / 9) < 0.01, "the padded image was sent, not the tall one");
  const entry = Object.values((await loadCache(join(root, "motion-cache.json"))).entries)[0]!;
  assert.equal(entry.padded, true);
  assert.ok(probe(join(root, "media/motion/tall.mp4")).frames > 10);
});
