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
// for checking).
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../dev/e2e/node_modules/playwright/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.join(here, 'raw');
const OUT = path.join(here, 'out');
const BUILD = path.join(here, '.build');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(BUILD, { recursive: true });
const GEIST = path.resolve(here, '../demo/fonts/geist.woff2');

const FPS = Number(process.env.FPS ?? 60);
/** The canvas, and the window on it at rest (the capture at one CSS px per px). */
const W = 1440;
const H = 900;
const BAR = 36;
const WIN = { left: 144, top: 72, width: 1152, height: 720 + BAR };
/** Biggest file we want for each format, in bytes. */
const BUDGET = 2_000_000;

// ---------------------------------------------------------------------------
// The timeline: what the camera, cursor and key caps do at each moment.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (t) => t * t * (3 - 2 * t);
const easeOut = (t) => 1 - (1 - t) ** 3;
/** Page CSS px to canvas px. */
const toCanvas = (x, y) => ({ x: WIN.left + x, y: WIN.top + BAR + y });

function plan(timeline) {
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
    return { t: e.t, s: Math.log(zoom), x: clamp(c.x, hw, W - hw), y: clamp(c.y, hh, H - hh) };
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
    return { frame: frameAt(t), cam: camAt(t), cursor: { ...c, ...pressAt(t) }, key: keyAt(t) };
  };
  return { tIn, tOut, state };
}

// ---------------------------------------------------------------------------
// The canvas: drawn in Chromium, one screenshot per output frame.

function composeHtml({ theme, address }) {
  const dark = theme === 'dark';
  const backdrop = dark
    ? `radial-gradient(900px 600px at 18% 0%, #2b2552 0%, transparent 65%),
       radial-gradient(900px 700px at 100% 100%, #241c4f 0%, transparent 60%),
       linear-gradient(160deg, #19162b, #110f1d)`
    : `radial-gradient(1000px 650px at 12% -5%, #f7f5ff 0%, transparent 62%),
       radial-gradient(1000px 760px at 104% 108%, #d6cdfb 0%, transparent 62%),
       linear-gradient(160deg, #eeeafd, #e3ddfb)`;
  const bar = dark
    ? { bg: '#24232b', dot: '#45444f', pill: '#18171d', text: '#a7a5b3', line: 'rgb(255 255 255 / .06)' }
    : { bg: '#f1eff4', dot: '#d3d0da', pill: '#ffffff', text: '#6c6875', line: 'rgb(0 0 0 / .06)' };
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
.win { position: absolute; left: ${WIN.left}px; top: ${WIN.top}px; width: ${WIN.width}px; height: ${WIN.height}px;
  border-radius: 12px; overflow: hidden; background: ${bar.bg}; box-shadow: ${shadow}; }
.bar { height: ${BAR}px; display: flex; align-items: center; gap: 7px; padding: 0 14px; background: ${bar.bg}; border-bottom: 1px solid ${bar.line}; }
.bar i { width: 11px; height: 11px; border-radius: 50%; background: ${bar.dot}; }
.bar b { position: absolute; left: 50%; top: 7px; transform: translateX(-50%); width: 400px; height: 22px; border-radius: 11px;
  background: ${bar.pill}; color: ${bar.text}; font: 500 12px/22px 'Geist', sans-serif; text-align: center; letter-spacing: 0.005em;
  box-shadow: 0 0 0 1px ${bar.line}; }
.shot { position: absolute; left: 0; top: ${BAR}px; width: ${WIN.width}px; height: ${WIN.height - BAR}px; display: block; }
.cursor { position: absolute; left: 0; top: 0; width: 30px; height: 30px; transform-origin: 0 0; }
.cursor svg { position: absolute; left: -5px; top: -3px; width: 30px; height: 36px; overflow: visible;
  filter: drop-shadow(0 2px 3px rgb(20 10 60 / .35)); transform-origin: 5px 3px; }
.ripple { position: absolute; border-radius: 50%; border: 2px solid rgb(75 46 255 / .55); background: rgb(75 46 255 / .10); }
.key { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); padding: 0 16px; height: 40px; border-radius: 12px;
  display: flex; align-items: center; gap: 8px; font: 560 17px/1 'Geist', sans-serif; letter-spacing: 0.01em;
  color: #fff; background: rgb(24 20 40 / .78); box-shadow: 0 10px 30px -8px rgb(20 10 60 / .45), inset 0 0 0 1px rgb(255 255 255 / .12);
  backdrop-filter: blur(8px); }
${dark ? `.key { color: #16151a; background: rgb(240 238 250 / .92); box-shadow: 0 10px 30px -8px rgb(0 0 0 / .6), inset 0 0 0 1px rgb(255 255 255 / .5); }` : ''}
</style>
<div id="a" class="layer"></div><div id="b" class="layer"></div>
<script>
const W = ${W}, H = ${H};
function build(layer) {
  layer.innerHTML = \`<div class="cam"><div class="bg"><i></i></div>
    <div class="win"><div class="bar"><i></i><i></i><i></i><b>${address}</b></div><img class="shot"></div>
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
  if (L.shot.src !== img.src) L.shot.src = img.src;
  const { z, x, y } = s.cam;
  L.cam.style.transform = \`translate(\${W / 2}px, \${H / 2}px) scale(\${z}) translate(\${-x}px, \${-y}px)\`;
  const c = s.cursor;
  L.cursor.style.transform = \`translate(\${c.x}px, \${c.y}px)\`;
  // The cursor grows less than the page when the camera zooms in, so it doesn't hide what it points at.
  L.svg.style.transform = \`scale(\${(1 - 0.16 * c.amount) / Math.sqrt(z)})\`;
  const r = c.since < 0.45 ? (7 + 22 * (1 - (1 - c.since / 0.45) ** 3)) / Math.sqrt(z) : 0;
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

const ffmpeg = (args) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });

/** Encodes `src` with the quality setting stepped up until the file fits the budget. */
function encodeWithin(name, steps, args) {
  for (const q of steps) {
    ffmpeg(args(q));
    const size = fs.statSync(name).size;
    if (size <= BUDGET) return { q, size };
    console.log(`  ${path.basename(name)} ${(size / 1e6).toFixed(2)} MB at ${q}, trying smaller`);
  }
  return { q: steps.at(-1), size: fs.statSync(name).size };
}

async function renderScene(browser, name) {
  const dir = path.join(RAW, name);
  const timeline = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json'), 'utf8'));
  const { tIn, tOut, state } = plan(timeline);
  for (const f of timeline.frames) f.file = `file://${path.join(dir, f.file)}`;
  // Loops: the last moments fade into the first. A scene that ends where it
  // began needs only a short one, to hide a hover or a pixel.
  const fade = timeline.loop === 'crossfade' ? 0.6 : 0.2;
  const length = tOut - tIn - fade;
  const count = Math.round(length * FPS);

  const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const html = path.join(BUILD, `${name}.html`);
  fs.writeFileSync(html, composeHtml(timeline));
  await page.goto(`file://${html}`);
  await page.evaluate(() => document.fonts.ready);
  const cdp = await page.context().newCDPSession(page);

  const master = path.join(BUILD, `${name}.mkv`);
  const enc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'png', '-i', '-',
    '-c:v', 'ffv1', '-pix_fmt', 'rgb24', master], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((r, j) => enc.on('close', (code) => (code === 0 ? r() : j(new Error(`ffmpeg ${code}`)))));
  for (let i = 0; i < count; i++) {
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
    if (i % 120 === 0) process.stdout.write(`  ${name} ${i}/${count}\r`);
  }
  enc.stdin.end();
  await done;
  await page.close();

  const mp4 = path.join(OUT, `${name}.mp4`);
  if (process.env.PREVIEW) {
    // A quick look: one fast MP4, no WebM or poster.
    ffmpeg(['-i', master, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-an', mp4]);
    return { name, seconds: count / FPS, mp4: { q: 'preview', size: fs.statSync(mp4).size }, webm: { q: '-', size: 0 } };
  }
  const webm = path.join(OUT, `${name}.webm`);
  const m = encodeWithin(mp4, [23, 25, 27, 29], (crf) => ['-i', master, '-c:v', 'libx264', '-preset', 'slower', '-tune', 'animation',
    '-crf', String(crf), '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', '-an', mp4]);
  // VP9 in constrained quality: CRF, but never above a bitrate that fits the budget.
  const cap = Math.floor(((BUDGET * 0.92 * 8) / (count / FPS)) / 1000);
  const vp9 = (pass) => ['-i', master, '-c:v', 'libvpx-vp9', '-crf', '33', '-b:v', `${cap}k`, '-pass', String(pass), '-passlogfile', path.join(BUILD, name),
    '-deadline', 'good', '-cpu-used', pass === 1 ? '4' : '2', '-row-mt', '1', '-tile-columns', '2', '-auto-alt-ref', '1', '-lag-in-frames', '25',
    '-pix_fmt', 'yuv420p', '-an'];
  ffmpeg([...vp9(1), '-f', 'null', '/dev/null']);
  ffmpeg([...vp9(2), webm]);
  const v = { q: `33, max ${cap} kb/s`, size: fs.statSync(webm).size };
  ffmpeg(['-i', master, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '86', path.join(OUT, `${name}.webp`)]);
  return { name, seconds: count / FPS, mp4: m, webm: v };
}

/** Eight frames across the video, with their times, in one picture. */
async function contactSheet(browser, name) {
  const mp4 = path.join(OUT, `${name}.mp4`);
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', mp4]).toString());
  const shots = [];
  for (let k = 0; k < 8; k++) {
    const t = (seconds * k) / 8;
    const file = path.join(BUILD, `${name}-sheet-${k}.png`);
    ffmpeg(['-ss', t.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=720:-1', file]);
    shots.push({ t, file });
  }
  const page = await browser.newPage({ viewport: { width: 4 * 720 + 5 * 16, height: 2 * (450 + 34) + 3 * 16 }, deviceScaleFactor: 1 });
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
const browser = await chromium.launch({ executablePath: chromePath(), args: ['--allow-file-access-from-files', '--hide-scrollbars'] });
for (const name of names) {
  const r = await renderScene(browser, name);
  await contactSheet(browser, name);
  console.log(`${name}: ${r.seconds.toFixed(2)} s, mp4 ${(r.mp4.size / 1e6).toFixed(2)} MB (crf ${r.mp4.q}), webm ${(r.webm.size / 1e6).toFixed(2)} MB (crf ${r.webm.q})`);
}
await browser.close();
