# Arc Peek privacy policy

Last updated: December 16, 2026

Arc Peek collects no personal data, and sends nothing to its developer or to
anyone else. It has no account, no analytics, no ads and no tracking.

## What it keeps, and where

- **Your settings** (how peeks open, their size, the animation): kept in your
  browser's extension storage. If you sync your browser, the browser syncs
  them too.
- **The background colour of sites you've peeked**, such as
  `https://example.com → rgb(18 18 18)`, so a dark site doesn't flash white
  the next time it opens. These are kept on your device only, for the 200
  sites peeked most recently, and never from private or incognito windows.

Removing the extension deletes both.

## Permissions

- **Access to all sites:** to show the link you peek inside the page you're on.
  While a peek is open in a tab, a rule in that tab removes the headers that
  stop sites from showing inside another page (X-Frame-Options and the
  Content-Security-Policy). The rule covers only frames in that tab, and it's
  removed when the peek closes.
- **declarativeNetRequest:** the rule above.
- **webNavigation:** to tell when the site in a peek has loaded, or failed to,
  so a site that can't be shown opens in a window instead.
- **contextMenus:** the "Peek link" item when you right-click a link.
- **storage:** the settings and colours above.

## Contact

Questions: open an issue at https://github.com/inj-src/ark-peak/issues.
