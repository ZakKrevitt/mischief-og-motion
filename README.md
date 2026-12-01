# mischief-og-motion

A build step that turns README and blog hero images into 3 second motion loops with [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) on OpenRouter. Each image becomes a seamless MP4, a GIF under 5 MB and a poster frame. Results are cached by the image bytes, prompt and settings in a committed file, so a rebuild, a teammate or CI only pays when an image changes.

![The sample hero image as a 3 second crossfade loop](media/motion/wanderer.gif)

The sample above, `samples/wanderer.png`, made in one run: $0.015 and 21.2 s for the clip, then ffmpeg for the loop, GIF and poster. Its prompt is in `motion.config.json`.

One clip is $0.015 (3 s at 480p). A blog with 40 posts costs $0.60 once, then only new posts.

## Copy for AI

```text
Add a build step to this project that turns hero images into short motion loops, using
tbc/mischief-1 on OpenRouter. Use https://github.com/ZakKrevitt/mischief-og-motion as the
reference implementation, especially src/mischief.ts (copy it in as-is), src/app/build.ts,
src/app/media.ts and AGENTS.md.
Input: the hero image named in each post's front matter (or a list of images in a config
file) and an optional motion prompt per image, with a gentle default such as "subtle slow
push in, soft light shifts". Pad non-16:9 images to 16:9 first (mischief center-crops
anything else). Make a 3 s 480p clip, turn it into a seamless loop by ping-pong or a 0.5 s
crossfade (mischief has no last_frame), and write an MP4 and a GIF under 5 MB with ffmpeg.
Cache by a hash of the image bytes, prompt and settings, and commit the cache file, so a
rebuild never pays twice and CI never generates unless an image changed. Save each job id
before polling, and resume it after a crash instead of submitting again.
Fail the build step softly: if there is no key, keep the still.
Wire the outputs up honestly: the GIF goes in the README or post body. For link previews,
keep og:image as the still, and add og:video only where the target platform plays it.
mischief limits: image to video only, every clip needs a start image AND a prompt. 16:9 only,
3 or 5 s, 480p (832x480) or 720p (1280x720), 16 fps, no audio, seed not repeatable.
The API is async: POST /api/v1/videos, poll the polling_url until completed, then download
/api/v1/videos/{id}/content?index=0 within 24 hours. Read the key from OPENROUTER_API_KEY
in .env (or a CI secret), never hardcode it. Print the cost and wall time of each clip.
Never retry a submit automatically: each submit is a paid generation.
```

## Quickstart

Needs Node 20.12 or newer and ffmpeg.

```bash
git clone https://github.com/ZakKrevitt/mischief-og-motion && cd mischief-og-motion
npm install
cp .env.example .env              # then paste your key from openrouter.ai/settings/keys
npm run motion -- --dry-run       # what would be made and what it costs; sends nothing
npm run motion                    # free on a fresh clone: the sample is already in motion-cache.json
```

The sample image and its clip are committed, so the run above finds them in the cache and pays nothing. To see a paid run, change that prompt or add your own image to `motion.config.json`: one 3 s 480p clip is $0.015. `npm run make-still -- samples/<name>` makes a new start image from `samples/<name>.still.txt` (one image call, about $0.14) and skips a file that already exists.

Then commit `motion-cache.json` and `media/motion/`. The next `npm run motion` is free.

## Use it in your project

List images in `motion.config.json`, or point it at your posts and it reads the hero image from each post's front matter:

```json
{
  "defaults": { "prompt": "Subtle slow push in, soft light shifts across the scene, steady camera", "loop": "crossfade" },
  "images": [ { "src": "docs/screenshot.png", "prompt": "very slow push in, the camera barely moves" } ],
  "posts": { "dir": "content/posts", "imageField": "hero", "promptField": "hero_motion", "publicDir": "public" }
}
```

In a post, `hero: ./cover.png` is relative to the post and `hero: /images/cover.png` is relative to `publicDir`. Add `hero_motion: a slow pan left, clouds drift` for a prompt of its own, or `hero_motion: off` to keep that post still.

Each image gets `media/motion/<name>.mp4`, `.gif` and `.jpg` (the poster), and `media/motion/snippets.md` has the Markdown, HTML and meta tags for each one.

| Setting | Values | Default |
| --- | --- | --- |
| `prompt` | the motion, not the picture | a gentle push in |
| `duration` | 3 or 5 | 3 |
| `resolution` | `480p` or `720p` | `480p` |
| `loop` | `crossfade` (keeps moving one way, 0.5 s shorter) or `pingpong` (goes and comes back, twice as long) | `crossfade` |
| `outDir` | where the files go | `media/motion` |

## Commands

| Command | What it does | Costs |
| --- | --- | --- |
| `npm run motion` | Makes every image that is not in the cache yet, resumes any clip an earlier build left running | $0.015 per new 3 s clip at 480p |
| `npm run motion -- --dry-run` | Lists new images and the cost; sends nothing | nothing |
| `npm run motion -- --only <name>` | Just these images | same |
| `npm run motion -- --retry-failed` | Tries clips that failed before again | each retry is a new clip |
| `npm run motion -- --strict` | Exits 1 when any image stayed still. Default is exit 0, so a site build never breaks over a missing loop | |
| `npm run motion:status` | Every clip in the cache with its cost, and the total | nothing |
| `npm run make-still -- samples/<name>` | Makes a 16:9 image from `samples/<name>.still.txt` | about $0.14 |

## In CI

`examples/github-action.yml` runs the build on push, with the key as a repository secret, and commits new loops. Without the secret it keeps the stills and passes. Because the cache file is committed, CI only generates when an image, prompt or setting changed.

## How it stays cheap and safe

- The cache key is a hash of the image bytes, prompt, duration, resolution and loop mode. Rename a file and nothing is made; change one pixel and that image is made again.
- The job id is saved to the cache file before polling starts. If the build is killed, the next one finishes the same job instead of paying again. A clip that downloaded but failed in ffmpeg is finished from the saved file.
- A failed clip is not retried on its own. `--retry-failed` pays for a new try.
- A bad key, no credits or an outage stops the batch (`createBatchGuard`). At most 3 clips run at once.
- No key: new images keep their still and the build goes on.

## Where motion shows up

| Place | What to use | Moves? |
| --- | --- | --- |
| GitHub README | the GIF | yes |
| Your own pages | `<video autoplay loop muted playsinline>` with the poster | yes |
| Link previews | `og:image` with the still | still |
| Link previews | `og:video` | only on the few platforms that play it |

Keep `og:image` as the still: most link preview crawlers only ever show that. `og:video` is a bonus, and we have not yet checked which platforms play it. Check each one you care about with its own preview tool and note the result in the comment the snippet leaves next to the tag.

## What to expect

- A clip takes about 16 to 27 s; three run at once.
- Screenshots with small text warp when animated. Use a prompt that moves the camera, not the content ("very slow push in, the camera barely moves"), or leave text-heavy images still with `hero_motion: off`.
- Portrait and square images are placed whole on a blurred copy of themselves to make 16:9, because mischief center-crops anything else.
- mischief's seed does not repeat a clip. The cache keeps the clip you got.

## Layout

```text
src/mischief.ts          the shared client, copied unchanged from mischief-template
src/app/targets.ts       motion.config.json and post front matter to a list of images
src/app/cache.ts         motion-cache.json: the key, each clip's state, cost and outputs
src/app/build.ts         the build: cache check, resume, submit, loop, GIF
src/app/media.ts         ffmpeg: pad to 16:9, ping-pong and crossfade loops, GIF under 5 MB
src/app/snippets.ts      media/motion/snippets.md: Markdown, HTML and meta tags
src/app/cli.ts           npm run motion and motion:status
scripts/make-still.ts    a 16:9 start image from a text prompt
scripts/test-run.ts      the demo on the sample image
examples/                the GitHub Actions workflow
samples/                 the sample prompts and how the image was made
AGENTS.md                API facts and rules for coding agents
PROMPT.md                the Copy for AI prompt
```

## Keys

The key lives only in `.env` (or a CI secret), which git ignores. `npm install` turns on a pre-push hook that refuses to push anything that looks like a key, in the files or in history. Run it by hand with `npm run check-keys`.

## License

MIT
