// While tiles are open the user keeps working on the page, so the page's own
// navigations go through: a button's handler, a script redirect. A tile on the
// page's own origin still can't take over the tab with a frame-buster. A site
// that refuses to be framed still shows in a peek, but the header rule covers
// only the peek: the host page can't frame that site directly, through a frame
// of a second site, or through a copy of the peek page.
// Run with the Firefox build and dev/ served on port 5180, as for floating.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const certDir = mkdtempSync(join(tmpdir(), 'arc-peek-cert-'));
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', join(certDir, 'key.pem'), '-out', join(certDir, 'cert.pem'),
], { stdio: 'ignore' });
// https://localhost/refuses refuses every framing; https://127.0.0.1/nest is a
// second site that frames it; /plain is a page that minds being framed by no one.
const leaks = [];
const server = createServer({
  key: readFileSync(join(certDir, 'key.pem')),
  cert: readFileSync(join(certDir, 'cert.pem')),
}, (req, res) => {
  if (req.url.startsWith('/leak')) {
    leaks.push(decodeURIComponent(req.url.slice('/leak?'.length)));
    res.writeHead(204).end();
    return;
  }
  if (req.url.startsWith('/plain')) {
    // Reports any URL it hears it is leaving for: from the extension's events,
    // or from its own navigate event.
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>Plain</title><h1 id="plain">Plain</h1><script>
      // The page's own view of where it is going (the Navigation API).
      window.navigation?.addEventListener('navigate', (event) => {
        if (!event.destination.url.includes('/plain')) fetch('/leak?' + encodeURIComponent(event.destination.url), { keepalive: true });
      });
      for (const type of ['arc-peek:replace', 'arc-peek:push', 'arc-peek:traverse']) {
        addEventListener(type, (event) => {
          if (typeof event.detail === 'string') fetch('/leak?' + encodeURIComponent(event.detail), { keepalive: true });
        }, true);
      }
    </script>`);
    return;
  }
  if (req.url.startsWith('/nest')) {
    res.writeHead(200, { 'content-type': 'text/html' })
      .end(`<iframe src="https://localhost:${server.address().port}/refuses"></iframe>`);
    return;
  }
  res.writeHead(200, {
    'content-type': 'text/html',
    'x-frame-options': 'DENY',
    'content-security-policy': "frame-ancestors 'none'",
  }).end('<title>Refuses</title><h1 id="shown">Refuses to be framed</h1>');
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const PORT = server.address().port;
const OTHER = `https://localhost:${PORT}/refuses`;

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3', { insecureCerts: true });
try {
  let [{ context }] = await ff.tree();
  const page = (fn, ...args) => ff.evaluate(context, fn, ...args);
  const path = () => page(() => location.pathname + location.search);
  const peekCount = () => page(() => document.querySelectorAll('arc-peek-view').length);
  const float = async (href) => {
    await page((href) => { document.querySelector('a').href = href; }, href);
    await ff.click(context, 55, 30, { shift: true });
    await sleep(1200);
    await ff.click(context, 1274, 45); // sheet minimize
    await sleep(600);
  };
  const addButton = () => page(() => {
    const button = document.createElement('button');
    button.textContent = 'Go';
    button.style.cssText = 'position:fixed;left:40px;top:400px;width:120px;height:40px';
    button.onclick = () => { location.href = '/test-page.html?button'; };
    document.body.append(button);
  });

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await ff.openExtensionPage('/options.html');
  await ff.bidi('browsingContext.activate', { context });

  // 1. A tile on the page's own origin whose page busts out of frames later.
  await float('/bust.html?after=2500');
  assert.equal(await peekCount(), 1, 'the tile is open');
  await sleep(2500);
  assert.equal(await path(), '/corners.html', 'its frame-buster can’t take over the tab');

  // 2. The page's own button still navigates, with that tile open; so does a
  // script redirect nobody clicked for (the tile comes back on each page).
  await addButton();
  await ff.click(context, 100, 420);
  await sleep(1500);
  assert.equal(await path(), '/test-page.html?button', 'a button’s handler navigates the tab');
  await sleep(1000);
  assert.equal(await peekCount(), 1, 'the tile came back');
  await page(() => setTimeout(() => { location.href = '/test-page.html?redirect'; }, 0));
  await sleep(1500);
  assert.equal(await path(), '/test-page.html?redirect', 'a script redirect navigates the tab');

  // 3. A tile of a site that refuses to be framed, in a tab of its own.
  context = await ff.newTab();
  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await sleep(300);
  await float(OTHER);
  assert.equal(await peekCount(), 1, 'the other site’s tile is open');
  /** Whether the refusing page rendered in the frame at `path` (child indexes) under the tab. */
  const shown = async (...path) => {
    let [node] = await ff.tree(context);
    for (const index of path) node = node?.children?.[index];
    if (!node) return false;
    return ff.evaluate(node.context, () => !!document.getElementById('shown')).catch(() => false);
  };
  assert(await shown(0, 0), 'the peek shows it');
  const [peekId] = await ff.run(async () => {
    const session = await browser.storage.session.get(null);
    return Object.entries(session).filter(([key]) => key.startsWith('peek-tab:')).flatMap(([, peeks]) => Object.keys(peeks));
  });
  const origin = await ff.run(async () => browser.runtime.getURL('/peek.html'));
  await page((frames) => {
    for (const src of frames) {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
    }
  }, [
    OTHER,
    `https://127.0.0.1:${PORT}/nest`,
    `${origin}?${new URLSearchParams({ u: OTHER, id: peekId })}`,
    `${origin}?${new URLSearchParams({ u: OTHER, id: peekId, direct: '1' })}`,
  ]);
  await sleep(2000);
  // Children: 0 the peek, then the four frames the page added.
  assert(!(await shown(1)), 'the page can’t frame it directly');
  assert(!(await shown(2, 0)), 'nor through a frame of a second site');
  assert(!(await shown(3, 0)), 'nor through a copy of the peek page');
  assert(!(await shown(4)), 'nor through a direct copy');
  assert(await shown(0, 0), 'and the peek still shows it');

  // 4. In the peek, on to a page of another host, then Back (the page's own
  // history.back()): the refusing site shows again, still in the peek.
  const site = async () => (await ff.tree(context))[0]?.children?.[0]?.children?.[0]?.context;
  await ff.evaluate(await site(), (url) => { location.href = url; }, `https://127.0.0.1:${PORT}/plain`);
  await sleep(1500);
  assert(await ff.evaluate(await site(), () => !!document.getElementById('plain')), 'the peek went on to the other host');
  await ff.evaluate(await site(), () => history.back());
  await sleep(1500);
  assert.equal(await peekCount(), 1, 'Back keeps the peek open');
  assert(await shown(0, 0), 'and shows the refusing site again');
  assert.deepEqual(leaks.filter((url) => url.includes('/refuses')), [], 'the page Back left never saw where it went');

  // 5. From there, a link to a refusing page of another site; the page
  // reloads itself, twice (Firefox credits a reload to the site the link was on).
  await ff.evaluate(await site(), (url) => { location.href = url; }, `https://127.0.0.1:${PORT}/refuses`);
  await sleep(1500);
  assert(await ff.evaluate(await site(), () => location.host.startsWith('127.0.0.1') && !!document.getElementById('shown')),
    'the peek shows the second refusing site');
  for (const time of ['once', 'twice']) {
    await ff.evaluate(await site(), () => location.reload());
    await sleep(1500);
    assert.equal(await peekCount(), 1, `reloaded ${time}, the peek stays`);
    assert(await shown(0, 0), `reloaded ${time}, it still shows the site`);
  }

  console.log('PASS host navigation with tiles open: buster blocked, button and redirect go through; the header rule covers the peek only, Back and reloads included');
} finally {
  await ff.close();
  server.close();
  rmSync(certDir, { recursive: true, force: true });
}
