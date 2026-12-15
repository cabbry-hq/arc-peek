// Use popular sites as the HOST page: trigger a peek on one of their own links
// with shift+click and with click-and-hold, then close with Esc and a backdrop
// click. Closing is polled, so a slow close shows up as a time, not a failure.
// usage: node hosts.mjs <extensionDir> <label> [filter]
import { launch, serviceWorker, SHOTS_DIR, pressEscape, check, OPEN_PEEKS } from './launch.mjs';
import { HOST_PAGES } from './sites.mjs';
import fs from 'node:fs';
import path from 'node:path';

const [extDir, label, filter] = process.argv.slice(2);
const outDir = path.join(SHOTS_DIR, `hosts-${label}`);
fs.mkdirSync(outDir, { recursive: true });

const HOSTS = HOST_PAGES.filter((h) => !filter || h.includes(filter));

const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);
const extId = new URL(sw.url()).host;

const peekState = (page) => page.evaluate(OPEN_PEEKS);

/** ms until no peek is open, or null if one is still open after `limit` ms. */
async function timeToClose(page, limit = 5000) {
  const start = Date.now();
  while (Date.now() - start < limit) {
    if ((await peekState(page)) === 0) return Date.now() - start;
    await page.waitForTimeout(50);
  }
  return null;
}

/**
 * Where keyboard focus is: the focused element of the top page, then whether
 * the previewed page (the peek page's own frame) has focus.
 */
async function focusChain(page) {
  const top = await page.evaluate(() => [document.activeElement?.localName, document.hasFocus()].join('>'));
  const peek = page.frames().find((f) => f.url().startsWith(`chrome-extension://${extId}/peek.html`));
  const inner = await peek?.childFrames()[0]?.evaluate(() => document.hasFocus()).catch(() => null);
  return `${top}>${inner ? 'previewed-page' : 'not-in-page'}`;
}

async function targetFrameStatus(page) {
  const peek = page.frames().find((f) => f.url().startsWith(`chrome-extension://${extId}/peek.html`));
  const child = peek?.childFrames()[0];
  if (!child) return 'no-frame';
  const url = child.url();
  if (url.startsWith('chrome-error://')) return 'REFUSED';
  return `ok ${url.slice(0, 60)}`;
}

/** First visible, real http(s) link that isn't a same-page anchor. */
async function pickLink(page) {
  const links = page.locator('a[href]:visible');
  const n = Math.min(await links.count(), 80);
  for (let i = 0; i < n; i++) {
    const link = links.nth(i);
    const box = await link.boundingBox().catch(() => null);
    if (!box || box.width < 20 || box.height < 8 || box.y < 40 || box.y > 800) continue;
    const href = await link.evaluate((a) => a.href).catch(() => '');
    if (!/^https?:/.test(href) || href.includes('#')) continue;
    return { link, box, href };
  }
  return null;
}

for (const host of HOSTS) {
  const page = await ctx.newPage();
  const row = { host };
  try {
    await page.goto(host, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3500);
    // Dismiss cookie walls that cover links, if any.
    for (const name of [/accept all/i, /^accept$/i, /allow all/i, /agree/i]) {
      const b = page.getByRole('button', { name }).first();
      if (await b.isVisible().catch(() => false)) await b.click().catch(() => {});
    }
    const picked = await pickLink(page);
    if (!picked) {
      row.result = 'no-link-found';
    } else {
      const { box, href } = picked;
      row.href = href.slice(0, 60);
      const cx = box.x + Math.min(box.width / 2, 40);
      const cy = box.y + box.height / 2;

      // 1. shift+click
      await page.keyboard.down('Shift');
      await page.mouse.click(cx, cy);
      await page.keyboard.up('Shift');
      await page.waitForTimeout(5000);
      row.shiftClick = (await peekState(page)) ? await targetFrameStatus(page) : 'NOT-OPENED';
      row.pages = ctx.pages().length;
      await page.screenshot({ path: path.join(outDir, new URL(host).host + '-shift.png') });

      // 2. Esc with focus inside the previewed page
      row.focusAtEsc = await focusChain(page);
      await pressEscape(page);
      row.escMs = await timeToClose(page);
      if (row.escMs == null) {
        await page.mouse.click(5, 450); // backdrop
        await timeToClose(page);
      }

      // 3. click and hold the link until the ring fills
      const before = page.url();
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.waitForTimeout(800); // default hold is 500 ms
      const openWhileHeld = await peekState(page);
      await page.mouse.up();
      await page.waitForTimeout(3500);
      row.hold = openWhileHeld ? await targetFrameStatus(page) : 'NOT-OPENED';
      row.holdKeptPage = page.url() === before; // the release must not follow the link
      row.ringLeft = await page.evaluate(() => document.querySelectorAll('arc-peek-hold').length);

      // 4. click outside the panel closes
      await page.mouse.click(5, 450);
      row.backdropMs = await timeToClose(page);
    }
  } catch (e) {
    row.result = 'error: ' + String(e.message).split('\n')[0];
  }
  console.log(JSON.stringify(row));
  // The one outcome that must never happen: a site refusing inside the peek.
  if (row.shiftClick === 'REFUSED' || row.hold === 'REFUSED') check(`${host} not refused`, false);
  if (row.ringLeft) check(`${host} no hold indicator left`, false);
  for (const p of ctx.pages()) if (p !== page) await p.close().catch(() => {});
  await page.close();
}
await ctx.close();
