# Arc Peek: Link preview

Preview links in a sheet over the page you're reading, like Peek in the Arc
browser. A browser extension for Chrome and Firefox by
[Cabbry](https://cabbry.com/arc-peek/), built with [WXT](https://wxt.dev).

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
- `entrypoints/tour/`: the tour, opened once by an install or by the update that brings a new
  edition of it (raise `TOUR_EDITION` in `background.ts` to show it to everyone again). It runs the content script's
  own code (`content/run.ts`), so its peeks are real.
- `dev/`: test pages and end-to-end checks (`dev/e2e/README.md`).
- `store/`: store listing images and the scripts that make them.

## Release

Raise `version` in `package.json` on `main`, and `.github/workflows/release.yml`
zips the extension and sends it to the Chrome Web Store for review, then tags
`v<version>`. Firefox Add-ons is wired up too but stays off until the
repository variable `FIREFOX_RELEASE` is `true`. The workflow's header lists the
secrets it needs.

The store listing's text is in `store/description.txt` and its images in
`store/out/` (see `store/README.md`). The privacy policy is at
<https://cabbry.com/arc-peek/privacy/> (in the cabbry.com site's repo); keep it in
step with the listing's Privacy tab.

## License

MIT, see [LICENSE](LICENSE).
