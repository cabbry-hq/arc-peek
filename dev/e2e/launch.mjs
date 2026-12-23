// Shared setup for the Playwright suites: a throwaway Chromium profile with the
// built extension loaded. Real-Chrome checks live in real-chrome.mjs instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_EXT_DIR = path.resolve(here, '../../.output/chrome-mv3');
export const SHOTS_DIR = path.join(here, 'shots');

// A normal Chrome user agent: "HeadlessChrome" gets bot pages on X and Google.
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

/** CHROME_PATH, else Playwright's own build, else the newest one already downloaded. */
function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const builds = fs.existsSync(cache) ? fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)) : [];
  builds.sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) {
    const bin = path.join(cache, build, 'chrome-linux64/chrome');
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('No Chromium found: run `npx playwright install chromium` or set CHROME_PATH');
}

export async function launch(extDir = DEFAULT_EXT_DIR, { keepTour = false, profile = '' } = {}) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const dir = path.resolve(extDir || DEFAULT_EXT_DIR);
  // Extensions need the "new" headless mode, which Playwright enables through args.
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false,
    executablePath: chromePath(),
    viewport: { width: 1400, height: 900 },
    args: [
      '--headless=new',
      '--mute-audio',
      `--user-agent=${USER_AGENT}`,
      `--disable-extensions-except=${dir}`,
      `--load-extension=${dir}`,
    ],
  });
  // A new install opens the tour in front; the suites want their own tab there.
  const tour = (page) => /\/tour\.html(\?|$)/.test(page.url());
  const opened = ctx.pages().find(tour)
    ?? await ctx.waitForEvent('page', { predicate: (page) => page.waitForURL(/\/tour\.html(\?|$)/, { timeout: 3000 }).then(() => true, () => false), timeout: 5000 }).catch(() => null);
  if (!keepTour) await opened?.close();
  return ctx;
}

export async function serviceWorker(ctx) {
  return ctx.serviceWorkers()[0] ?? ctx.waitForEvent('serviceworker');
}

/**
 * Esc closes a peek at once, taking its frame with it, so the key's release
 * goes to a frame that no longer exists and Playwright waits forever for it to
 * be acknowledged. The page itself is fine; don't wait more than a moment.
 */
/**
 * Logs a PASS or FAIL line; any FAIL makes the script exit non-zero, so a
 * broken run can't pass for a good one.
 */
export function check(label, ok, ...detail) {
  console.log(ok ? 'PASS' : 'FAIL', label, ...detail);
  if (!ok) process.exitCode = 1;
  return ok;
}

/**
 * Open peeks. The shadow root is closed, so count hosts: a peek's host is
 * removed the moment it closes.
 */
export const OPEN_PEEKS = `document.querySelectorAll('arc-peek-view').length`;

export const pressEscape = (page) =>
  Promise.race([page.keyboard.press('Escape').catch(() => {}), new Promise((r) => setTimeout(r, 1000))]);
