// Captures the raw screens for the store listing: the built extension (run
// `pnpm build` first), working on the demo pages in store/demo.
//
//   node store/capture.mjs            -> store/raw/*.png (+ raw/points.json)
//
// Uses the Playwright install from dev/e2e (cd dev/e2e && pnpm install).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../dev/e2e/node_modules/playwright/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(here, '../.output/chrome-mv3');
const DEMO = path.join(here, 'demo');
const RAW = path.join(here, 'raw');
fs.mkdirSync(RAW, { recursive: true });

// Demo pages over https, with a throwaway certificate: content scripts don't
// run on file://, and the extension moves http peeks to https.
const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-peek-store-'));
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1',
  '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' });
const tls = { key: fs.readFileSync(path.join(certDir, 'key.pem')), cert: fs.readFileSync(path.join(certDir, 'cert.pem')) };
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2' };
const server = https.createServer(tls, (req, res) => {
  const file = path.join(DEMO, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!file.startsWith(DEMO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `https://127.0.0.1:${server.address().port}`;

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const build = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1);
  return path.join(cache, build, 'chrome-linux64/chrome');
}

const VIEW = { width: 1440, height: 900 };
// Kept from the last run, so ONLY=<name> leaves the other captures' points.
const pointsFile = path.join(RAW, 'points.json');
const points = fs.existsSync(pointsFile) ? JSON.parse(fs.readFileSync(pointsFile, 'utf8')) : {};

async function session(colorScheme, settings, run) {
  const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    executablePath: chromePath(),
    viewport: VIEW,
    deviceScaleFactor: 2,
    colorScheme,
    ignoreHTTPSErrors: true,
    args: ['--headless=new', '--hide-scrollbars', '--ignore-certificate-errors', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  await sw.evaluate((s) => chrome.storage.sync.set({ settings: s }), settings);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  try {
    await run(page, extId);
  } finally {
    await ctx.close();
  }
}

const FLOAT_FROM_RIGHT = Number(process.env.FLOAT_X ?? 73);
const SHRINK_FROM_RIGHT = Number(process.env.SHRINK_X ?? 73);
const BAR_HALF = Number(process.env.BAR_Y ?? 19);
const BASE_SETTINGS = { width: 76, height: 88, backdrop: 'blur', animation: 'slideIn', holdStyle: 'ring', holdDuration: 500 };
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
  await page.goto(`${BASE}/article.html`);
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
  await page.goto(`${BASE}/article.html`);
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
  await page.goto(`${BASE}/article.html`);
  await page.evaluate(() => scrollTo(0, 260));
  await settle(400);
  // The newest peek's frame (these demo pages are one site, so peeked directly).
  const peekFrame = async (name) => {
    const frame = page.frames().filter((f) => f.url().includes(name)).at(-1);
    return (await frame.frameElement()).boundingBox();
  };
  // The title bar sits above the frame; Float is the third button from the right.
  const floatIt = async (name) => {
    const box = await peekFrame(name);
    points.floatButton = { x: box.x + box.width - FLOAT_FROM_RIGHT, y: box.y - BAR_HALF };
    await page.mouse.click(points.floatButton.x, points.floatButton.y);
    await settle(900);
  };
  await shiftClick(page, '#link-memex');
  await settle(2200);
  await floatIt('memex.html');
  // Shrink it: the tile's first button from the right of its bar but one.
  const tile = await peekFrame('memex.html');
  await page.mouse.click(tile.x + tile.width - SHRINK_FROM_RIGHT, tile.y - BAR_HALF);
  await settle(900);
  await shiftClick(page, '#link-hypertext');
  await settle(2200);
  await floatIt('hypertext.html');
  await page.mouse.move(40, VIEW.height - 40);
  await settle(400);
  await shot(page, 'tiles');
}));

// 4. A dark site: the frame and buttons follow the page.
await step('dark', () => session('dark', BASE_SETTINGS, async (page) => {
  await page.goto(`${BASE}/sky.html`);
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
fs.rmSync(certDir, { recursive: true, force: true });
console.log('captured', fs.readdirSync(RAW).join(' '));
