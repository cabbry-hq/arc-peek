// A site with a service worker that also refuses to be framed (YouTube). In
// Firefox the worker's requests, and its navigation preload, belong to no tab,
// so the peek's own header rule misses them. Each kind of worker is peeked,
// peeked again, floated and carried over two navigations of the host page:
// once on a first visit, once after the site was opened in a tab of its own.
// Needs dev/ served on port 5180, as for floating.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const WORKERS = {
  // Answers page loads with the navigation preload, as YouTube's does.
  preload: `
    self.addEventListener('activate', (e) => e.waitUntil(Promise.all([
      self.registration.navigationPreload.enable(), self.clients.claim()])));
    self.addEventListener('fetch', (e) => {
      if (e.request.mode === 'navigate') e.respondWith((async () => (await e.preloadResponse) || fetch(e.request))());
    });`,
  // Fetches the page itself.
  fetch: `
    self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
    self.addEventListener('fetch', (e) => { if (e.request.mode === 'navigate') e.respondWith(fetch(e.request)); });`,
};

const certDir = mkdtempSync(join(tmpdir(), 'arc-peek-cert-'));
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', join(certDir, 'key.pem'), '-out', join(certDir, 'cert.pem'),
], { stdio: 'ignore' });
const tls = { key: readFileSync(join(certDir, 'key.pem')), cert: readFileSync(join(certDir, 'cert.pem')) };
rmSync(certDir, { recursive: true, force: true });

/** One site per case, each on its own port, so no worker is shared. */
async function serve(worker) {
  const server = createServer(tls, (req, res) => {
    if (req.url === '/sw.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' })
        .end(`self.addEventListener('install', () => self.skipWaiting());${WORKERS[worker]}`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN' })
      .end(`<title>Site</title><h1 id="shown">Has a worker</h1><script>navigator.serviceWorker?.register('/sw.js')</script>`);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, url: `https://localhost:${server.address().port}/` };
}

async function check(worker, visited) {
  const name = `${worker} worker, ${visited ? 'visited before' : 'first visit'}`;
  const { server, url } = await serve(worker);
  const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3', {
    insecureCerts: true, prefs: { 'media.volume_scale': '0.0' },
  });
  try {
    /** The site's worker has taken over the page (it installs on the first load). */
    const controlled = async (context) => {
      for (let i = 0; i < 40; i++) {
        if (await ff.evaluate(context, () => !!navigator.serviceWorker?.controller)) return true;
        await sleep(250);
      }
      return false;
    };
    if (visited) {
      const own = await ff.newTab(url);
      assert(await controlled(own), `${name}: the worker runs in the site's own tab`);
      await ff.bidi('browsingContext.close', { context: own });
    }
    const context = await ff.newTab();
    await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
    await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
    const tabs = (await ff.tree()).length;
    const peeks = () => ff.evaluate(context, () => document.querySelectorAll('arc-peek-view').length);
    const site = async () => (await ff.tree(context))[0]?.children?.[0]?.children?.[0]?.context;
    const shows = async (when) => {
      assert.equal((await ff.tree()).length, tabs, `${name}, ${when}: no window opened in its place`);
      assert.equal(await peeks(), 1, `${name}, ${when}: the peek is open`);
      assert(await ff.evaluate(await site(), () => !!document.getElementById('shown')), `${name}, ${when}: it shows the site`);
    };
    const open = async () => {
      await ff.evaluate(context, (href) => { document.querySelector('a').href = href; }, url);
      await ff.click(context, 55, 30, { shift: true });
      await sleep(2000);
    };

    await open();
    await shows('first peek');
    assert(await controlled(await site()), `${name}: the worker runs in the peek`);
    await ff.key(context, '\uE00C'); // Escape
    await sleep(700);
    assert.equal(await peeks(), 0, `${name}: closed`);
    await open();
    await shows('second peek');
    await ff.click(context, 1274, 45); // sheet minimize
    await sleep(700);
    for (const step of [1, 2]) {
      await ff.navigate(context, `http://127.0.0.1:5180/corners.html?${step}`);
      await sleep(2500);
      await shows(`host navigation ${step}`);
    }
    console.log(`ok   ${name}`);
  } finally {
    await ff.close();
    server.closeAllConnections();
    server.close();
  }
}

// Two browsers at a time; a failure doesn't hide the other cases.
const failures = [];
const cases = Object.keys(WORKERS).flatMap((worker) => [[worker, false], [worker, true]]);
await Promise.all([0, 1].map(async (lane) => {
  await sleep(lane * 700);
  for (const [worker, visited] of cases.filter((_, i) => i % 2 === lane)) {
    await check(worker, visited).catch((error) => {
      failures.push(error);
      console.log(`FAIL ${worker} worker, ${visited ? 'visited before' : 'first visit'}: ${error.message}`);
    });
  }
}));
if (failures.length) process.exit(1);
console.log('PASS sites with a service worker that refuse framing stay in the peek');
