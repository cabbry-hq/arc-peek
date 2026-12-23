// The tour opens once per edition (TOUR_EDITION in background.ts): with the
// update that brings it, not with the ones after. One profile, and one folder
// whose version goes up, as the store would do it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { check, DEFAULT_EXT_DIR, launch, serviceWorker } from './launch.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-peek-update-'));
const ext = path.join(dir, 'ext');
fs.cpSync(path.resolve(process.argv[2] ?? DEFAULT_EXT_DIR), ext, { recursive: true });
const manifest = path.join(ext, 'manifest.json');
const release = (version) =>
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), version }));

const profile = path.join(dir, 'profile');
const tours = (ctx) => ctx.pages().filter((page) => page.url().includes('/tour.html'));
const urls = (ctx) => tours(ctx).map((page) => page.url()).join();

try {
  release('1.5.2');
  let ctx = await launch(ext, { profile, keepTour: true });
  await sleep(1000);
  check('an install opens the tour, once', tours(ctx).length === 1 && urls(ctx).endsWith('/tour.html'), urls(ctx));
  const id = new URL((await serviceWorker(ctx)).url()).host;
  await tours(ctx)[0]?.close();

  // Reloading from chrome://extensions with a new version in the folder is an
  // update to Chrome. The worker's handle dies with it: read through a page.
  const extensions = await ctx.newPage();
  await extensions.goto('chrome://extensions/');
  // Without developer mode an unpacked extension stays off after a reload.
  await extensions.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  const inExtension = async (fn) => {
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${id}/options.html`);
    const value = await page.evaluate(fn);
    await page.close();
    return value;
  };
  const shown = () => inExtension(async () => (await chrome.storage.local.get('tour-shown'))['tour-shown']);
  const update = async (version) => {
    release(version);
    await extensions.bringToFront();
    await extensions.evaluate((id) => chrome.developerPrivate.reload(id, { failQuietly: true }), id);
    await sleep(2500);
    const now = await extensions.evaluate(async (id) => (await chrome.developerPrivate.getExtensionInfo(id)).version, id);
    check(`updated to ${version}`, now === version, now);
  };

  check('and records it', (await shown()) === 1);
  await update('1.5.3');
  check('an update after that install opens nothing', tours(ctx).length === 0, urls(ctx));

  // Someone who installed before the tour existed has nothing recorded.
  await inExtension(() => chrome.storage.local.remove('tour-shown'));
  await update('1.6.0');
  check('their update opens the tour, once', tours(ctx).length === 1 && urls(ctx).endsWith('?updated'), urls(ctx));
  const front = await tours(ctx)[0]?.evaluate(async () => (await chrome.tabs.getCurrent()).active);
  check('in front', front === true, front);
  check('it says why it is there', /was updated/.test(await tours(ctx)[0]?.locator('h1').first().textContent()));
  await tours(ctx)[0]?.close();
  await update('1.6.1');
  check('the update after that opens nothing', tours(ctx).length === 0, urls(ctx));
  await ctx.close();

  ctx = await launch(ext, { profile, keepTour: true });
  check('nor does a restart', tours(ctx).length === 0, urls(ctx));
  await ctx.close();
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
