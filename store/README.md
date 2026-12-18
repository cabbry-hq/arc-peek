# Store listing images

Images for the Chrome Web Store listing, made from the real extension running on
demo pages written for them (`demo/`), so no other site's content or branding
appears.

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
extension loaded, at 1440×900 and twice the pixel density.
