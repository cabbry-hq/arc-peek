// Runs the peek checks in the user's own Chrome (real profile, real logins, no
// bot walls) through the `cdp` daemon, which holds the single DevTools
// connection: never open a second WebSocket to Chrome from here.
//
// usage: node real-chrome.mjs [targets|hosts|all] [filter]
//   Loads ../../.output/chrome-mv3 as an unpacked extension (Chrome must allow
//   remote debugging), works in one background window, then closes it.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_EXT_DIR, SHOTS_DIR } from './launch.mjs';
import { HOST_PAGES, TARGETS } from './sites.mjs';

const [suite = 'all', filter] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cdp(args, timeout = 30000) {
  return new Promise((resolve, reject) => {
    execFile('cdp', args, { timeout }, (error, stdout, stderr) => {
      if (error) reject(new Error(`cdp ${args[0]}: ${(stderr || stdout || error.message).trim()}`));
      else resolve(stdout.trim());
    });
  });
}
const send = async (method, params = {}, target) =>
  JSON.parse((await cdp(['send', method, JSON.stringify(params), ...(target ? ['--target', target] : [])])) || '{}');
/** Evaluate an expression in the page and get its value back through JSON. */
const evaluate = async (target, expr) =>
  JSON.parse(await cdp(['eval', target, `(async () => JSON.stringify(await (${expr})))()`]));

const mouse = (target, type, x, y, modifiers = 0) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, modifiers }, target);
async function click(target, x, y, modifiers = 0) {
  await mouse(target, 'mouseMoved', x, y, modifiers);
  await mouse(target, 'mousePressed', x, y, modifiers);
  await mouse(target, 'mouseReleased', x, y, modifiers);
}
const SHIFT = 8;
const pressEscape = async (target) => {
  for (const type of ['rawKeyDown', 'keyUp']) {
    await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }, target);
  }
};

const openPeeks = (target) =>
  evaluate(target, `document.querySelectorAll('arc-peek-view').length`);

async function waitFor(fn, limit, step = 100) {
  const start = Date.now();
  while (Date.now() - start < limit) {
    if (await fn().catch(() => false)) return Date.now() - start;
    await sleep(step);
  }
  return null;
}

async function navigate(target, url) {
  // Mark the old document, so "complete" can't be read from the page being left.
  await evaluate(target, `(window.__arcOld = true)`).catch(() => {});
  await send('Page.navigate', { url }, target);
  await waitFor(() => evaluate(target, `!window.__arcOld && document.readyState === 'complete'`), 15000, 250);
  await sleep(1500);
}

/**
 * The page shown inside the topmost peek. The peek page is an extension frame,
 * so it and the page inside it are out-of-process iframe targets of their own,
 * linked through parentFrameId (frame id == target id for these).
 */
async function peekedFrame(tab, extId) {
  const { targetInfos } = await send('Target.getTargets');
  const iframes = targetInfos.filter((t) => t.type === 'iframe');
  const peek = iframes.filter((t) => t.parentFrameId === tab && t.url.startsWith(`chrome-extension://${extId}/peek.html`)).at(-1);
  const inner = peek && iframes.find((t) => t.parentFrameId === peek.targetId);
  return inner ? { id: inner.targetId, url: inner.url } : null;
}

const frameText = (frame) =>
  evaluate(frame.id, `(document.body?.innerText ?? '').trim().length`).catch(() => null);

/** A bot check (DataDome, hCaptcha, Turnstile...) framed inside the peeked page. */
async function hasCaptcha(frame) {
  const { targetInfos } = await send('Target.getTargets');
  return targetInfos.some(
    (t) => t.type === 'iframe' && t.parentFrameId === frame.id && /captcha|challenge/i.test(t.url),
  );
}

/**
 * Fallback windows opened from the test's own tab: the extension records each
 * one in session storage with the tab it came from. Only these are ever
 * closed, never a window of the user's (their own peeks included).
 */
const peekWindowIds = async () =>
  new Set(
    await evaluate(
      store,
      `chrome.storage.session.get(null).then((all) => Object.entries(all).filter(([k, opener]) => k.startsWith('peek-window:') && opener === ${tabId}).map(([k]) => Number(k.split(':')[1])))`,
    ),
  );
const closeWindow = (id) => evaluate(store, `chrome.windows.remove(${id}).then(() => true, () => false)`);

// ---------------------------------------------------------------------------

const extDir = path.resolve(DEFAULT_EXT_DIR);
const { id: extId } = await send('Extensions.loadUnpacked', { path: extDir });
console.log('extension', extId, 'from', extDir);

// Two background windows: `store` stays on an extension page, where
// chrome.storage and chrome.windows work; `tab` goes to the sites.
const { targetId: store } = await send('Target.createTarget', {
  url: `chrome-extension://${extId}/options.html`,
  newWindow: true,
  background: true,
});
const { targetId: tab } = await send('Target.createTarget', {
  url: `chrome-extension://${extId}/options.html`,
  newWindow: true,
  background: true,
});
await sleep(1000);
// The test tab's own id, read while it is still an extension page.
const tabId = await evaluate(tab, `chrome.tabs.getCurrent().then((t) => t.id)`);
// Known starting point: default settings. This is the user's own profile, so
// keep what they had and put it back at the end.
const savedSettings = await evaluate(store, `chrome.storage.sync.get('settings').then((s) => s.settings ?? null)`);
await evaluate(store, `chrome.storage.sync.remove('settings').then(() => true)`);
fs.mkdirSync(SHOTS_DIR, { recursive: true });
await cdp(['shot', tab, path.join(SHOTS_DIR, 'real-options.png')]).catch(() => {});

const results = { targets: [], hosts: [] };

async function runTargets() {
  for (const url of TARGETS.filter((t) => !filter || t.includes(filter))) {
    const row = { url };
    try {
      await navigate(tab, 'https://example.com/');
      const pos = await evaluate(tab, `(() => {
        const a = document.createElement('a');
        a.href = ${JSON.stringify(url)};
        a.textContent = 'PEEK ME';
        a.style.cssText = 'position:fixed;top:120px;left:120px;z-index:2147483647;font-size:40px;background:#ff0';
        document.body.append(a);
        const r = a.getBoundingClientRect();
        return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
      })()`);
      const before = await peekWindowIds();
      await click(tab, pos.x, pos.y, SHIFT);
      // Slow sites (TikTok shows "Please wait..." for ~10 s) get up to 20 s.
      let frame = null;
      let text = null;
      let windows = [];
      for (let waited = 0; waited < 20000; waited += 1000) {
        await sleep(1000);
        windows = [...(await peekWindowIds())].filter((id) => !before.has(id));
        frame = await peekedFrame(tab, extId);
        if (windows.length || frame?.url.startsWith('chrome-error://')) break;
        text = frame ? await frameText(frame) : null;
        if (text > 0) break;
      }
      if (windows.length) {
        row.result = 'fallback-window';
        for (const id of windows) await closeWindow(id);
      } else if (!frame) {
        row.result = 'no-frame';
      } else if (frame.url.startsWith('chrome-error://')) {
        row.result = 'REFUSED';
      } else if (!text && (await hasCaptcha(frame))) {
        // The site wants a human check first (it shows in a normal tab as well).
        row.result = 'captcha';
        row.detail = frame.url.slice(0, 70);
      } else {
        // null: the frame couldn't be read, which proves nothing either way.
        row.result = text == null ? 'unknown' : text === 0 ? 'blank' : 'loaded';
        row.detail = `${frame.url.slice(0, 70)}${text == null ? '' : ` text=${text}`}`;
      }
      await cdp(['shot', tab, path.join(SHOTS_DIR, `real-target-${encodeURIComponent(url).slice(0, 60)}.png`)]).catch(() => {});
      await pressEscape(tab);
    } catch (error) {
      row.result = 'error';
      row.detail = error.message.split('\n')[0];
    }
    results.targets.push(row);
    console.log(row.result.padEnd(16), url, row.detail ? `| ${row.detail}` : '');
  }
}

async function runHosts() {
  for (const host of HOST_PAGES.filter((h) => !filter || h.includes(filter))) {
    const row = { host };
    try {
      await navigate(tab, host);
      // First visible http(s) link that is really on top at its centre.
      const link = await evaluate(tab, `(() => {
        for (const a of document.querySelectorAll('a[href]')) {
          if (!/^https?:/.test(a.href) || a.href.includes('#')) continue;
          const r = a.getBoundingClientRect();
          if (r.width < 20 || r.height < 8 || r.top < 60 || r.bottom > innerHeight - 60) continue;
          const x = r.left + Math.min(r.width / 2, 30), y = r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          if (hit && (hit === a || a.contains(hit))) return { x: Math.round(x), y: Math.round(y), href: a.href };
        }
        return null;
      })()`);
      if (!link) {
        row.result = 'no-link-found';
      } else {
        row.href = link.href.slice(0, 60);
        const startUrl = await evaluate(tab, 'location.href');

        // 1. Shift+click
        await click(tab, link.x, link.y, SHIFT);
        row.shiftOpenMs = await waitFor(async () => (await openPeeks(tab)) > 0, 4000);
        await sleep(3000);
        const frame = await peekedFrame(tab, extId);
        row.shiftFrame = frame ? frame.url.slice(0, 60) : 'none';

        // 2. Esc (focus is inside the peeked page by now)
        await pressEscape(tab);
        row.escMs = await waitFor(async () => (await openPeeks(tab)) === 0, 5000);
        if (row.escMs == null) await click(tab, 5, 300);

        // 3. Click and hold until the ring fills (default 500 ms)
        await mouse(tab, 'mouseMoved', link.x, link.y);
        await mouse(tab, 'mousePressed', link.x, link.y);
        const holdStart = Date.now();
        row.holdOpenMs = await waitFor(async () => (await openPeeks(tab)) > 0, 2000, 50);
        if (row.holdOpenMs != null) row.holdOpenMs = Date.now() - holdStart;
        await mouse(tab, 'mouseReleased', link.x, link.y);
        await sleep(1500);
        row.holdKeptPage = (await evaluate(tab, 'location.href')) === startUrl;
        row.ringLeft = await evaluate(tab, `document.querySelectorAll('arc-peek-hold').length`);

        // 4. Click outside the panel
        await click(tab, 5, 300);
        row.backdropMs = await waitFor(async () => (await openPeeks(tab)) === 0, 5000);

        // 5. A short click is still just a click: no peek, no ring left behind.
        await click(tab, link.x, link.y);
        await sleep(1000);
        // The click navigates, so the first read may land mid-navigation: ask
        // again once it settles. Two failed reads leave it unknown (a failure).
        const peeksAfterClick = await openPeeks(tab).catch(() => sleep(1500).then(() => openPeeks(tab)).catch(() => null));
        row.plainClickNoPeek = peeksAfterClick == null ? null : peeksAfterClick === 0;
      }
    } catch (error) {
      row.result = 'error: ' + error.message.split('\n')[0];
    }
    results.hosts.push(row);
    console.log(JSON.stringify(row));
  }
}

try {
  if (suite === 'targets' || suite === 'all') await runTargets();
  if (suite === 'hosts' || suite === 'all') await runHosts();
} finally {
  const restore = savedSettings
    ? `chrome.storage.sync.set({ settings: ${JSON.stringify(savedSettings)} }).then(() => true)`
    : `chrome.storage.sync.remove('settings').then(() => true)`;
  const restored = await evaluate(store, restore).catch((error) => error);
  if (restored !== true) {
    console.error('FAIL could not restore your settings:', restored?.message ?? restored, '\nThey were:', JSON.stringify(savedSettings));
    process.exitCode = 1;
  }
  await send('Target.closeTarget', { targetId: tab }).catch(() => {});
  await send('Target.closeTarget', { targetId: store }).catch(() => {});
  fs.writeFileSync(path.join(SHOTS_DIR, `real-${suite}.json`), JSON.stringify(results, null, 2));
}

if (results.targets.length) {
  const counts = results.targets.reduce((acc, r) => ((acc[r.result] = (acc[r.result] ?? 0) + 1), acc), {});
  console.log('\nTARGETS', JSON.stringify(counts));
  // A refused peek is the one outcome that must never happen. No frame and no
  // window means the peek never opened at all.
  if (counts.REFUSED || counts.unknown || counts.error || counts['no-frame']) process.exitCode = 1;
}

if (results.hosts.length) {
  // Every interaction must have happened, on every host that had a link.
  const broken = results.hosts.filter(
    (r) =>
      r.result?.startsWith('error') ||
      (r.result !== 'no-link-found' &&
        (r.shiftOpenMs == null || r.escMs == null || r.holdOpenMs == null || r.backdropMs == null ||
          !r.holdKeptPage || r.ringLeft !== 0 || !r.plainClickNoPeek)),
  );
  console.log('\nHOSTS', `${results.hosts.length - broken.length}/${results.hosts.length} ok`);
  for (const r of broken) console.log('FAIL', r.host);
  if (broken.length) process.exitCode = 1;
}
