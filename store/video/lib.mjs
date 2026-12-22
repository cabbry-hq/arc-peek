// Shared by record.mjs and ../capture.mjs: the demo site over https, a
// Chromium session with the built extension, and a recorder that captures the
// screen with CDP's screencast while it drives real pointer and keyboard input, logging each
// pointer position, press and key with the time it happened.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../dev/e2e/node_modules/playwright/index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const EXT = path.resolve(process.env.EXT_DIR ?? path.join(here, '../../.output/chrome-mv3'));
const DEMO = path.resolve(here, '../demo');

/** The CSS viewport of the clips; frames come at twice this. */
export const VIEW = { width: 1152, height: 720 };
/** The promo's: wide enough for a narrow tile to sit beside the article, not on it. */
export const PROMO_VIEW = { width: 1360, height: 724 };
/**
 * The demo pages answer at these names (all on one local server), so a peek's
 * address shows a site, not 127.0.0.1 and a port. `.example` never resolves
 * for real.
 */
export const HOSTS = { margin: 'margin.example', guide: 'fieldguide.example', sky: 'nightsky.example' };

export const BASE_SETTINGS = { width: 76, height: 88, backdrop: 'blur', animation: 'slideIn', holdStyle: 'ring', holdDuration: 500 };

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Serves store/demo over https with a throwaway certificate, whatever the host. */
export async function startServer() {
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-peek-video-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=demo',
    '-keyout', path.join(certDir, 'key.pem'), '-out', path.join(certDir, 'cert.pem')], { stdio: 'ignore' });
  const tls = { key: fs.readFileSync(path.join(certDir, 'key.pem')), cert: fs.readFileSync(path.join(certDir, 'cert.pem')) };
  const TYPES = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2' };
  const server = https.createServer(tls, (req, res) => {
    const file = path.join(DEMO, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (!file.startsWith(DEMO) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    // Cached, as a real site's files are: once peeked (see warm), a page paints
    // as soon as the sheet lands instead of leaving it blank for half a second.
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'max-age=3600' });
    // The article's references live on another site, the field guide, so
    // peeking them crosses sites as it would on the web.
    if (req.headers.host === HOSTS.margin && file.endsWith('.html')) {
      res.end(fs.readFileSync(file, 'utf8').replace(/href="(?!article)(\w+)\.html"/g, `href="https://${HOSTS.guide}/$1.html"`));
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  return {
    port,
    url: (site, file) => `https://${HOSTS[site]}/${file}`,
    close() {
      server.close();
      fs.rmSync(certDir, { recursive: true, force: true });
    },
  };
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  if (fs.existsSync(chromium.executablePath())) return chromium.executablePath();
  const cache = path.join(os.homedir(), '.cache/ms-playwright');
  const build = fs.readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1);
  return path.join(cache, build, 'chrome-linux64/chrome');
}

/**
 * Software rendering paints the peek's blurred backdrop at 2x too slowly for
 * 60 fps, so use the GPU. VIDEO_GPU=off renders in software (about 35 fps);
 * any other value replaces these flags.
 */
const GPU = process.env.VIDEO_GPU === 'off' ? [] : (process.env.VIDEO_GPU?.split(' ') ?? ['--enable-gpu', '--use-angle=gl-egl']);

/** A new install opens the tour in a tab in front: close it. A build without one waits for nothing. */
async function closeTour(ctx) {
  if (!fs.existsSync(path.join(EXT, 'tour.html'))) return;
  const isTour = (page) => page.url().endsWith('/tour.html');
  const tour = ctx.pages().find(isTour) ?? (await ctx.waitForEvent('page', {
    predicate: (page) => page.waitForURL(/\/tour\.html$/, { timeout: 3000 }).then(() => true, () => false),
    timeout: 5000,
  }).catch(() => null));
  await tour?.close();
}

/** A fresh profile with the extension and `settings`; `run(page, { extId, sw })`. */
export async function session({ server, colorScheme = 'light', settings = BASE_SETTINGS, view = VIEW }, run) {
  const rules = Object.values(HOSTS).map((h) => `MAP ${h}:443 127.0.0.1:${server.port}`).join(', ');
  const ctx = await chromium.launchPersistentContext('', {
    headless: false,
    executablePath: chromePath(),
    viewport: view,
    deviceScaleFactor: 2,
    colorScheme,
    ignoreHTTPSErrors: true,
    args: ['--headless=new', '--hide-scrollbars', '--ignore-certificate-errors', `--host-resolver-rules=${rules}`, ...GPU,
      // A real 2x screen, not only the emulated one: Chromium misses the emulated 2x
      // in another site's process, and lays a cross-site peek out at half its width.
      '--force-device-scale-factor=2', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  const sw = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent('serviceworker'));
  const extId = new URL(sw.url()).host;
  await sw.evaluate((s) => chrome.storage.sync.set({ settings: s }), settings);
  await closeTour(ctx);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.bringToFront();
  try {
    return await run(page, { extId, sw, ctx });
  } finally {
    await ctx.close();
  }
}

/**
 * The session each page is being recorded through. Everything else asked of
 * the page goes through it too: a second session puts the slowed animations
 * back at full speed, when it detaches or when a peek adds its frame.
 */
const recording = new WeakMap();

// Curves for the pointer: it starts and lands softly, like a hand.
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Records one scene. Frames land in `dir/frames` as JPEGs (2x density), and
 * `dir/timeline.json` holds each frame's time and the log of what the scene
 * did: pointer positions, presses, keys, camera targets and marks, all on the
 * screencast's clock (seconds).
 *
 * With `slow` above 1 the scene is recorded in slow motion and the timeline
 * brought back to real speed, so a machine that captures 25 frames a second
 * still gives 60: the pointer, the waits, and the extension's animations and
 * timers all run that many times slower. Times given to the methods are the
 * finished video's.
 */
export class Recorder {
  constructor(page, dir, { view = VIEW, slow = 1 } = {}) {
    this.page = page;
    this.view = view;
    this.slow = slow;
    this.dir = dir;
    this.frames = [];
    this.events = [];
    this.pos = { x: view.width / 2, y: view.height / 2 };
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'frames'), { recursive: true });
  }

  now() {
    return Date.now() / 1000;
  }

  log(type, data = {}) {
    this.events.push({ t: this.now(), type, ...data });
  }

  /** Puts the pointer somewhere without logging a move (before recording). */
  async place(x, y) {
    this.pos = { x, y };
    await this.page.mouse.move(x, y);
  }

  /**
   * Slows the extension down in the page: its animations and transitions (the
   * document's timeline, closed shadow roots included) and its content
   * script's timers (the hold, the backdrop's blur), all by the same factor.
   */
  async slowDown() {
    const worlds = [];
    this.cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.push(context));
    await this.cdp.send('Runtime.enable');
    const { frameTree } = await this.cdp.send('Page.getFrameTree');
    const world = worlds.find((w) => w.origin.startsWith('chrome-extension://') && w.auxData.frameId === frameTree.frame.id);
    if (!world) throw new Error('no content script to slow down');
    await this.cdp.send('Runtime.evaluate', {
      contextId: world.id,
      expression: `{ const real = setTimeout; window.setTimeout = (run, ms = 0, ...args) => real(run, ms * ${this.slow}, ...args); }`,
    });
    await this.cdp.send('Animation.enable');
    await this.cdp.send('Animation.setPlaybackRate', { playbackRate: 1 / this.slow });
  }

  async start() {
    this.cdp = await this.page.context().newCDPSession(this.page);
    recording.set(this.page, this.cdp);
    if (this.slow !== 1) await this.slowDown();
    let n = 0;
    this.writes = [];
    this.cdp.on('Page.screencastFrame', (e) => {
      this.cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {});
      const file = `frames/${String(n++).padStart(5, '0')}.jpg`;
      this.frames.push({ t: e.metadata.timestamp, file });
      this.writes.push(fs.promises.writeFile(path.join(this.dir, file), Buffer.from(e.data, 'base64')));
    });
    await this.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 94, maxWidth: this.view.width * 2, maxHeight: this.view.height * 2, everyNthFrame: 1 });
    this.log('pointer', this.pos);
    // The screencast sends a frame only when the page itself paints, so an
    // animation the compositor runs alone (the peek closing) would be lost.
    // A 1px ticker in the bottom-right corner, under the rounded corner the
    // renderer draws, repaints every display frame.
    await this.page.evaluate(() => {
      const tick = document.createElement('div');
      tick.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;z-index:2147483647;pointer-events:none;background:#000';
      document.documentElement.append(tick);
      let on = false;
      (function frame() {
        on = !on;
        tick.style.opacity = on ? '0.02' : '0.03';
        requestAnimationFrame(frame);
      })();
    });
    // A first frame even if nothing moves: nudge a repaint.
    await this.page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await sleep(300);
    this.mark('in');
  }

  async stop(meta = {}) {
    this.mark('out');
    await sleep(200);
    await this.cdp.send('Page.stopScreencast');
    if (this.slow !== 1) {
      const { playbackRate } = await this.cdp.send('Animation.getPlaybackRate');
      if (Math.abs(playbackRate - 1 / this.slow) > 0.01) throw new Error('the animations went back to full speed while recording');
    }
    await Promise.all(this.writes);
    // Back to real speed.
    const t0 = this.frames[0].t;
    for (const e of [...this.frames, ...this.events]) e.t = t0 + (e.t - t0) / this.slow;
    const timeline = { view: this.view, scale: 2, frames: this.frames, events: this.events, ...meta };
    fs.writeFileSync(path.join(this.dir, 'timeline.json'), JSON.stringify(timeline, null, 1));
    const ts = this.frames.map((f) => f.t);
    const gaps = ts.slice(1).map((t, i) => t - ts[i]);
    return { frames: ts.length, seconds: ts.at(-1) - ts[0], maxGap: Math.max(...gaps) };
  }

  mark(name) {
    this.log('mark', { name });
  }

  /**
   * Where the camera should look from now on: `zoom` (1 = the whole window)
   * around `x, y` in page CSS pixels. The renderer eases into it, over about
   * 0.8 s. Be back at 1 by the time a peek opens: the sheet is empty until its
   * page paints, and close up that empty sheet fills the whole picture.
   */
  camera(zoom, x, y) {
    this.log('camera', { zoom, x: x ?? this.view.width / 2, y: y ?? this.view.height / 2 });
  }

  /**
   * Moves the real pointer to (x, y) over `ms` on a slightly curved, eased
   * path, one input event per display frame, logging each position.
   */
  async move(x, y, ms = 700, { arc = 0.08, buttons = false } = {}) {
    const from = { ...this.pos };
    const dx = x - from.x;
    const dy = y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5) return;
    // Control point off to one side of the straight line, for a gentle arc.
    ms *= this.slow;
    const c = { x: from.x + dx / 2 - dy * arc, y: from.y + dy / 2 + dx * arc };
    const start = performance.now();
    for (;;) {
      const k = Math.min(1, (performance.now() - start) / ms);
      const e = easeInOut(k);
      const px = (1 - e) ** 2 * from.x + 2 * (1 - e) * e * c.x + e ** 2 * x;
      const py = (1 - e) ** 2 * from.y + 2 * (1 - e) * e * c.y + e ** 2 * y;
      await this.page.mouse.move(px, py);
      this.pos = { x: px, y: py };
      this.log('pointer', { x: px, y: py, ...(buttons ? { drag: true } : {}) });
      if (k >= 1) break;
      const next = start + Math.ceil(((performance.now() - start) + 1) / 16.67) * 16.67;
      await sleep(Math.max(0, next - performance.now()));
    }
  }

  async down() {
    this.log('down', this.pos);
    await this.page.mouse.down();
  }

  async up() {
    this.log('up', this.pos);
    await this.page.mouse.up();
  }

  async click() {
    await this.down();
    await this.wait(90);
    await this.up();
  }

  async doubleClick() {
    for (const clickCount of [1, 2]) {
      this.log('down', this.pos);
      await this.page.mouse.down({ clickCount });
      await this.wait(70);
      this.log('up', this.pos);
      await this.page.mouse.up({ clickCount });
      if (clickCount === 1) await this.wait(90);
    }
  }

  /** A few plain words under the window, from now for `ms`: what the person is doing. */
  caption(text, ms = 1800) {
    this.log('caption', { text, ms });
  }

  /** Holds a key down (shown on screen as a key cap) while `run` runs. */
  async holding(key, label, run) {
    this.log('keydown', { key, label });
    await this.page.keyboard.down(key);
    try {
      await run();
    } finally {
      await this.page.keyboard.up(key);
      this.log('keyup', { key, label });
    }
  }

  async press(key, label) {
    this.log('keydown', { key, label });
    await this.page.keyboard.down(key);
    await this.wait(110);
    await this.page.keyboard.up(key);
    this.log('keyup', { key, label });
  }

  /** Scrolls the page under the pointer by `dy` over `ms`, eased, like a trackpad. */
  async scroll(dy, ms = 900) {
    ms *= this.slow;
    const start = performance.now();
    let done = 0;
    for (;;) {
      const k = Math.min(1, (performance.now() - start) / ms);
      const want = dy * easeInOut(k);
      const step = want - done;
      if (Math.abs(step) >= 1 || k >= 1) {
        await this.page.mouse.wheel(0, step);
        done += step;
      }
      this.log('pointer', this.pos);
      if (k >= 1) break;
      await sleep(16);
    }
  }

  wait(ms) {
    return sleep(ms * this.slow);
  }
}


/**
 * Boxes of elements inside the extension's closed shadow roots, through CDP
 * (which sees closed roots). `match(node)` gets { nodeName, attrs }.
 */
export async function shadowBoxes(page, match) {
  const cdp = recording.get(page) ?? await page.context().newCDPSession(page);
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const found = [];
  const walk = (node) => {
    const attrs = {};
    for (let i = 0; i < (node.attributes?.length ?? 0); i += 2) attrs[node.attributes[i]] = node.attributes[i + 1];
    if (node.nodeType === 1 && match({ nodeName: node.nodeName.toLowerCase(), attrs })) found.push(node);
    for (const c of node.children ?? []) walk(c);
    for (const s of node.shadowRoots ?? []) walk(s);
    if (node.contentDocument) walk(node.contentDocument);
  };
  walk(root);
  const boxes = [];
  for (const node of found) {
    try {
      const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId });
      const q = model.border;
      const xs = [q[0], q[2], q[4], q[6]];
      const ys = [q[1], q[3], q[5], q[7]];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      boxes.push({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
    } catch {
      // not rendered
    }
  }
  if (cdp !== recording.get(page)) await cdp.detach();
  return boxes;
}

/**
 * A point on a link's first line, near its start (a wrapped link's box has a
 * gap), in the main page's coordinates even when the link is in a frame.
 */
export async function linkPoint(frameOrPage, sel, into = 0.4) {
  const link = frameOrPage.locator(sel).first();
  const box = await link.boundingBox();
  const local = await link.evaluate((a, into) => {
    const all = a.getBoundingClientRect();
    const r = a.getClientRects()[0];
    return { dx: r.left - all.left + Math.min(r.width * into, 50), dy: r.top - all.top + r.height / 2 };
  }, into);
  return { x: box.x + local.dx, y: box.y + local.dy };
}
