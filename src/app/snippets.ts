/**
 * Writes media/motion/snippets.md: copy-paste embeds for every finished loop.
 *
 * Wiring, honestly:
 *   - README or post body: the GIF. GitHub READMEs play GIFs and do not autoplay MP4 from the repo.
 *   - Web pages you control: a muted, looping, inline <video> with the poster frame.
 *   - Link previews: keep og:image as the STILL. Most crawlers only ever show og:image.
 *     og:video is a bonus for the few platforms that play it; check each one you care
 *     about with its own preview tool and write down which showed motion.
 */

import { writeFile } from "node:fs/promises";
import { posix } from "node:path";
import type { Entry } from "./cache.ts";
import type { Target } from "./targets.ts";

const toPosix = (p: string) => p.split("\\").join("/");

export function snippetFor(target: Target, entry: Entry): string {
  const gif = toPosix(entry.gif!);
  const mp4 = toPosix(entry.mp4!);
  const poster = posix.join(posix.dirname(mp4), `${posix.basename(mp4, ".mp4")}.jpg`);
  const still = toPosix(target.src);
  const alt = target.name.replace(/-/g, " ");
  const [w, h] = entry.resolution === "720p" ? [1280, 720] : [832, 480];
  return [
    `## ${target.name}`,
    "",
    `From ${toPosix(target.from)}. ${entry.duration} s at ${entry.resolution}, ${entry.loop} loop, ${entry.costUsd === null || entry.costUsd === undefined ? `about $${entry.estimatedCostUsd}` : `$${entry.costUsd}`}.`,
    "",
    "Markdown (README, post body):",
    "",
    "```md",
    `![${alt}](${gif})`,
    "```",
    "",
    "HTML:",
    "",
    "```html",
    `<video src="/${mp4}" poster="/${poster}" autoplay loop muted playsinline width="${w}" height="${h}"></video>`,
    "```",
    "",
    "Link preview (paths must be absolute https URLs on your site):",
    "",
    "```html",
    `<meta property="og:image" content="https://example.com/${still}">`,
    `<!-- og:video is a bonus: most platforms only show og:image. Platforms checked so far: none. -->`,
    `<meta property="og:video" content="https://example.com/${mp4}">`,
    `<meta property="og:video:type" content="video/mp4">`,
    `<meta property="og:video:width" content="${w}">`,
    `<meta property="og:video:height" content="${h}">`,
    "```",
    "",
  ].join("\n");
}

export async function writeSnippets(file: string, items: { target: Target; entry?: Entry }[], outDir: string): Promise<void> {
  const done = items.filter((i): i is { target: Target; entry: Entry } => Boolean(i.entry?.mp4 && i.entry.gif));
  const still = items.filter((i) => !i.entry);
  const body = [
    "# Motion snippets",
    "",
    `Written by \`npm run motion\`. Loops live in \`${toPosix(outDir)}/\`.`,
    "",
    ...done.map((i) => snippetFor(i.target, i.entry)),
    ...(still.length ? ["## Still (no loop yet)", "", ...still.map((i) => `- ${i.target.name}: ${toPosix(i.target.src)}`), ""] : []),
  ].join("\n");
  await writeFile(file, body);
}
