# Motion snippets

Written by `npm run motion`. Loops live in `media/motion/`.

## wanderer

From motion.config.json. 3 s at 480p, crossfade loop, $0.015.

Markdown (README, post body):

```md
![wanderer](media/motion/wanderer.gif)
```

HTML:

```html
<video src="/media/motion/wanderer.mp4" poster="/media/motion/wanderer.jpg" autoplay loop muted playsinline width="832" height="480"></video>
```

Link preview (paths must be absolute https URLs on your site):

```html
<meta property="og:image" content="https://example.com/samples/wanderer.png">
<!-- og:video is a bonus: most platforms only show og:image. Platforms checked so far: none. -->
<meta property="og:video" content="https://example.com/media/motion/wanderer.mp4">
<meta property="og:video:type" content="video/mp4">
<meta property="og:video:width" content="832">
<meta property="og:video:height" content="480">
```
