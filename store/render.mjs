// Lays out the Chrome Web Store images from the raw captures (store/raw, made
// by capture.mjs) and the extension's icon.
//
//   node store/render.mjs   -> store/out/
//
// Sizes follow https://developer.chrome.com/docs/webstore/images:
//   screenshots 1280x800 (full bleed, square corners), small promo tile
//   440x280, marquee 1400x560, store icon 128x128 (96px of artwork, 16px
//   transparent padding).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../dev/e2e/node_modules/playwright/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.join(here, 'raw');
const OUT = path.join(here, 'out');
const BUILD = path.join(here, '.build');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(BUILD, { recursive: true });

const ICON = process.env.ICON ?? path.resolve(here, '../public/icon/128.png');
const GEIST = path.resolve(here, 'demo/fonts/geist.woff2');
const points = JSON.parse(fs.readFileSync(path.join(RAW, 'points.json'), 'utf8'));
const uri = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
const raw = (name) => uri(path.join(RAW, `${name}.png`));

// The capture is 1440x900 CSS px; on the canvas the window is WIN_W wide.
const CAP_W = 1440;
const CAP_H = 900;

const BRAND = '#4b2eff';
const base = `
@font-face { font-family: 'Geist'; src: url('file://${GEIST}') format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
html, body { width: 100%; height: 100%; overflow: hidden; }
body {
  font-family: 'Geist', system-ui, sans-serif;
  -webkit-font-smoothing: antialiased;
  color: #fff;
  background:
    radial-gradient(900px 520px at 50% -8%, rgb(255 255 255 / 0.16), transparent 70%),
    linear-gradient(165deg, #5b40ff 0%, ${BRAND} 45%, #3218d6 100%);
  position: relative;
}
h1 {
  position: absolute; left: 0; right: 0; top: 52px;
  text-align: center; font-size: 42px; line-height: 1.1; font-weight: 640; letter-spacing: -0.025em;
}
.win {
  position: absolute; border-radius: 14px; overflow: hidden; background: #fff;
  box-shadow: 0 1px 0 rgb(255 255 255 / 0.5) inset, 0 30px 80px rgb(16 6 90 / 0.45), 0 8px 24px rgb(16 6 90 / 0.3);
}
.bar { height: 34px; display: flex; align-items: center; gap: 8px; padding: 0 14px; background: #ececf1; }
.bar i { width: 11px; height: 11px; border-radius: 50%; background: #c9c9d2; }
.bar b { margin: 0 auto; width: 38%; height: 20px; border-radius: 10px; background: #fff; }
.win.dark { background: #1c1c22; }
.win.dark .bar { background: #2a2a31; }
.win.dark .bar i { background: #4a4a55; }
.win.dark .bar b { background: #1c1c22; }
.win img { display: block; width: 100%; }
`;

/** A window holding a capture: returns its HTML and where capture point (x, y) lands. */
function windowAt({ img, left, top, width, dark = false }) {
  const scale = width / CAP_W;
  const html = `<div class="win${dark ? ' dark' : ''}" style="left:${left}px;top:${top}px;width:${width}px">
    <div class="bar"><i></i><i></i><i></i><b></b></div><img src="${img}"></div>`;
  const at = (p) => ({ x: left + p.x * scale, y: top + 34 + p.y * scale });
  return { html, at, scale };
}

function screenshot(title, body) {
  return { width: 1280, height: 800, html: `<style>${base}</style><h1>${title}</h1>${body}` };
}

const WIN = { left: 100, top: 142, width: 1080 };

const assets = {};

assets['screenshot-1-peek'] = screenshot(
  'Preview links without leaving the page',
  windowAt({ img: raw('hero'), ...WIN }).html,
);

{
  // The ring, magnified in a circle beside it, from the 6x close-up.
  const w = windowAt({ img: raw('hold'), ...WIN });
  const p = w.at(points.hold);
  const R = 118;
  const cx = p.x + 250;
  const cy = p.y - 40;
  const lens = `<div style="position:absolute;left:${cx - R}px;top:${cy - R}px;width:${2 * R}px;height:${2 * R}px;border-radius:50%;
      overflow:hidden;border:5px solid #fff;box-shadow:0 20px 50px rgb(16 6 90 / .45);background:#fbf9f6">
      <img src="${raw('hold-zoom')}" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover">
    </div>`;
  const mark = `<div style="position:absolute;left:${p.x - 20}px;top:${p.y - 20}px;width:40px;height:40px;border-radius:50%;border:3px solid ${BRAND}"></div>`;
  const ang = Math.atan2(cy - p.y, cx - p.x);
  const len = Math.hypot(cx - p.x, cy - p.y) - R - 20;
  const line = `<div style="position:absolute;left:${p.x + Math.cos(ang) * 20}px;top:${p.y + Math.sin(ang) * 20 - 1.5}px;width:${len}px;height:3px;background:${BRAND};
      transform-origin:0 50%;transform:rotate(${ang}rad);border-radius:2px"></div>`;
  assets['screenshot-2-hold'] = screenshot('Click and hold any link to peek', w.html + mark + line + lens);
}

assets['screenshot-3-dark'] = screenshot(
  'At home on light and dark sites',
  windowAt({ img: raw('dark'), ...WIN, dark: true }).html,
);

{
  // A smaller peek, the larger size it can be dragged to, and the cursor on its edge.
  const w = windowAt({ img: raw('resize'), ...WIN });
  const r = points.resize;
  const tl = w.at({ x: r.x, y: r.y });
  const br = w.at({ x: r.x + r.width, y: r.y + r.height });
  const grow = 92 * w.scale; // the outline: 92 capture px wider on each side
  const ghost = `<div style="position:absolute;left:${tl.x - 9 * w.scale - grow}px;top:${tl.y - 9 * w.scale}px;
      width:${br.x - tl.x + 18 * w.scale + 2 * grow}px;height:${br.y - tl.y + 18 * w.scale}px;border-radius:${20 * w.scale}px;
      border:2.5px dashed ${BRAND}"></div>`;
  const ex = br.x + 5 * w.scale;
  const ey = (tl.y + br.y) / 2;
  const cursor = `<svg style="position:absolute;left:${ex - 22}px;top:${ey - 22}px;width:44px;height:44px;filter:drop-shadow(0 3px 6px rgb(0 0 0 / .3))" viewBox="0 0 44 44">
      <path d="M4 22 L13 13 V18.5 H31 V13 L40 22 L31 31 V25.5 H13 V31 Z" fill="#111" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/>
    </svg>`;
  assets['screenshot-4-resize'] = screenshot('Drag the edges to make it your size', w.html + ghost + cursor);
}

{
  const back = windowAt({ img: raw('settings-light'), left: 70, top: 150, width: 760 });
  const front = windowAt({ img: raw('settings-dark'), left: 450, top: 250, width: 760, dark: true });
  assets['screenshot-5-settings'] = screenshot('Pick the trigger, size and look', back.html + front.html);
}

// Promo images: the brand first, no screenshots, little text.
const icon = uri(ICON);
const sheetArt = (w, h, { ring = true } = {}) => `
  <div style="position:absolute;inset:0;border-radius:${h * 0.06}px;background:rgb(255 255 255 / .14);border:1px solid rgb(255 255 255 / .25)">
    ${[0.16, 0.26, 0.36, 0.46, 0.56, 0.66, 0.76].map((t, i) => `<i style="position:absolute;left:8%;top:${t * 100}%;width:${[70, 84, 62, 80, 74, 58, 68][i]}%;height:${h * 0.032}px;border-radius:99px;background:rgb(255 255 255 / .22)"></i>`).join('')}
  </div>
  <div style="position:absolute;left:18%;top:20%;width:74%;height:94%;border-radius:${h * 0.07}px;background:#fff;
      box-shadow:0 0 0 ${h * 0.03}px rgb(233 235 239 / .92), 0 ${h * 0.08}px ${h * 0.2}px rgb(16 6 90 / .45)">
    <div style="position:absolute;left:9%;top:11%;width:46%;height:${h * 0.07}px;border-radius:99px;background:#1d1b22"></div>
    ${[0.27, 0.36, 0.45, 0.54, 0.63].map((t, i) => `<i style="position:absolute;left:9%;top:${t * 100}%;width:${[80, 72, 84, 64, 76][i]}%;height:${h * 0.03}px;border-radius:99px;background:#e3e4ea"></i>`).join('')}
    <div style="position:absolute;left:9%;top:74%;width:36%;height:${h * 0.15}px;border-radius:${h * 0.03}px;background:linear-gradient(135deg,#c9c2ff,#eef0ff)"></div>
  </div>
  ${ring ? `<svg style="position:absolute;left:3%;top:9%;width:${h * 0.15}px;height:${h * 0.15}px" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="10" fill="rgb(20 10 80 / .55)"/>
      <circle cx="12" cy="12" r="8" fill="none" stroke="rgb(255 255 255 / .35)" stroke-width="2"/>
      <circle cx="12" cy="12" r="8" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-dasharray="50.3" stroke-dashoffset="14" transform="rotate(-90 12 12)"/>
    </svg>` : ''}`;

assets['promo-small-440x280'] = {
  width: 440,
  height: 280,
  html: `<style>${base}</style>
    <img src="${icon}" style="position:absolute;left:30px;top:44px;width:84px;height:84px;border-radius:20px;box-shadow:0 10px 24px rgb(16 6 90 / .35), 0 0 0 2px rgb(255 255 255 / .35)">
    <div style="position:absolute;left:30px;top:150px;font-size:40px;font-weight:700;letter-spacing:-0.035em;line-height:1">Arc Peek</div>
    <div style="position:absolute;left:30px;top:200px;font-size:17px;font-weight:500;opacity:.85;line-height:1.25">Preview links<br>in place</div>
    <div style="position:absolute;left:226px;top:52px;width:250px;height:190px">${sheetArt(250, 190)}</div>`,
};

assets['promo-marquee-1400x560'] = {
  width: 1400,
  height: 560,
  html: `<style>${base}</style>
    <img src="${icon}" style="position:absolute;left:110px;top:118px;width:120px;height:120px;border-radius:28px;box-shadow:0 16px 40px rgb(16 6 90 / .35), 0 0 0 3px rgb(255 255 255 / .35)">
    <div style="position:absolute;left:110px;top:274px;font-size:84px;font-weight:700;letter-spacing:-0.04em;line-height:1">Arc Peek</div>
    <div style="position:absolute;left:112px;top:380px;font-size:30px;font-weight:500;opacity:.88">Preview any link without leaving the page</div>
    <div style="position:absolute;left:800px;top:96px;width:520px;height:390px">${sheetArt(520, 390)}</div>`,
};

// Store icon: the 128px icon's artwork at 96px, inside 16px of transparent padding.
assets['icon-store-128'] = {
  width: 128,
  height: 128,
  transparent: true,
  html: `<style>html,body{margin:0;background:transparent}</style>
    <img src="${icon}" style="position:absolute;left:16px;top:16px;width:96px;height:96px;border-radius:22px;image-rendering:auto">`,
};

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const build = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1);
  return path.join(cache, build, 'chrome-linux64/chrome');
}

const browser = await chromium.launch({ executablePath: chromePath(), args: ['--allow-file-access-from-files'] });
const only = process.argv[2];
for (const [name, a] of Object.entries(assets)) {
  if (only && !name.includes(only)) continue;
  const page = await browser.newPage({ viewport: { width: a.width, height: a.height }, deviceScaleFactor: 1 });
  const file = path.join(BUILD, `${name}.html`);
  fs.writeFileSync(file, `<!doctype html><meta charset="utf-8">${a.html}`);
  await page.goto(`file://${file}`);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), omitBackground: !!a.transparent });
  await page.close();
  console.log('wrote', `out/${name}.png`);
}
await browser.close();
