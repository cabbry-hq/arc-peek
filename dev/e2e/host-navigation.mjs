// While tiles are open the user keeps working on the page, so the page's own
// navigations go through: a button's handler, and a script redirect while
// only tiles of other sites are open. A tile on the page's own origin still
// can't take over the tab with a frame-buster. Tiles of another site leave
// the page's own frames their protection against being framed.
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
const fixture = readFileSync(new URL('../test-page.html', import.meta.url));
const server = createServer({
  key: readFileSync(join(certDir, 'key.pem')),
  cert: readFileSync(join(certDir, 'cert.pem')),
}, (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(fixture));
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const OTHER = `https://localhost:${server.address().port}/test-page.html`;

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
  const rules = () => ff.run(async () => (await browser.declarativeNetRequest.getSessionRules()).map((rule) => rule.condition));
  await ff.bidi('browsingContext.activate', { context });

  // 1. A tile on the page's own origin whose page busts out of frames later.
  await float('/bust.html?after=2500');
  assert.equal(await peekCount(), 1, 'the tile is open');
  await sleep(2500);
  assert.equal(await path(), '/corners.html', 'its frame-buster can’t take over the tab');
  assert((await rules()).every((condition) => !condition.excludedInitiatorDomains), 'a same-site peek keeps the tab-wide rule');

  // 2. The page's own button still navigates, with that tile open.
  await addButton();
  await ff.click(context, 100, 420);
  await sleep(1500);
  assert.equal(await path(), '/test-page.html?button', 'a button’s handler navigates the tab');

  // 3. Only a tile of another site, in a tab of its own: a script redirect
  // with no click goes through.
  context = await ff.newTab();
  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await sleep(300);
  await float(OTHER);
  assert.equal(await peekCount(), 1, 'the other site’s tile is open');
  const crossSite = (await rules()).find((condition) => condition.excludedInitiatorDomains);
  assert.deepEqual(crossSite.excludedInitiatorDomains, ['127.0.0.1'], 'frames the page itself loads keep their protection');
  await page(() => setTimeout(() => { location.href = '/test-page.html?redirect'; }, 0));
  await sleep(1500);
  assert.equal(await path(), '/test-page.html?redirect', 'a script redirect navigates the tab');

  console.log('PASS host navigation with tiles open: buster blocked, button and redirect go through, page frames keep their protection');
} finally {
  await ff.close();
  server.close();
  rmSync(certDir, { recursive: true, force: true });
}
