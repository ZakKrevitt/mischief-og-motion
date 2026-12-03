/**
 * Which images to animate: a list in motion.config.json, the hero image named in each
 * post's front matter, or both.
 *
 * motion.config.json:
 *   {
 *     "defaults": { "prompt": "...", "duration": 3, "resolution": "480p", "loop": "crossfade", "outDir": "media/motion" },
 *     "images":   [ { "src": "samples/wanderer.png", "prompt": "optional, per image", "name": "optional" } ],
 *     "posts":    { "dir": "content/posts", "imageField": "hero", "promptField": "hero_motion", "publicDir": "public" }
 *   }
 *
 * In a post, a front matter line such as `hero: ./cover.png` is relative to the post file,
 * and `hero: /images/cover.png` is relative to publicDir. `hero_motion: off` leaves that post still.
 */

import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, normalize, relative, resolve } from "node:path";
import { DURATIONS, RESOLUTIONS } from "../mischief.ts";
import { LOOP_MODES } from "./media.ts";
import type { Settings } from "./cache.ts";

export const DEFAULT_PROMPT = "Subtle slow push in, soft light shifts across the scene, steady camera";

export interface Config {
  defaults?: Partial<Settings> & { outDir?: string };
  images?: { src: string; prompt?: string; name?: string; duration?: 3 | 5; resolution?: "480p" | "720p"; loop?: Settings["loop"] }[];
  posts?: { dir: string; imageField?: string; promptField?: string; publicDir?: string };
  cacheFile?: string;
}

export interface Target extends Settings {
  name: string;
  /** Relative to the project root. */
  src: string;
  /** Where it came from, for messages: the config, or the post file. */
  from: string;
}

export async function loadConfig(file: string): Promise<Config> {
  if (!existsSync(file)) throw new Error(`No ${file}. Use the shipped motion.config.json as a starting point for ${file} and list your images.`);
  return JSON.parse(await readFile(file, "utf8")) as Config;
}

/** Resolves the config into a list of images with their full settings. Names are unique. */
export async function collectTargets(config: Config, root = "."): Promise<Target[]> {
  const d = config.defaults ?? {};
  const base: Settings = {
    prompt: d.prompt ?? DEFAULT_PROMPT,
    duration: d.duration ?? 3,
    resolution: d.resolution ?? "480p",
    loop: d.loop ?? "crossfade",
  };
  const targets: Target[] = [];
  for (const img of config.images ?? []) {
    targets.push({ ...base, ...pick(img), src: img.src, name: img.name ?? slug(img.src), from: "motion.config.json" });
  }
  if (config.posts) targets.push(...(await fromPosts(config.posts, base, root)));

  const seen = new Map<string, number>();
  for (const t of targets) {
    validateSettings(t);
    const n = (seen.get(t.name) ?? 0) + 1;
    seen.set(t.name, n);
    if (n > 1) t.name = `${t.name}-${n}`;
    if (!existsSync(resolve(root, t.src))) throw new Error(`${t.from}: image ${t.src} not found.`);
  }
  return targets;
}

async function fromPosts(posts: NonNullable<Config["posts"]>, base: Settings, root: string): Promise<Target[]> {
  const dir = resolve(root, posts.dir);
  if (!existsSync(dir)) throw new Error(`posts.dir ${posts.dir} does not exist.`);
  const imageField = posts.imageField ?? "hero";
  const promptField = posts.promptField ?? "hero_motion";
  const out: Target[] = [];
  for (const file of (await readdir(dir, { recursive: true })).sort()) {
    if (!/\.(md|mdx|markdown)$/i.test(file)) continue;
    const path = join(dir, file);
    const fm = parseFrontMatter(await readFile(path, "utf8"));
    const image = fm[imageField];
    if (!image) continue;
    const motion = fm[promptField];
    if (motion && /^(off|false|none|still)$/i.test(motion)) continue;
    const abs = image.startsWith("/")
      ? resolve(root, posts.publicDir ?? ".", "." + image)
      : resolve(dirname(path), image);
    const rel = relative(resolve(root), abs);
    out.push({ ...base, ...(motion ? { prompt: motion } : {}), src: normalize(rel), name: slug(file), from: relative(resolve(root), path) });
  }
  return out;
}

/**
 * A small front matter reader: `key: value` lines between --- fences, quotes stripped.
 * Enough for an image path and a prompt; nested YAML is ignored.
 */
export function parseFrontMatter(text: string): Record<string, string> {
  const m = text.match(/^﻿?---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*?)\s*$/);
    if (!kv || kv[2] === "") continue;
    out[kv[1]!] = kv[2]!.replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

export function validateSettings(s: Settings & { from?: string }): void {
  const where = s.from ? `${s.from}: ` : "";
  if (!s.prompt.trim()) throw new Error(`${where}the motion prompt is empty; mischief needs one.`);
  if (!DURATIONS.includes(s.duration)) throw new Error(`${where}duration must be 3 or 5, got ${s.duration}.`);
  if (!RESOLUTIONS.includes(s.resolution)) throw new Error(`${where}resolution must be 480p or 720p, got ${s.resolution}.`);
  if (!LOOP_MODES.includes(s.loop)) throw new Error(`${where}loop must be pingpong or crossfade, got ${s.loop}.`);
}

function pick(img: NonNullable<Config["images"]>[number]): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (img.prompt) out.prompt = img.prompt;
  if (img.duration) out.duration = img.duration;
  if (img.resolution) out.resolution = img.resolution;
  if (img.loop) out.loop = img.loop;
  return out;
}

export function slug(path: string): string {
  return basename(path, extname(path)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "image";
}
