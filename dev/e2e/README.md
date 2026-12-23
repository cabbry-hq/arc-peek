# End-to-end checks

Scripts that load the built extension (`pnpm build` at the repo root) and peek
real sites. Install dependencies in this folder with
`pnpm install --ignore-workspace`.

| Script | What it checks | Browser |
|---|---|---|
| `real-chrome.mjs [targets\|hosts\|all] [filter]` | Targets and hosts checks on your real profile | Your Chrome, through `cdp` |
| `targets.mjs <extDir> <label> [filter]` | 38 sites peeked from example.com load without being refused | Throwaway Chromium |
| `hosts.mjs <extDir> <label> [filter]` | Shift+click, Esc, click-and-hold and backdrop close on popular sites | Throwaway Chromium |
| `ui.mjs [extDir]` | Settings page, resize, no peeks from inside a peek, Esc, hover shortcut | Throwaway Chromium |
| `theme.mjs <extDir> <label> <light\|dark> [host]` | Frame and buttons follow the page behind; a second peek of a site starts on its remembered colour | Throwaway Chromium |
| `fallback.mjs [extDir]` | http-only and blocked sites open in a window; Esc closes it | Throwaway Chromium |
| `hang.mjs`, `bust.mjs` | https upgrade that never answers; same-origin frame-buster | Throwaway Chromium |
| `floating.mjs [extDir] [--reduced]` | Local sheet, floating tile, keyboard, resize, min-preview that expands only on a click (which neither page sees) back where the tile was, and iframe continuity | Throwaway headless Firefox |
| `two-peeks.mjs [extDir]` | A sheet over a floating tile: separate addresses and history, Esc closes only the sheet, the tile keeps working, floating the sheet adds a second tile, and both restore | Throwaway headless Firefox, plus its own https server on localhost |
| `multi-tiles.mjs [extDir]` | Several tiles: a new one cascades clear of the last, the one clicked comes to the front (and restores there), each keeps its own history, thumbnails in one corner stack with a gap and close up when one leaves, all restore after a reload, Esc in a tile closes only that one, a fifth tile closes the one used least recently | Throwaway headless Firefox |
| `escape.mjs [extDir]` | Escape closes the page's open dialog first and then the peek; a cookie banner (a non-modal dialog) holds it only while focus is in it; so does a modal dialog inside a shadow root; an overlay that ignores Escape keeps the peek on single presses, a double press always closes it | Throwaway headless Firefox |
| `host-navigation.mjs [extDir]` | With tiles open: a tile on the page's own origin can't frame-bust the tab, the page's button and script redirects still navigate; a site that refuses framing shows in a peek, but the page can't frame it directly, through a second site's frame, or through a copy of the peek page; Back inside the peek to that site keeps it in the peek, and the page left never sees where Back went (no extension event, no navigate event); a link from there to a second refusing site survives two reloads | Throwaway headless Firefox, plus its own https server on localhost |
| `service-worker.mjs [extDir]` | A site with a service worker that refuses framing (like YouTube) stays in the peek: first and second peek, then floating over two host navigations; with a worker that uses navigation preload and one that fetches, on a first visit and after visiting the site itself | Throwaway headless Firefox, plus its own https servers on localhost |
| `direct-csp.mjs [extDir]` | A peek of the page's own site when the page's CSP leaves `'self'` out of `frame-src` (as github.com does): the page shows, logged in (SameSite cookie), with no step in the tab's history; a link in the peek and Back both stay in the peek | Throwaway headless Firefox, plus its own http server |
| `tile-gestures.mjs [extDir]` | The tile hangs past the left, right and bottom edges but never above the top; a double-click on a resize border (tile or sheet) goes to the thumbnail; a double-click on the compact strip brings back the full bar, and one on the full bar's empty space compacts it | Throwaway headless Firefox |
| `tab-history.mjs [extDir]` | Opening a peek, and links, #fragment jumps, pushState, GET forms and a link the page routes itself (Navigation API intercept) inside it, add nothing to the tab's own history; the page's own history.back() and forward() and the peek's buttons walk the peek's steps, never the host's; a modal kept as a same-URL history entry still closes on Back | Throwaway headless Firefox |
| `tab-history-chrome.mjs [extDir]` | The same steps in Chromium leave the tab's history length unchanged; a page's modal (and a modal over it) closes on its own Back without a reload, and doesn't undo a step a frame of the host page added meanwhile; after a host route, Back still closes it; Back from a #fragment jump keeps the document, its scroll and what was typed; Back from a lightbox's own address closes it, and Back from photo 4 shows photo 3, each with the page's state in the popstate event | Throwaway Chromium |
| `tiles-chrome.mjs [extDir]` | Two tiles of other sites: a click into a field of the one behind brings it forward and typing lands in that field, a plain one or one in a shadow root; a new tile leaves a thumbnail in its corner in reach, and the next cascades from it | Throwaway Chromium |
| `back-chrome.mjs [extDir]` | Back inside a peek of another site brings the earlier page back through the peek page; the page left never hears where Back went | Throwaway Chromium |
| `direct-csp-chrome.mjs [extDir]` | As `direct-csp.mjs`, in Chromium | Throwaway Chromium, plus its own http server |
| `scrollbars-chrome.mjs [extDir]` | Peek scrollbars: a box's thumb shows under the pointer, the page's own thumb stays on its track; a site styling a few widgets (like GitHub, also from a later stylesheet, Tailwind classes or nested rules like x.com's) keeps them and ours stay elsewhere; a site styling every scrollbar keeps its own; one that only sets `scrollbar-color` gets ours in its colours, from the first paint and through theme changes, unreadable stylesheets included, while `scrollbar-width` and hidden bars stay its own (screenshots in shots/) | Throwaway Chromium |
| `tour.mjs [extDir] [light\|dark]` | A new install opens the tour; each step dims all but the place to click, with its card beside it, and moves on when its gesture is made there (one click on the strip opens the menu); closing early asks for the peek again; the title bar setting ends as it was; no header rule stays behind | Throwaway Chromium |
| `tour-paths.mjs [extDir] [scenario]` | The tour off its straight path: a title bar that starts as a strip, no network (the peek stays, with its message), skipping or closing the tab half-way (the title bar setting goes back), hold switched off (Shift, Alt, right-click), a double-click on the strip where one click was asked, two peeks at once (it points at the one in front and stays over both) | Throwaway Chromium, four at a time |
| `tour-update.mjs [extDir]` | The tour opens once per edition: in front, with the first update that has it, for someone who never saw it, and not with the update after, a restart, or the update after an install that showed it | Throwaway Chromium, one profile over several starts |
| `tour-firefox.mjs [extDir]` | The same gestures; a temporary add-on opens no tour | Throwaway headless Firefox |
| `firefox.mjs [extDir]` | Peek, header rule, Esc from inside, surface, add-on origin hidden from pages, window fallback, click-and-hold, no nested peeks, the click after a hold | Throwaway headless Firefox |

Use `real-chrome.mjs` for reliable site results. The throwaway browser hits
captchas and bot walls (PayPal, NYT, Stack Overflow) after a few runs. It needs
Chrome remote debugging enabled (`chrome://inspect/#remote-debugging`) and the
`cdp` daemon. It loads the build as an unpacked extension, runs in one
background window, and closes it when done.

Close times are polled instead of checked after a fixed wait. A busy page can
take several hundred ms to close a peek (a same-site peek shares the page's
renderer process), which made a fixed 800 ms wait look like a failure.

Screenshots and JSON results go to `shots/` (ignored by git).

## Firefox

`firefox.mjs` takes the Firefox build (`pnpm build:firefox`, then
`.output/firefox-mv3`) and the test pages on port 5180
(`python3 -m http.server 5180 --bind 127.0.0.1` in `dev/`). Playwright's Firefox
can't load add-ons, so `gecko.mjs` drives Firefox itself through `geckodriver`
(WebDriver BiDi). It needs `firefox`, `geckodriver` and `zip` on the PATH, and
uses its own BiDi port, away from Chrome's debugging port.

In Firefox a frame learns it is inside a peek from the background
(`peek:depth`), never from `location.ancestorOrigins`: the peek page hides its
origin there, which carries an id unique to the install.
