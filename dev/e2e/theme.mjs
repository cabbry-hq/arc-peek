// Page-aware theming: the frame and buttons follow the page behind the peek,
// and the sheet starts on the colour the peeked site painted last time.
// Usage: node theme.mjs <extDir> <label> <light|dark> [hostFilter]
// Writes shots/theme-<label>-<scheme>-<host>-<target>-<n>.png and
// shots/theme-<label>-<scheme>.json (frame, button and sheet colours over time).
import fs from 'node:fs';
import { launch, serviceWorker, SHOTS_DIR, OPEN_PEEKS, pressEscape } from './launch.mjs';

const [extDir, label = 'run', scheme = 'dark', filter = ''] = process.argv.slice(2);
const HOSTS = [
  { name: 'hn', url: 'https://news.ycombinator.com/' },
  { name: 'example', url: 'https://example.com/' },
  { name: 'wikipedia', url: 'https://en.wikipedia.org/wiki/Web_browser' },
  { name: 'github', url: 'https://github.com/microsoft/vscode' },
].filter((h) => h.name.includes(filter));
// Pages that keep their own look whatever the OS theme.
const TARGETS = [
  { name: 'light', url: 'https://news.ycombinator.com/news' },
  { name: 'dark', url: 'https://www.spacex.com/' },
];
/** Where to read the frame, the close button's fill (beside its icon) and the sheet. */
function points(vw) {
  // Default size (88% x 94% of 1400 x 900), centred: see .stage in content/style.css.
  const w = Math.min(0.88 * vw, vw - 128);
  const left = Math.round((vw - w) / 2);
  const right = Math.round(left + w);
  const top = 27;
  return { frame: [left - 4, 450], button: [right + 8 + 14 + 18 + 13, top + 48 + 18], sheet: [left + 60, 300] };
}
let POINTS;

const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);
const timings = [];
const reader = await ctx.newPage();
const page = await ctx.newPage();
await page.emulateMedia({ colorScheme: scheme });
page.on('console', (m) => m.text().startsWith('[arc-peek-timing]') && timings.push(m.text()));

/** Pixel values at POINTS in a JPEG screenshot, decoded by the browser. */
const read = (buffer) =>
  reader.evaluate(async ([b64, points]) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${b64}`;
    await img.decode();
    const g = new OffscreenCanvas(img.width, img.height).getContext('2d');
    g.drawImage(img, 0, 0);
    return Object.fromEntries(Object.entries(points).map(([k, [x, y]]) => [k, [...g.getImageData(x, y, 1, 1).data.slice(0, 3)]]));
  }, [buffer.toString('base64'), POINTS]);

const tone = ([r, g, b]) => (0.2126 * r + 0.7152 * g + 0.0722 * b > 128 ? 'L' : 'D');

async function peekOnce(host, target, n) {
  const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(url))?.id, host.url.slice(0, 20));
  POINTS = points(await page.evaluate(() => innerWidth));
  const start = Date.now();
  const frames = [];
  let sampling = true;
  const loop = (async () => {
    while (sampling) {
      const t = Date.now() - start;
      frames.push({ t, buf: await page.screenshot({ type: 'jpeg', quality: 90 }) });
    }
  })();
  await sw.evaluate(([id, url]) => chrome.tabs.sendMessage(id, { type: 'peek:open', url }), [tabId, target.url]);
  await page.waitForTimeout(4000);
  sampling = false;
  await loop;
  const shot = `${SHOTS_DIR}/theme-${label}-${scheme}-${host.name}-${target.name}-${n}.png`;
  await page.screenshot({ path: shot });
  const timeline = [];
  for (const f of frames) timeline.push({ t: f.t, ...(await read(f.buf)) });
  const landed = timeline.filter((f) => f.t > 520);
  // Tones of the sheet interior after it landed, runs collapsed: "DL" = dark then light.
  const sheetTones = landed.map((f) => tone(f.sheet)).join('').replace(/(.)\1+/g, '$1');
  const last = landed.at(-1) ?? timeline.at(-1);
  const peekFrame = page.frames().find((f) => f.url().includes('/peek.html'));
  const bg = peekFrame ? new URL(peekFrame.url()).searchParams.get('bg') : null;
  const open = await page.evaluate(OPEN_PEEKS);
  await pressEscape(page);
  await page.waitForTimeout(600);
  return { host: host.name, target: target.name, n, open, frame: last.frame, button: last.button, sheet: last.sheet, sheetTones, bg, samples: timeline.length, shot };
}

const results = [];
for (const host of HOSTS) {
  await page.goto(host.url, { waitUntil: 'load' }).catch((e) => console.log('goto', host.url, e.message));
  await page.waitForTimeout(1500);
  for (const target of TARGETS) {
    for (const n of [1, 2]) {
      const r = await peekOnce(host, target, n).catch((e) => ({ host: host.name, target: target.name, n, error: e.message }));
      results.push(r);
      console.log(JSON.stringify({ ...r, shot: undefined }));
    }
  }
}
const surfaces = await sw.evaluate(() => chrome.storage.local.get('peek-surfaces'));
console.log('surfaces', JSON.stringify(surfaces));
console.log('timings', JSON.stringify(timings));
fs.writeFileSync(`${SHOTS_DIR}/theme-${label}-${scheme}.json`, JSON.stringify({ results, surfaces, timings }, null, 1));
await ctx.close();
