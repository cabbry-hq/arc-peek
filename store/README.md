# Store listing images

Images for the Chrome Web Store listing, made from the real extension running on
demo pages written for them (`demo/`), so no other site's content or branding
appears.

**The browser window.** The images and the videos below share one drawn frame,
`chrome-frame.mjs`: desktop Chrome's default look, light and dark, measured
against real Chrome for Testing 153 on Linux, with Chromium's own icon shapes.
It has no Google or Chrome logo and nobody's name or photo. Each page has its
own tab title, favicon and address there; a new demo page needs an entry in
`PAGES`.

| File | Size | Store slot |
| --- | --- | --- |
| `out/screenshot-1-peek.png` | 1280×800 | Screenshot 1: a peek open over an article |
| `out/screenshot-2-hold.png` | 1280×800 | Screenshot 2: click and hold, with the ring magnified |
| `out/screenshot-3-dark.png` | 1280×800 | Screenshot 3: the frame on a dark site |
| `out/screenshot-4-tiles.png` | 1280×800 | Screenshot 4: a floating peek beside the page, another as a thumbnail |
| `out/screenshot-5-settings.png` | 1280×800 | Screenshot 5: the settings page, light and dark |
| `out/promo-small-440x280.png` | 440×280 | Small promo tile |
| `out/promo-marquee-1400x560.png` | 1400×560 | Marquee promo tile |
| `out/icon-store-128.png` | 128×128 | Store icon (see below) |

They follow the store's image guide
(<https://developer.chrome.com/docs/webstore/images>): screenshots full bleed
with square corners and one short line of text; promo tiles saturated, edge to
edge, brand first, no screenshots, little text.

**Store icon.** The store takes its icon from the 128px icon in the package, and
the guide asks for 96px of artwork inside 16px of transparent padding. The
current `public/icon/128.png` fills the whole square. `out/icon-store-128.png`
is that artwork padded the way the guide asks, and
`out/icon-store-128-refined-logo.png` is the same for the refined lettering. To
use one, copy it over `public/icon/128.png`.

## Making them again

```sh
pnpm build                       # the production build in .output/chrome-mv3
(cd dev/e2e && pnpm install)     # Playwright, shared with the test suites
node store/capture.mjs           # raw screens -> store/raw/ (about a minute)
ONLY=tiles node store/capture.mjs  # one capture: hero, hold, tiles, dark or settings
node store/render.mjs            # layouts -> store/out/
node store/render.mjs hold       # only the images whose name contains "hold"
ICON=path/to/128.png node store/render.mjs   # promo tiles and store icon with another icon
```

`capture.mjs` serves `demo/` over https with a throwaway certificate (the
extension moves http peeks to https) and drives a headless Chromium with the
extension loaded, at 1440×900 and twice the pixel density. The server and the
browser session are the videos' (`video/lib.mjs`), so a peek shows a demo
site's name here too.

## Demo videos

The short loops on the Arc Peek page at cabbry.com/arc-peek, made the same way
from the real extension on the demo pages. `video/record.mjs` drives each scene
with real pointer and keyboard input and records the screen with CDP's
screencast at 2x density, in slow motion (see the notes), logging the pointer
path and the time of every press, key, caption and camera target. `video/render.mjs` then draws the finished video: the
shared Chrome window (dark for the dark site) with a soft shadow on a lavender
or dark background, a camera that eases in on each action and back out, a large
cursor on the logged path with a press effect, and a key cap for Shift and Esc.

| Scene | Page slot |
| --- | --- |
| `peek` | Hero, and the home page's Arc Peek panel |
| `hold` | 01 Open |
| `tiles` | 03 Float |
| `same-site` | 04 Same site |
| `resize` | 05 Resize |
| `dark` | 06 Dark sites |
| `settings` | 07 Settings |
| `promo` | The store listing's video, through YouTube (not on the page) |

```sh
pnpm build                             # the production build in .output/chrome-mv3
(cd dev/e2e && pnpm install)           # Playwright, shared with the test suites
node store/video/record.mjs            # raw frames + timeline -> store/video/raw/ (about 6 minutes)
node store/video/record.mjs hold dark  # only some scenes
node store/video/render.mjs            # -> store/video/out/ (a few minutes a scene)
PREVIEW=1 node store/video/render.mjs tiles   # a quick MP4 only, to check timing
```

Each scene gives `<scene>.mp4` (H.264), `<scene>.webm` (VP9), `<scene>.webp`
(the poster, its first frame) and `<scene>-sheet.png` (eight frames across it,
for checking). The renderer steps the quality down until each file is under
2 MB. Copy the first three into the site's `public/arc-peek/`.

`promo` is 1920×1080: one high-quality `promo.mp4` to upload to YouTube, which
encodes it again, and `promo.png`, its thumbnail (the frame at the scene's
`thumbnail` mark). It has no 2 MB limit, WebM or loop.

Notes:

- The demo pages answer as `margin.example`, `fieldguide.example` and
  `nightsky.example` (`--host-resolver-rules` maps them to the local server),
  so a peek shows a site's name, and the article's links cross sites as they
  would on the web.
- Scenes are recorded three times slower than they play (`SLOW=3`): the
  pointer, the waits, and the extension's own animations and timers are all
  slowed together, and the timeline is brought back to real speed. A laptop on
  its low-power profile then still gives 60 frames a second. What isn't slowed
  is the demo page loading in a peek, so it paints sooner than at `SLOW=1`.
  On a busy machine use `SLOW=6`. While recording, ask the page anything only
  through the recorder's own DevTools session (`shadowBoxes` does): a second one
  puts the animations back at full speed, and they'd play too fast in the video.
- A peek is an empty sheet until its page paints. The camera must be back at 1
  before one opens: close up, that sheet fills the picture and flashes white.
  `holdOpen` in `record.mjs` does this, and `warm` caches the page first.
- A new install opens the tour in a tab; `session()` closes it.
- Recording uses the GPU (`--use-angle=gl-egl`): software rendering paints the
  blurred backdrop too slowly for 60 fps. `VIDEO_GPU=off` turns it off, or set
  it to other Chromium flags. A busy machine drops frames too; the recorder
  prints each scene's frame count and longest gap.
- The window's tabs and toolbar are drawn by the renderer, so a change to
  `chrome-frame.mjs` needs only `render.mjs`, not a new recording. A close-up
  either shows them whole or starts below them, never across them.
- Each scene ends in the state it starts in and loops with a short crossfade;
  Float can't, so it crossfades for longer. The hero starts and ends on the
  plain article; the other peek scenes start with the peek already open.
- Every video is converted to BT.709 and tagged with it, so its first frame has
  the poster's colours in any player.
- `raw/`, `out/` and `.build/` are ignored: they're large and made again by the
  scripts.
