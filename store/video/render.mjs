// Turns the recordings (raw/<scene>, made by record.mjs) into the finished
// videos: the browser window with rounded corners and a soft shadow on a calm
// background, a camera that eases in on each action and back out, and a large
// cursor drawn on the logged pointer path with a press effect on clicks.
//
//   node store/video/render.mjs            -> store/video/out/
//   node store/video/render.mjs hold dark  -> only those scenes
//
// For each scene: <scene>.mp4 (H.264), <scene>.webm (VP9), <scene>.webp (the
// poster: the first frame) and <scene>-sheet.png (frames across its length,
// for checking). The promo, which YouTube encodes again, is one high-quality
// MP4 at 1920x1080 and promo.png, its thumbnail.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../dev/e2e/node_modules/playwright/index.mjs';
import { chromeFrame, FRAME_CSS, FRAME_H } from '../chrome-frame.mjs';
import { PROMO_VIEW, VIEW } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.join(here, 'raw');
const OUT = path.join(here, 'out');
const BUILD = path.join(here, '.build');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(BUILD, { recursive: true });
const GEIST = path.resolve(here, '../demo/fonts/geist.woff2');

const FPS = Number(process.env.FPS ?? 60);
/**
 * The canvas, and the window on it at rest: `scale` canvas px per CSS px of the
 * page. `pill` is the key caps' and captions' height and gap from the bottom.
 */
const LAYOUTS = {
  clip: { W: 1440, H: 900, left: 144, top: 38, scale: 1, view: VIEW, pill: { height: 38, bottom: 8, font: 17 } },
  promo: { W: 1920, H: 1080, left: 144, top: 30, scale: 1.2, view: PROMO_VIEW, pill: { height: 50, bottom: 14, font: 23 }, video: true },
};
const layoutOf = (timeline) => {
  const L = LAYOUTS[timeline.layout ?? 'clip'];
  const frameH = FRAME_H * L.scale;
  return { ...L, width: L.view.width * L.scale, height: L.view.height * L.scale + frameH, frameH, pageTop: L.top + frameH };
};
/** Space a close-up leaves above the window when it shows the browser's bars. */
const MARGIN = 14;
/** Biggest file we want for each format, in bytes. */
const BUDGET = 2_000_000;

// ---------------------------------------------------------------------------
// The timeline: what the camera, cursor and key caps do at each moment.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) ** 3;

function plan(timeline) {
  const L = layoutOf(timeline);
  const { W, H } = L;
  /** Page CSS px to canvas px. */
  const toCanvas = (x, y) => ({ x: L.left + x * L.scale, y: L.pageTop + y * L.scale });
  const ev = timeline.events;
  const tIn = ev.find((e) => e.type === 'mark' && e.name === 'in').t;
  const tOut = ev.find((e) => e.type === 'mark' && e.name === 'out').t;
  const pointer = ev.filter((e) => e.type === 'pointer');
  const presses = ev.filter((e) => e.type === 'down' || e.type === 'up');
  const keys = [];
  for (const e of ev) {
    if (e.type === 'keydown' && e.label) keys.push({ label: e.label, from: e.t, to: Infinity });
    if (e.type === 'keyup' && e.label) {
      const k = keys.findLast((k) => k.label === e.label && k.to === Infinity);
      if (k) k.to = e.t;
    }
  }

  // Camera: each target holds until the next; a critically damped spring
  // follows it (zoom in log space), so every move starts and lands softly.
  const cams = ev.filter((e) => e.type === 'camera').map((e) => {
    const zoom = e.zoom;
    const c = toCanvas(e.x, e.y);
    // Keep the view on the canvas.
    const hw = W / 2 / zoom;
    const hh = H / 2 / zoom;
    let y = clamp(c.y, hh, H - hh);
    // A close-up never rests with its top edge cutting through the browser's
    // tabs or toolbar: it takes in all of them, or starts below them.
    const top = y - hh;
    if (top > L.top - MARGIN && top < L.pageTop) {
      y = hh + (top - (L.top - MARGIN) < L.pageTop - top ? L.top - MARGIN : L.pageTop);
    }
    return { t: e.t, s: Math.log(zoom), x: clamp(c.x, hw, W - hw), y };
  });
  if (!cams.length || cams[0].t > tIn) cams.unshift({ t: tIn - 10, s: 0, x: W / 2, y: H / 2 });
  const OMEGA = Number(process.env.CAMERA_OMEGA ?? 6);
  const DT = 1 / 600;
  const camPath = [];
  {
    let i = 0;
    while (i + 1 < cams.length && cams[i + 1].t <= tIn - 2) i++;
    const st = { ...cams[i] };
    const v = { s: 0, x: 0, y: 0 };
    for (let t = tIn - 2; t <= tOut + 0.5; t += DT) {
      while (i + 1 < cams.length && cams[i + 1].t <= t) i++;
      const target = cams[i];
      for (const k of ['s', 'x', 'y']) {
        const a = OMEGA * OMEGA * (target[k] - st[k]) - 2 * OMEGA * v[k];
        v[k] += a * DT;
        st[k] += v[k] * DT;
      }
      camPath.push({ t, z: Math.exp(st.s), x: st.x, y: st.y });
    }
  }
  const camAt = (t) => camPath[clamp(Math.round((t - (tIn - 2)) / DT), 0, camPath.length - 1)];

  const pointerAt = (t) => {
    let lo = 0;
    let hi = pointer.length - 1;
    if (t <= pointer[0].t) return pointer[0];
    if (t >= pointer[hi].t) return pointer[hi];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pointer[mid].t <= t) lo = mid;
      else hi = mid;
    }
    const a = pointer[lo];
    const b = pointer[hi];
    const k = b.t - a.t > 0.06 ? 0 : (t - a.t) / (b.t - a.t); // a long gap is a rest, not a move
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
  };

  /** 0 = up, 1 = fully pressed; plus the time since the last press, for its ripple. */
  const pressAt = (t) => {
    let amount = 0;
    let since = Infinity;
    const last = presses.filter((p) => p.t <= t).at(-1);
    const lastDown = presses.filter((p) => p.type === 'down' && p.t <= t).at(-1);
    if (lastDown) since = t - lastDown.t;
    if (last?.type === 'down') amount = easeOut(clamp((t - last.t) / 0.08, 0, 1));
    else if (last?.type === 'up') {
      const pressedFor = last.t - (lastDown?.t ?? last.t);
      const peak = easeOut(clamp(pressedFor / 0.08, 0, 1));
      amount = peak * (1 - easeOut(clamp((t - last.t) / 0.16, 0, 1)));
    }
    return { amount, since };
  };

  const keyAt = (t) => {
    const k = keys.findLast((k) => k.from - 0.04 <= t && t <= Math.min(k.to, k.from + 3) + 0.55);
    if (!k) return null;
    const end = Math.min(k.to, k.from + 3) + 0.55;
    const opacity = Math.min(smooth(clamp((t - (k.from - 0.04)) / 0.14, 0, 1)), smooth(clamp((end - t) / 0.22, 0, 1)));
    return { label: k.label, opacity, down: t <= k.to };
  };

  const captions = ev.filter((e) => e.type === 'caption');
  const captionAt = (t) => {
    const c = captions.findLast((c) => c.t <= t);
    if (!c || t > c.t + c.ms / 1000) return null;
    const opacity = Math.min(smooth(clamp((t - c.t) / 0.2, 0, 1)), smooth(clamp((c.t + c.ms / 1000 - t) / 0.25, 0, 1)));
    return { label: c.text, opacity, down: false };
  };

  const frames = timeline.frames;
  const frameAt = (t) => {
    let lo = 0;
    let hi = frames.length - 1;
    if (t < frames[0].t) return frames[0].file;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= t) lo = mid;
      else hi = mid;
    }
    return frames[hi].t <= t ? frames[hi].file : frames[lo].file;
  };

  const state = (t) => {
    const p = pointerAt(t);
    const c = toCanvas(p.x, p.y);
    return { frame: frameAt(t), cam: camAt(t), cursor: { ...c, ...pressAt(t) }, key: keyAt(t) ?? captionAt(t) };
  };
  const mark = (name) => ev.find((e) => e.type === 'mark' && e.name === name)?.t;
  return { tIn, tOut, state, mark };
}

// ---------------------------------------------------------------------------
// The canvas: drawn in Chromium, one screenshot per output frame.

function composeHtml(timeline) {
  const { theme, address } = timeline;
  const L = layoutOf(timeline);
  const { W, H, pill } = L;
  const dark = theme === 'dark';
  const backdrop = dark
    ? `radial-gradient(900px 600px at 18% 0%, #2b2552 0%, transparent 65%),
       radial-gradient(900px 700px at 100% 100%, #241c4f 0%, transparent 60%),
       linear-gradient(160deg, #19162b, #110f1d)`
    : `radial-gradient(1000px 650px at 12% -5%, #f7f5ff 0%, transparent 62%),
       radial-gradient(1000px 760px at 104% 108%, #d6cdfb 0%, transparent 62%),
       linear-gradient(160deg, #eeeafd, #e3ddfb)`;
  const frame = chromeFrame({ address, theme, width: L.width, scale: L.scale });
  const shadow = dark
    ? '0 0 0 1px rgb(255 255 255 / .08), 0 40px 90px -20px rgb(0 0 0 / .65), 0 12px 30px -10px rgb(0 0 0 / .5)'
    : '0 0 0 1px rgb(40 24 120 / .08), 0 40px 90px -24px rgb(52 30 160 / .38), 0 12px 30px -12px rgb(52 30 160 / .22)';
  return `<!doctype html><meta charset="utf-8"><style>
@font-face { font-family: 'Geist'; src: url('file://${GEIST}') format('woff2'); font-weight: 100 900; }
* { box-sizing: border-box; margin: 0; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #000; }
.layer { position: absolute; inset: 0; overflow: hidden; }
.cam { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; transform-origin: 0 0; }
.bg { position: absolute; inset: -${H}px -${W}px; background: ${dark ? '#110f1d' : '#e3ddfb'}; }
.bg i { position: absolute; left: ${W}px; top: ${H}px; width: ${W}px; height: ${H}px; background: ${backdrop}; }
.win { position: absolute; left: ${L.left}px; top: ${L.top}px; width: ${L.width}px; height: ${L.height}px;
  border-radius: ${12 * L.scale}px; overflow: hidden; background: ${dark ? '#1c1e22' : '#fff'}; box-shadow: ${shadow}; }
${FRAME_CSS}.shot { position: absolute; left: 0; top: ${L.frameH}px; width: ${L.width}px; height: ${L.height - L.frameH}px; display: block; }
.cursor { position: absolute; left: 0; top: 0; width: 30px; height: 30px; transform-origin: 0 0; }
.cursor svg { position: absolute; left: -5px; top: -3px; width: 30px; height: 36px; overflow: visible;
  filter: drop-shadow(0 2px 3px rgb(20 10 60 / .35)); transform-origin: 5px 3px; }
.ripple { position: absolute; border-radius: 50%; border: 2px solid rgb(75 46 255 / .55); background: rgb(75 46 255 / .10); }
.key { position: absolute; left: 50%; bottom: ${pill.bottom}px; transform: translateX(-50%); padding: 0 ${pill.height * 0.42}px; height: ${pill.height}px; border-radius: ${pill.height * 0.32}px;
  white-space: nowrap;
  display: flex; align-items: center; gap: 8px; font: 560 ${pill.font}px/1 'Geist', sans-serif; letter-spacing: 0.01em;
  color: #fff; background: rgb(24 20 40 / .78); box-shadow: 0 10px 30px -8px rgb(20 10 60 / .45), inset 0 0 0 1px rgb(255 255 255 / .12);
  backdrop-filter: blur(8px); }
${dark ? `.key { color: #16151a; background: rgb(240 238 250 / .92); box-shadow: 0 10px 30px -8px rgb(0 0 0 / .6), inset 0 0 0 1px rgb(255 255 255 / .5); }` : ''}
</style>
<div id="a" class="layer"></div><div id="b" class="layer"></div>
<script>
const W = ${W}, H = ${H};
function build(layer) {
  layer.innerHTML = \`<div class="cam"><div class="bg"><i></i></div>
    <div class="win">${frame.html}<img class="shot" decoding="sync"></div>
    <div class="ripple"></div>
    <div class="cursor"><svg viewBox="0 0 30 36"><path d="M5 3 L5 28.5 L11.2 22.6 L15.3 31.8 L19.6 29.9 L15.6 20.9 L24.2 20.9 Z"
      fill="#16151a" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/></svg></div></div>
    <div class="key"></div>\`;
  return { root: layer, cam: layer.querySelector('.cam'), shot: layer.querySelector('.shot'), cursor: layer.querySelector('.cursor'),
    svg: layer.querySelector('.cursor svg'), ripple: layer.querySelector('.ripple'), key: layer.querySelector('.key') };
}
const layers = [build(document.getElementById('a')), build(document.getElementById('b'))];
const cache = new Map();
function load(src) {
  if (!cache.has(src)) {
    const img = new Image();
    img.src = src;
    cache.set(src, img.decode().then(() => img));
    if (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  return cache.get(src);
}
async function paint(L, s) {
  const img = await load(s.frame);
  if (L.shot.src !== img.src) {
    L.shot.src = img.src;
    await L.shot.decode(); // never a frame of the empty window between two pictures
  }
  const { z, x, y } = s.cam;
  L.cam.style.transform = \`translate(\${W / 2}px, \${H / 2}px) scale(\${z}) translate(\${-x}px, \${-y}px)\`;
  const c = s.cursor;
  L.cursor.style.transform = \`translate(\${c.x}px, \${c.y}px)\`;
  // The cursor grows less than the page when the camera zooms in, so it doesn't hide what it points at.
  L.svg.style.transform = \`scale(\${${L.scale} * (1 - 0.16 * c.amount) / Math.sqrt(z)})\`;
  const r = c.since < 0.45 ? ${L.scale} * (7 + 22 * (1 - (1 - c.since / 0.45) ** 3)) / Math.sqrt(z) : 0;
  const ro = c.since < 0.45 ? 0.9 * (1 - c.since / 0.45) : 0;
  Object.assign(L.ripple.style, { left: c.x - r + 'px', top: c.y - r + 'px', width: 2 * r + 'px', height: 2 * r + 'px', opacity: ro });
  if (s.key) {
    L.key.textContent = s.key.label;
    L.key.style.opacity = s.key.opacity;
    L.key.style.transform = \`translateX(-50%) translateY(\${(1 - s.key.opacity) * 8}px) scale(\${s.key.down ? 0.97 : 1})\`;
  } else L.key.style.opacity = 0;
}
window.draw = async (a, b, mix) => {
  await paint(layers[0], a);
  layers[1].root.style.display = b ? '' : 'none';
  if (b) {
    await paint(layers[1], b);
    layers[1].root.style.opacity = mix;
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
};
</script>`;
}

// ---------------------------------------------------------------------------

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const build = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1);
  return path.join(cache, build, 'chrome-linux64/chrome');
}

const ffmpeg = (args) => new Promise((resolve, reject) => {
  const run = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'inherit', 'inherit'] });
  run.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}: ${args.at(-1)}`))));
});

/**
 * RGB to BT.709 video, and says so in the file. Untagged, a player guesses, and
 * the colours can shift between the poster and the first frame.
 */
const BT709 = ['-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];

/** Encodes `src` with the quality setting stepped up until the file fits the budget. */
async function encodeWithin(name, steps, args) {
  for (const q of steps) {
    await ffmpeg(args(q));
    const size = fs.statSync(name).size;
    if (size <= BUDGET) return { q, size };
    console.log(`  ${path.basename(name)} ${(size / 1e6).toFixed(2)} MB at ${q}, trying smaller`);
  }
  return { q: steps.at(-1), size: fs.statSync(name).size };
}

/** Draws a scene's frames into a lossless master, and returns a function that encodes it. */
async function drawScene(workers, name) {
  const dir = path.join(RAW, name);
  const timeline = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'));
  const { W, H, video } = layoutOf(timeline);
  const { tIn, tOut, state, mark } = plan(timeline);
  for (const f of timeline.frames) f.file = `file://${path.join(dir, f.file)}`;
  // Loops: the last moments fade into the first. A scene that ends where it
  // began needs only a short one, to hide a hover or a pixel.
  const fade = { crossfade: 0.6, none: 0 }[timeline.loop] ?? 0.2;
  const length = tOut - tIn - fade;
  const count = Math.round(length * FPS);

  const html = path.join(BUILD, `${name}.html`);
  fs.writeFileSync(html, composeHtml(timeline));
  const openPage = async (browser) => {
    const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
    await page.goto(`file://${html}`);
    await page.evaluate(() => document.fonts.ready);
    return page;
  };

  const master = path.join(BUILD, `${name}.mkv`);
  // Each worker draws its share of the frames in its own browser.
  const part = (n) => path.join(BUILD, `${name}-part${n}.mkv`);
  await Promise.all(workers.map(async (browser, n) => {
    const page = await openPage(browser);
    const cdp = await page.context().newCDPSession(page);
    const enc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
      '-c:v', 'ffv1', '-pix_fmt', 'rgb24', part(n)], { stdio: ['pipe', 'inherit', 'inherit'] });
    const done = new Promise((r, j) => enc.on('close', (code) => (code === 0 ? r() : j(new Error(`ffmpeg ${code}`)))));
    const to = Math.round((count * (n + 1)) / workers.length);
    for (let i = Math.round((count * n) / workers.length); i < to; i++) {
      const t = i / FPS;
      let a = state(tIn + t);
      let b = null;
      let mix = 0;
      if (t < fade) {
        // Tail of the take under the head, fading in.
        b = a;
        a = state(tIn + length + t);
        mix = smooth(t / fade);
      }
      await page.evaluate(([a, b, mix]) => window.draw(a, b, mix), [a, b, mix]);
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
      if (!enc.stdin.write(Buffer.from(data, 'base64'))) await new Promise((r) => enc.stdin.once('drain', r));
    }
    enc.stdin.end();
    await done;
    await page.close();
  }));
  const list = path.join(BUILD, `${name}-parts.txt`);
  fs.writeFileSync(list, workers.map((_, n) => `file '${part(n)}'\n`).join(''));
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', master]);
  workers.forEach((_, n) => fs.rmSync(part(n)));
  if (video) {
    const page = await openPage(workers[0]);
    await page.evaluate((s) => window.draw({ ...s, key: null }, null, 0), state(mark('thumbnail')));
    await page.screenshot({ path: path.join(OUT, `${name}.png`) });
    await page.close();
  }

  return () => encode({ name, master, count, video });
}

async function encode({ name, master, count, video }) {
  const mp4 = path.join(OUT, `${name}.mp4`);
  if (process.env.PREVIEW) {
    // A quick look: one fast MP4, no WebM or poster.
    await ffmpeg(['-i', master, ...BT709, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-an', mp4]);
    return { name, seconds: count / FPS, mp4: { q: 'preview', size: fs.statSync(mp4).size }, webm: { q: '-', size: 0 } };
  }
  if (video) {
    await ffmpeg(['-i', master, ...BT709, '-c:v', 'libx264', '-preset', 'slow', '-crf', '14', '-profile:v', 'high', '-bf', '2', '-g', String(FPS / 2),
      '-movflags', '+faststart', '-an', mp4]);
    return { name, seconds: count / FPS, mp4: { q: 14, size: fs.statSync(mp4).size }, webm: { q: '-', size: 0 } };
  }
  const webm = path.join(OUT, `${name}.webm`);
  const mp4Done = encodeWithin(mp4, [23, 25, 27, 29], (crf) => ['-i', master, ...BT709, '-c:v', 'libx264', '-preset', 'slower', '-tune', 'animation',
    '-crf', String(crf), '-profile:v', 'high', '-movflags', '+faststart', '-an', mp4]);
  // VP9 in constrained quality: CRF, but never above a bitrate that fits the budget.
  const cap = Math.floor(((BUDGET * 0.92 * 8) / (count / FPS)) / 1000);
  const vp9 = (pass) => ['-i', master, ...BT709, '-c:v', 'libvpx-vp9', '-crf', '33', '-b:v', `${cap}k`, '-pass', String(pass), '-passlogfile', path.join(BUILD, name),
    '-deadline', 'good', '-cpu-used', pass === 1 ? '4' : '2', '-row-mt', '1', '-threads', '8', '-tile-columns', '2', '-auto-alt-ref', '1', '-lag-in-frames', '25', '-an'];
  const webmDone = ffmpeg([...vp9(1), '-f', 'null', '/dev/null']).then(() => ffmpeg([...vp9(2), webm]));
  const [m] = await Promise.all([mp4Done, webmDone]);
  const v = { q: `33, max ${cap} kb/s`, size: fs.statSync(webm).size };
  await ffmpeg(['-i', master, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', path.join(OUT, `${name}.webp`)]);
  return { name, seconds: count / FPS, mp4: m, webm: v };
}

/** Frames across the video (eight, or sixteen for the promo), with their times, in one picture. */
async function contactSheet(browser, name) {
  const mp4 = path.join(OUT, `${name}.mp4`);
  const [w, h, seconds] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height:format=duration',
    '-of', 'default=nw=1:nk=1', mp4]).toString().trim().split('\n').map(Number);
  const n = seconds > 15 ? 16 : 8;
  const cell = Math.round((720 * h) / w);
  const shots = [];
  for (let k = 0; k < n; k++) {
    const t = (seconds * k) / n;
    const file = path.join(BUILD, `${name}-sheet-${k}.png`);
    await ffmpeg(['-ss', t.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=720:-1', file]);
    shots.push({ t, file });
  }
  const rows = n / 4;
  const page = await browser.newPage({ viewport: { width: 4 * 720 + 5 * 16, height: rows * (cell + 26) + (rows + 1) * 16 }, deviceScaleFactor: 1 });
  const sheet = path.join(BUILD, `${name}-sheet.html`);
  fs.writeFileSync(sheet, `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:16px;background:#222;display:grid;grid-template-columns:repeat(4,720px);gap:16px;font:600 15px system-ui;color:#ddd">
    ${shots.map((s) => `<div><div style="height:26px">${s.t.toFixed(2)} s</div><img src="file://${s.file}" style="display:block;width:720px"></div>`).join('')}</body>`);
  await page.goto(`file://${sheet}`);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}-sheet.png`) });
  await page.close();
}

const only = process.argv.slice(2);
const names = fs.readdirSync(RAW).filter((n) => fs.existsSync(path.join(RAW, n, 'timeline.json')) && (!only.length || only.includes(n)));
/** How many browsers draw frames side by side. */
const JOBS = Number(process.env.JOBS ?? 4);
const workers = await Promise.all(Array.from({ length: JOBS }, () =>
  chromium.launch({ executablePath: chromePath(), args: ['--allow-file-access-from-files', '--hide-scrollbars'] })));
// One scene's encodes run while the next one is drawn.
const encodes = [];
for (const name of names) {
  const finish = await drawScene(workers, name);
  encodes.push(finish().then(async (r) => {
    await contactSheet(workers[0], name);
    console.log(`${name}: ${r.seconds.toFixed(2)} s, mp4 ${(r.mp4.size / 1e6).toFixed(2)} MB (crf ${r.mp4.q}), webm ${(r.webm.size / 1e6).toFixed(2)} MB (crf ${r.webm.q})`);
  }));
}
await Promise.all(encodes);
await Promise.all(workers.map((b) => b.close()));
