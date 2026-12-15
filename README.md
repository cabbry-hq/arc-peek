# Arc Peek: Link preview

Preview links in a sheet over the page you're reading, like Peek in the Arc
browser. A browser extension for Chrome and Firefox, built with
[WXT](https://wxt.dev).

## Build

Needs Node 24 and pnpm 12 (the version is pinned in `package.json`; with
Corepack, `corepack enable` picks it up).

```sh
pnpm install --frozen-lockfile
pnpm build            # Chrome:  .output/chrome-mv3
pnpm build:firefox    # Firefox: .output/firefox-mv3
pnpm zip              # .output/arc-peek-<version>-chrome.zip
pnpm zip:firefox      # .output/arc-peek-<version>-firefox.zip and -sources.zip
```

The build was last checked on Linux x64 with Node 24.23 and pnpm 12.11.

`pnpm dev` builds into `.output/chrome-mv3-dev` and rebuilds on changes.

## Layout

- `entrypoints/background.ts`: the header rule that lets a site show in a
  peek while one is open in the tab, and the fallback to a popup window.
- `entrypoints/content/`: the triggers (modifier click, click and hold, the
  shortcut) and the sheet.
- `entrypoints/peek/`: the extension page inside the sheet that frames the site.
- `entrypoints/options/`: the settings page (React).
- `dev/`: test pages and end-to-end checks (`dev/e2e/README.md`).
- `store/`: store listing images and the scripts that make them.
