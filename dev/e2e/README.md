# End-to-end checks

Scripts that load the built extension (`pnpm build` at the repo root first) and
peek real sites. Setup: `pnpm install --ignore-workspace` in this folder.

| Script | What it checks | Browser |
|---|---|---|
| `real-chrome.mjs [targets\|hosts\|all] [filter]` | Everything below that matters, on your real profile | Your Chrome, through `cdp` |
| `targets.mjs [extDir] <label> [filter]` | 38 popular sites peeked from example.com load (not refused) | Throwaway Chromium |
| `hosts.mjs [extDir] <label> [filter]` | Shift+click, Esc, click-and-hold and backdrop close on popular sites | Throwaway Chromium |
| `ui.mjs [extDir]` | Popup settings, resize, no peeks from inside a peek, Esc, hover shortcut | Throwaway Chromium |
| `fallback.mjs [extDir]` | http-only and blocked sites move to a window; Esc closes it | Throwaway Chromium |
| `hang.mjs`, `bust.mjs` | https upgrade that never answers; same-origin frame-buster | Throwaway Chromium |

`real-chrome.mjs` is the one to trust for site results: the throwaway browser
gets captchas and bot walls (PayPal, NYT, Stack Overflow) after a few runs. It
needs Chrome's remote debugging allowed (chrome://inspect/#remote-debugging) and
the `cdp` daemon; it loads the build as an unpacked extension, works in one
background window and closes it.

Close times are polled, not checked once after a fixed wait: a busy page can
take several hundred ms to close a peek (a same-site peek shares the page's
renderer process), and a fixed 800 ms wait made that look like a failure.

Screenshots and JSON results go to `shots/` (ignored by git).
