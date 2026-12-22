// Captures the raw screens for the store listing: the built extension (run
// `pnpm build` first), working on the demo pages in store/demo.
//
//   node store/capture.mjs            -> store/raw/*.png (+ raw/points.json)
//
// Uses the Playwright install from dev/e2e (cd dev/e2e && pnpm install), and
// the demo sites and browser session of the videos (video/lib.mjs): a peek's
// address shows a demo site's name, and each window keeps its own profile.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_SETTINGS, session as open, shadowBoxes, startServer } from './video/lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.join(here, 'raw');
fs.mkdirSync(RAW, { recursive: true });

const VIEW = { width: 1440, height: 900 };
// Kept from the last run, so ONLY=<name> leaves the other captures' points.
const pointsFile = path.join(RAW, 'points.json');
const points = fs.existsSync(pointsFile) ? JSON.parse(fs.readFileSync(pointsFile, 'utf8')) : {};

const server = await startServer();
const session = (colorScheme, settings, run) =>
  open({ server, colorScheme, settings, view: VIEW }, (page, { extId }) => run(page, extId));

const settle = (ms) => new Promise((r) => setTimeout(r, ms));
// A point on the link's first line (a wrapped link's box has a gap between lines).
const centre = (page, sel) =>
  page.locator(sel).evaluate((a) => {
    const r = a.getClientRects()[0];
    return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
  });
async function shiftClick(page, sel) {
  const p = await centre(page, sel);
  await page.mouse.move(p.x, p.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up('Shift');
  return p;
}
// ONLY=<name> runs that one capture (points.json keeps the others').
const step = (name, run) => (!process.env.ONLY || process.env.ONLY === name ? run() : undefined);
const shot = (page, name) => page.screenshot({ path: path.join(RAW, `${name}.png`) });

// 1. The peek, open over an article.
await step('hero', () => session('light', BASE_SETTINGS, async (page) => {
  await page.goto(server.url('margin', 'article.html'));
  await page.evaluate(() => scrollTo(0, 260));
  await settle(400);
  await shot(page, 'article');
  points.hero = await shiftClick(page, '#link-memex');
  await settle(2200);
  await page.mouse.move(VIEW.width - 4, VIEW.height - 4); // no hover state on the buttons
  await settle(300);
  await shot(page, 'hero');
}));

// 2. Click and hold: the ring partway round. A long hold keeps it there.
await step('hold', () => session('light', { ...BASE_SETTINGS, holdDuration: 1200 }, async (page) => {
  await page.goto(server.url('margin', 'article.html'));
  await page.evaluate(() => scrollTo(0, 260));
  await settle(400);
  const p = await centre(page, '#link-hypertext');
  points.hold = p;
  // The 1.2 s hold must not finish before both shots: the small close-up
  // (6x, 56 CSS px across, for the magnifier) first, then the page.
  const cdp = await page.context().newCDPSession(page);
  const scroll = await page.evaluate(() => ({ x: scrollX, y: scrollY })); // the clip is in page coordinates
  const clip = { x: p.x + scroll.x - 28, y: p.y + scroll.y - 28, width: 56, height: 56, scale: 6 };
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await settle(880);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', clip });
  await shot(page, 'hold');
  fs.writeFileSync(path.join(RAW, 'hold-zoom.png'), Buffer.from(data, 'base64'));
  points.holdZoom = clip;
  await page.mouse.up();
}));

// 3. Floating tiles: one shrunk to a thumbnail in the corner, one floating
// beside the article, which stays readable and scrollable.
await step('tiles', () => session('light', BASE_SETTINGS, async (page) => {
  await page.goto(server.url('margin', 'article.html'));
  await page.evaluate(() => scrollTo(0, 260));
  await settle(400);
  // Float on a sheet, then Shrink on the tile it becomes, are the same button.
  const minimize = async () => {
    const boxes = await shadowBoxes(page, (n) => n.attrs['data-action'] === 'minimize');
    const b = boxes.filter((b) => b.width > 0 && b.height > 0).at(-1);
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await settle(900);
  };
  await shiftClick(page, '#link-memex');
  await settle(2200);
  await minimize(); // float it
  await minimize(); // shrink it
  await shiftClick(page, '#link-hypertext');
  await settle(2200);
  await minimize();
  await page.mouse.move(40, VIEW.height - 40);
  await settle(400);
  await shot(page, 'tiles');
}));

// 4. A dark site: the frame and buttons follow the page.
await step('dark', () => session('dark', BASE_SETTINGS, async (page) => {
  await page.goto(server.url('sky', 'sky.html'));
  await page.evaluate(() => scrollTo(0, 120));
  await settle(400);
  points.dark = await shiftClick(page, '#link-geminids');
  await settle(2200);
  await page.mouse.move(VIEW.width - 4, VIEW.height - 4);
  await settle(300);
  await shot(page, 'dark');
}));

// 5. The settings page, light and dark.
for (const scheme of ['light', 'dark']) {
  await step('settings', () => session(scheme, BASE_SETTINGS, async (page, extId) => {
    await page.goto(`chrome-extension://${extId}/options.html`);
    await settle(900);
    await shot(page, `settings-${scheme}`);
  }));
}

fs.writeFileSync(path.join(RAW, 'points.json'), JSON.stringify(points, null, 2));
server.close();
console.log('captured', fs.readdirSync(RAW).join(' '));
