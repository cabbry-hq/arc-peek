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
| `firefox.mjs [extDir]` | Peek, header rule, Esc from inside, surface, window fallback, click-and-hold, no nested peeks; with and without `location.ancestorOrigins` | Throwaway headless Firefox |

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

The second run switches off `location.ancestorOrigins`, as in Firefox 140, so
the background's frame-tree answer (`peek:depth`) gets tested too.

The last check, a click after a peek opened by a hold, fails under WebDriver:
the release over the sheet seems to leave the press captured, and the next
click gets no mouseup. It's not yet confirmed with a real mouse.
