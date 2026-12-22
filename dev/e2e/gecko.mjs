// A tiny WebDriver BiDi client for Firefox, through geckodriver: enough to load
// the add-on, open pages, click and read the frame tree. Playwright's Firefox
// can't load add-ons, so the Firefox checks drive the browser this way.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const EXT_UUID = 'c0ffee00-a2c0-4e2b-9f5e-000000000001';
export const EXT_ORIGIN = `moz-extension://${EXT_UUID}`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Two ports nothing listens on: random ones collided when several scripts ran at once. */
async function freePorts() {
  const servers = [createServer(), createServer()];
  await Promise.all(servers.map((s) => new Promise((ok) => s.listen(0, '127.0.0.1', ok))));
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((ok) => s.close(ok))));
  return ports;
}

/** Starts geckodriver and a headless Firefox with the add-on from `extDir` installed. */
/** `insecureCerts`: accept self-signed certificates (a local https server). */
export async function launchFirefox(extDir, { headless = true, prefs = {}, insecureCerts = false } = {}) {
  const [port, bidiPort] = await freePorts();
  // Its own BiDi port: geckodriver's default, 9222, is usually Chrome's debugging port.
  const driver = spawn('geckodriver', ['--port', String(port), '--websocket-port', String(bidiPort), '--allow-system-access'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  driver.stdout.on('data', (d) => (log += d));
  driver.stderr.on('data', (d) => (log += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`${base}/status`);
      break;
    } catch {
      await sleep(100);
    }
  }
  const http = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json();
    if (json.value?.error) throw new Error(`${path}: ${json.value.error}: ${json.value.message}`);
    return json.value;
  };
  const session = await http('POST', '/session', {
    capabilities: {
      alwaysMatch: {
        browserName: 'firefox',
        webSocketUrl: true,
        acceptInsecureCerts: insecureCerts,
        'moz:firefoxOptions': {
          args: headless ? ['-headless'] : [],
          prefs: {
            // A fixed moz-extension:// origin, so tests can open the add-on's pages.
            'extensions.webextensions.uuids': JSON.stringify({ 'arc-peek@cabbry.com': EXT_UUID }),
            'ui.prefersReducedMotion': 0,
            // Console messages (content scripts and the background too) go to
            // stdout, which ends up in log().
            'devtools.console.stdout.content': true,
            'devtools.console.stdout.chrome': true,
            ...prefs,
          },
        },
      },
    },
  });
  const sid = session.sessionId;

  // The add-on goes in as base64, so the confined (snap) driver needn't read our folders.
  const zipDir = mkdtempSync(join(tmpdir(), 'arc-peek-ff-'));
  const zip = join(zipDir, 'ext.zip');
  execFileSync('zip', ['-qr', zip, '.'], { cwd: resolve(extDir) });
  await http('POST', `/session/${sid}/moz/addon/install`, {
    addon: readFileSync(zip).toString('base64'),
    temporary: true,
  });
  rmSync(zipDir, { recursive: true, force: true });

  const ws = new WebSocket(session.capabilities.webSocketUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = () => fail(new Error(`BiDi connection failed: ${session.capabilities.webSocketUrl}`));
  });
  let nextId = 1;
  const pending = new Map();
  const listeners = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { ok, fail } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.type === 'error') fail(new Error(`${msg.error}: ${msg.message}`));
      else ok(msg.result);
    } else if (msg.type === 'event') {
      for (const fn of listeners) fn(msg);
    }
  };
  const bidi = (method, params = {}) =>
    new Promise((ok, fail) => {
      const id = nextId++;
      pending.set(id, { ok, fail });
      ws.send(JSON.stringify({ id, method, params }));
    });

  /** Runs `fn` (a function's source) in a browsing context and returns its JSON value. */
  const evaluate = async (context, fn, ...args) => {
    const result = await bidi('script.callFunction', {
      functionDeclaration: `async (...a) => JSON.stringify(await (${fn})(...a.map((x) => JSON.parse(x))))`,
      arguments: args.map((value) => ({ type: 'string', value: JSON.stringify(value) })),
      target: { context },
      awaitPromise: true,
    });
    if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
    const text = result.result.value;
    return text === undefined ? undefined : JSON.parse(text);
  };

  return {
    bidi,
    /** Classic WebDriver, for what BiDi won't do (it can't open moz-extension:// pages). */
    classic: (method, path, body) => http(method, `/session/${sid}${path}`, body),
    /** Opens one of the add-on's pages in a new tab (WebDriver itself refuses moz-extension:// URLs). */
    async openExtensionPage(path) {
      await http('POST', `/session/${sid}/moz/context`, { context: 'chrome' });
      await http('POST', `/session/${sid}/execute/sync`, {
        script: `const w = Services.wm.getMostRecentWindow('navigator:browser');
          w.gBrowser.selectedTab = w.gBrowser.addTab(arguments[0], { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`,
        args: [EXT_ORIGIN + path],
      });
      await http('POST', `/session/${sid}/moz/context`, { context: 'content' });
      await sleep(800);
      const handles = await http('GET', `/session/${sid}/window/handles`);
      await http('POST', `/session/${sid}/window`, { handle: handles.at(-1) });
    },
    /** Runs `fn` in the current classic-WebDriver page (e.g. an add-on page) and returns its value. */
    run: async (fn, ...args) =>
      JSON.parse(
        await http('POST', `/session/${sid}/execute/async`, {
          script: `const done = arguments[arguments.length - 1]; (${fn})(...arguments).then((v) => done(JSON.stringify(v)), (e) => done(JSON.stringify({ error: String(e) })));`,
          args,
        }),
      ),
    evaluate,
    onEvent: (fn) => listeners.push(fn),
    log: () => log,
    async newTab(url) {
      const { context } = await bidi('browsingContext.create', { type: 'tab' });
      if (url) await bidi('browsingContext.navigate', { context, url, wait: 'complete' });
      return context;
    },
    navigate: (context, url) => bidi('browsingContext.navigate', { context, url, wait: 'complete' }),
    tree: async (context) => (await bidi('browsingContext.getTree', context ? { root: context } : {})).contexts,
    screenshot: async (context, path) => {
      const { data } = await bidi('browsingContext.captureScreenshot', { context });
      const { writeFileSync } = await import('node:fs');
      writeFileSync(path, Buffer.from(data, 'base64'));
    },
    /** A left click at viewport (x, y), with Shift held if asked. */
    /** `during` runs while the button is held (for holds). */
    async click(context, x, y, { shift = false, holdMs = 0, during } = {}) {
      if (during) {
        // One action sequence for the whole hold (a sequence split over calls
        // left the button down in Firefox), with `during` run alongside it.
        const held = bidi('input.performActions', {
          context,
          actions: [{
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', x: Math.round(x), y: Math.round(y) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: holdMs },
              { type: 'pointerUp', button: 0 },
            ],
          }],
        });
        await sleep(holdMs * 0.7);
        await during();
        await held;
        await bidi('input.releaseActions', { context });
        return;
      }
      const keys = shift ? [{ type: 'keyDown', value: '' }] : [];
      const keysUp = shift ? [{ type: 'keyUp', value: '' }] : [];
      await bidi('input.performActions', {
        context,
        actions: [
          // Ticks line up across the two sources: Shift goes down with the move
          // and comes up one tick after the button, so the click still has it.
          {
            type: 'key',
            id: 'kb',
            actions: [...(shift ? keys : [{ type: 'pause', duration: 0 }]), { type: 'pause', duration: 0 }, { type: 'pause', duration: holdMs }, { type: 'pause', duration: 0 }, ...keysUp],
          },
          {
            type: 'pointer',
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            actions: [
              { type: 'pointerMove', x: Math.round(x), y: Math.round(y) },
              { type: 'pointerDown', button: 0 },
              { type: 'pause', duration: holdMs },
              { type: 'pointerUp', button: 0 },
            ],
          },
        ],
      });
      await bidi('input.releaseActions', { context });
    },
    async key(context, value) {
      await bidi('input.performActions', {
        context,
        actions: [{ type: 'key', id: 'kb2', actions: [{ type: 'keyDown', value }, { type: 'keyUp', value }] }],
      });
    },
    async close() {
      try {
        await http('DELETE', `/session/${sid}`);
      } catch {}
      ws.close();
      driver.kill();
    },
  };
}
