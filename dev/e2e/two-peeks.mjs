// A sheet opened over a floating tile. The two peeks show different hosts:
// the fixture on 127.0.0.1 directly, and the same page on https://localhost
// (a throwaway self-signed server started here) through the peek page.
// Run with the Firefox build and dev/ served on port 5180, as for floating.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';
import { SHOTS_DIR } from './launch.mjs';

// http:// peeks of other sites are tried over https first, so the second
// host needs https.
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
  const [{ context }] = await ff.tree();
  const page = (fn, ...args) => ff.evaluate(context, fn, ...args);
  const click = (x, y) => ff.click(context, x, y);
  const move = (x, y) => ({ type: 'pointerMove', x, y });
  const mouse = (...actions) => ff.bidi('input.performActions', {
    context,
    actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }],
  });
  const drag = (x, y, endX, endY) => mouse(
    move(x, y), { type: 'pointerDown', button: 0 },
    { ...move(endX, endY), duration: 200 }, { type: 'pointerUp', button: 0 },
  );
  const hit = (x, y) => page((x, y) => document.elementFromPoint(x, y)?.localName === 'arc-peek-view', x, y);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const escape = () => ff.key(context, '');
  const peekLink = async (href) => {
    await page((href) => { document.querySelector('a').href = href; }, href);
    await ff.click(context, 55, 30, { shift: true });
  };
  const frames = async () => (await ff.tree(context))[0].children;
  /** The page a peek shows: the frame itself, or the one inside the peek page. */
  const shown = (frame) => (frame.url.startsWith('moz-extension:') ? frame.children[0] : frame);
  const run = (frame, fn) => ff.evaluate(shown(frame).context, fn);

  /**
   * Each peek's title bar, oldest first, read through the closed shadow roots
   * (BiDi serializes them): the address's full URL (its title) and whether
   * the loading bar runs.
   */
  const bars = async () => {
    const { result } = await ff.bidi('script.callFunction', {
      functionDeclaration: '() => [...document.querySelectorAll("arc-peek-view")]',
      target: { context },
      awaitPromise: false,
      serializationOptions: { includeShadowTree: 'all', maxDomDepth: 40 },
    });
    const find = (node, test) => {
      if (!node?.value) return null;
      if (test(node.value)) return node.value;
      for (const child of [...(node.value.children ?? []), node.value.shadowRoot].filter(Boolean)) {
        const found = find(child, test);
        if (found) return found;
      }
      return null;
    };
    return result.value.map((host) => {
      const dialog = find(host, (n) => n.localName === 'dialog');
      const input = find(host, (n) => n.localName === 'input');
      return {
        address: input?.attributes.title,
        loading: dialog ? 'data-loading' in dialog.attributes : null,
        tile: dialog?.attributes['data-tile'] ?? null,
      };
    });
  };
  const addresses = async () => (await bars()).map((bar) => bar.address);

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  // The add-on's own page, to read the header rules and the per-peek state.
  await ff.openExtensionPage('/options.html');
  const state = () => ff.run(async () => {
    const session = await browser.storage.session.get(null);
    const tabs = Object.entries(session).filter(([key]) => key.startsWith('peek-tab:'));
    return {
      // One per peek, and one all peeks share for the sites' service workers (WORKER_RULE_IDS).
      rules: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id < 2_147_483_000).length,
      workers: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id >= 2_147_483_000).length,
      peeks: tabs.reduce((n, [, peeks]) => n + Object.keys(peeks).length, 0),
      hosts: Object.entries(session).filter(([key]) => key.startsWith('peek-host:')).map(([, host]) => host).sort(),
    };
  });
  await ff.bidi('browsingContext.activate', { context });

  // 1. A floating tile, on another host (through the peek page).
  await peekLink(OTHER);
  await sleep(1500);
  await click(1274, 45); // sheet minimize
  await sleep(600);
  assert(!(await locked()));
  let [tile] = await frames();
  assert(tile.url.startsWith('moz-extension:'), 'cross-site peek goes through the peek page');
  await run(tile, () => history.pushState({}, '', '?t1'));
  await sleep(300);
  assert.deepEqual(await addresses(), [`${OTHER}?t1`]);
  const tileDocument = await run(tile, () => performance.timeOrigin);
  assert.deepEqual(await state(), { rules: 1, workers: 1, peeks: 1, hosts: ['localhost'] });

  // 2. A second peek opens over it as a sheet, as if the tile weren't there.
  await peekLink('/test-page.html?s0');
  await sleep(1000);
  assert(await locked(), 'the sheet is modal');
  let all = await frames();
  assert.equal(all.length, 2);
  assert.equal(all[0].context, tile.context, 'the tile is not re-created');
  const sheet = all[1];
  assert.equal(sheet.url, 'http://127.0.0.1:5180/test-page.html?s0', 'same-site sheet shows the page directly');
  assert.deepEqual(await state(), { rules: 2, workers: 1, peeks: 2, hosts: ['127.0.0.1', 'localhost'] });
  await ff.screenshot(context, `${SHOTS_DIR}/two-peeks-sheet-over-tile.png`);

  // 3. Each navigates on its own; each title bar and history follows its own page.
  await run(sheet, () => {
    history.pushState({}, '', '?s1');
    history.pushState({}, '', '?s2');
  });
  await run(tile, () => history.pushState({}, '', '?t2')); // the tile's page is live under the sheet
  await sleep(400);
  assert.deepEqual(await addresses(), [`${OTHER}?t2`, 'http://127.0.0.1:5180/test-page.html?s2']);
  await click(102, 45); // sheet Back
  await sleep(400);
  assert.equal(await run(sheet, () => location.search), '?s1');
  assert.equal(await run(tile, () => location.search), '?t2', "the sheet's Back leaves the tile alone");
  await click(134, 45); // sheet Forward
  await sleep(400);
  assert.equal(await run(sheet, () => location.search), '?s2');
  const sheetDocument = await run(sheet, () => performance.timeOrigin);
  await click(464, 45); // sheet Reload, at the address pill's left end
  await sleep(800);
  assert.notEqual(await run(sheet, () => performance.timeOrigin), sheetDocument);
  assert.equal(await run(tile, () => performance.timeOrigin), tileDocument, "the sheet's Reload leaves the tile alone");
  assert.deepEqual(await addresses(), [`${OTHER}?t2`, 'http://127.0.0.1:5180/test-page.html?s2']);
  assert.equal(await page(() => location.href), 'http://127.0.0.1:5180/corners.html', 'the host never moves');

  // 4. Escape closes the sheet only; the tile keeps its page and every control.
  await escape();
  await sleep(400);
  assert(!(await locked()));
  all = await frames();
  assert.equal(all.length, 1);
  [tile] = all;
  assert.equal(await run(tile, () => performance.timeOrigin), tileDocument, 'the tile never reloaded');
  assert.deepEqual(await state(), { rules: 1, workers: 1, peeks: 1, hosts: ['localhost'] });
  assert(await hit(1044, 34));
  await click(678, 34); // tile Back
  await sleep(600);
  assert.equal(await run(tile, () => location.search), '?t1');
  await click(708, 34); // tile Forward
  await sleep(600);
  assert.equal(await run(tile, () => location.search), '?t2');
  assert.deepEqual(await addresses(), [`${OTHER}?t2`]);
  await click(887, 34); // tile Reload, at the address pill's left end
  let sawLoading = false;
  for (let i = 0; i < 60 && !sawLoading; i++) sawLoading = (await bars())[0].loading;
  assert(sawLoading, 'the loading bar runs for the tile');
  await sleep(2000);
  [tile] = await frames();
  assert.notEqual(await run(tile, () => performance.timeOrigin), tileDocument, 'the tile reloads');
  assert.equal(await run(tile, () => location.search), '?t2');
  assert.equal((await bars())[0].loading, false, 'and the bar stops');
  await click(300, 600); // focus back on the host page
  await escape();
  await sleep(300);
  assert(await hit(1044, 34), 'Escape on the host leaves the tile');

  await drag(800, 34, 546, 135); // move
  assert(!(await hit(1044, 34)));
  assert(await hit(790, 135));
  const width = await run(tile, () => innerWidth);
  await drag(1171, 765, 1071, 685); // resize
  // A cross-site frame gets its new size asynchronously.
  let resized = width;
  for (let i = 0; i < 20 && resized === width; i++) {
    await sleep(50);
    resized = await run(tile, () => innerWidth);
  }
  assert.equal(resized, width - 100, 'resize reflows the live page');
  await click(994, 135); // shrink to the thumbnail
  await sleep(500);
  assert.equal((await bars())[0].tile, 'mini');
  assert(!(await hit(800, 300)));
  await mouse(move(700, 500));
  await sleep(700);
  await mouse(move(1300, 100));
  await sleep(700);
  assert.equal((await bars())[0].tile, 'mini', 'hovering the thumbnail leaves it small');

  // 5. Floating a second peek adds a tile: the thumbnail keeps running, and
  // both are what restores.
  await peekLink('/test-page.html?second');
  await sleep(1000);
  assert.equal((await frames()).length, 2);
  assert.deepEqual((await state()).rules, 2);
  await click(1274, 45); // sheet minimize
  await sleep(600);
  all = await frames();
  assert.equal(all.length, 2, 'the older tile stays');
  assert.equal(shown(all[0]).url, `${OTHER}?t2`);
  assert.equal(all[1].url, 'http://127.0.0.1:5180/test-page.html?second');
  assert.deepEqual((await bars()).map((bar) => bar.tile), ['mini', 'floating']);
  assert.deepEqual(await state(), { rules: 2, workers: 1, peeks: 2, hosts: ['127.0.0.1', 'localhost'] });
  await ff.bidi('browsingContext.reload', { context, wait: 'complete' });
  await sleep(1500);
  assert.equal((await frames()).length, 2);
  assert.deepEqual((await bars()).map((bar) => bar.tile), ['mini', 'floating'], 'both tiles are restored');
  assert.deepEqual(await addresses(), [`${OTHER}?t2`, 'http://127.0.0.1:5180/test-page.html?second']);
  console.log('PASS tile → sheet over it → separate navigation → Escape → tile works → float adds a tile → both restore');
} finally {
  await ff.close();
  server.close();
  rmSync(certDir, { recursive: true, force: true });
}
