// Several floating tiles in one tab: each keeps its own page and history, the
// one the user reaches for comes to the front, thumbnails in one corner stack
// without covering each other, all of them come back after a reload, Escape
// closes only the tile it was pressed in, and a fifth tile closes the one used
// least recently. Serve dev/ on port 5180 as for floating.mjs.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';
import { SHOTS_DIR } from './launch.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  const [{ context }] = await ff.tree();
  const page = (fn, ...args) => ff.evaluate(context, fn, ...args);
  const click = (x, y) => ff.click(context, x, y);
  const hit = (x, y) => page((x, y) => document.elementFromPoint(x, y)?.localName === 'arc-peek-view', x, y);
  const reload = () => ff.bidi('browsingContext.reload', { context, wait: 'complete' });
  const frames = async () => (await ff.tree(context))[0].children;
  const search = async () => (await frames()).map((frame) => new URL(frame.url).search);
  const run = (frame, fn) => ff.evaluate(frame.context, fn);
  const move = (x, y) => ({ type: 'pointerMove', x, y });
  const drag = (x, y, endX, endY) => ff.bidi('input.performActions', {
    context,
    actions: [{
      type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' },
      actions: [move(x, y), { type: 'pointerDown', button: 0 }, { ...move(endX, endY), duration: 200 }, { type: 'pointerUp', button: 0 }],
    }],
  });

  /** Each peek's mode and address, in DOM order, read through the closed shadow roots. */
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
      return { tile: dialog?.attributes['data-tile'] ?? null, address: new URL(input.attributes.title).search };
    });
  };
  const modes = async () => (await bars()).map((bar) => bar.tile);

  /** Opens `search` as a sheet and floats it. */
  const float = async (query) => {
    await page((href) => { document.querySelector('a').href = href; }, `/test-page.html${query}`);
    await ff.click(context, 55, 30, { shift: true });
    await sleep(1000);
    await click(1274, 45); // sheet minimize
    await sleep(600);
  };

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await ff.openExtensionPage('/options.html');
  const state = () => ff.run(async () => {
    const session = await browser.storage.session.get(null);
    const saved = Object.entries(session).find(([key]) => key.startsWith('peek-floating:'))?.[1] ?? [];
    return {
      // One per peek, and one all peeks share for the sites' service workers (WORKER_RULE_IDS).
      rules: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id < 2_147_483_000).length,
      workers: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id >= 2_147_483_000).length,
      saved: saved.map((tile) => new URL(tile.url).search),
    };
  });
  await ff.bidi('browsingContext.activate', { context });

  // 1. Floating a second peek adds a tile; the first keeps running.
  // A takes the first-float spot (page at 664..1424 × 52..664), B lands one
  // step down and left of it (632..1392 × 84..696).
  await float('?a');
  const [a] = await frames();
  const aDocument = await run(a, () => performance.timeOrigin);
  await float('?b');
  assert.deepEqual(await search(), ['?a', '?b']);
  assert.deepEqual(await modes(), ['floating', 'floating']);
  assert.equal(await run((await frames())[0], () => performance.timeOrigin), aDocument, 'the first tile never reloaded');
  assert.deepEqual(await state(), { rules: 2, workers: 1, saved: ['?a', '?b'] });
  assert(await hit(1410, 300), "A's right edge shows past B");
  assert(await hit(640, 690), "B's bottom-left corner shows past A");
  await ff.screenshot(context, `${SHOTS_DIR}/multi-tiles-cascade.png`);

  // 2. The tile clicked last is in front: where both overlap, it gets the click.
  let [fa, fb] = await frames();
  for (const frame of [fa, fb]) {
    await run(frame, () => {
      window.clicks = 0;
      addEventListener('click', () => window.clicks++);
    });
  }
  const clicks = async () => Promise.all((await frames()).map((frame) => run(frame, () => window.clicks)));
  await click(1000, 400);
  assert.deepEqual(await clicks(), [0, 1], 'B, floated last, is in front');
  await click(1410, 300); // into A's page where B doesn't cover it
  await sleep(200);
  await click(1000, 400);
  assert.deepEqual(await clicks(), [2, 1], 'A came to the front');
  assert.equal(await run((await frames())[0], () => performance.timeOrigin), aDocument, 'coming to the front kept the page');
  assert.deepEqual((await state()).saved, ['?b', '?a'], 'and restores in front');
  // Clicking into a field of the tile behind brings it forward, and the field
  // keeps focus: what the user types lands there.
  await run(fb, () => {
    const field = document.createElement('input');
    field.id = 'field';
    field.style.cssText = 'position:fixed;left:0;bottom:0;width:60px;height:24px;margin:0';
    document.body.append(field);
  });
  await click(650, 684); // B's field, where A doesn't cover it
  await sleep(300);
  await ff.key(context, 'h');
  await ff.key(context, 'i');
  await sleep(200);
  assert.equal(await run(fb, () => document.getElementById('field').value), 'hi', 'typing reaches the field in the tile brought forward');
  await click(1410, 300); // A back in front, as before
  await sleep(300);
  assert.deepEqual((await state()).saved, ['?b', '?a']);

  // 3. Each navigates on its own.
  await run(fa, () => history.pushState({}, '', '?a1'));
  await run(fb, () => history.pushState({}, '', '?b1'));
  await sleep(400);
  assert.deepEqual((await bars()).map((bar) => bar.address), ['?a1', '?b1']);
  await click(678, 34); // A's Back
  await sleep(500);
  [fa, fb] = await frames();
  assert.equal(await run(fa, () => location.search), '?a');
  assert.equal(await run(fb, () => location.search), '?b1', "A's Back leaves B alone");

  // 4. Both as thumbnails: in the same corner, stacked down the right edge.
  // Each is 233 × 188: A (first to arrive) at y 16..204, B at 220..408.
  await click(1348, 34); // A's shrink
  await sleep(500);
  // A's thumbnail now covers B's shrink button: focus B's grip, then Enter.
  await click(760, 66);
  await ff.key(context, '\uE007');
  await sleep(500);
  assert.deepEqual(await modes(), ['mini', 'mini']);
  const thumbs = async () => ({
    corner: await hit(1300, 110), gap: await hit(1300, 212), next: await hit(1300, 314),
    below: await hit(1300, 420), left: await hit(140, 790),
  });
  assert.deepEqual(await thumbs(), { corner: true, gap: false, next: true, below: false, left: false },
    'the thumbnails stack with a gap');
  assert(!(await hit(900, 400)));
  await ff.screenshot(context, `${SHOTS_DIR}/multi-tiles-thumbnails.png`);

  // 5. Both survive a reload, each as it was. They come back back to front
  // (B was reached for last), and each thumbnail keeps its place in the corner.
  assert.deepEqual((await state()).saved, ['?a', '?b1']);
  await reload();
  await sleep(1000);
  assert.deepEqual(await search(), ['?a', '?b1']);
  assert.deepEqual(await modes(), ['mini', 'mini']);
  assert.deepEqual(await thumbs(), { corner: true, gap: false, next: true, below: false, left: false });
  assert.equal((await state()).rules, 2);
  // A, in the corner, moves to the bottom-left one; B closes up into the corner.
  await drag(1300, 110, 300, 750);
  await sleep(600);
  assert.deepEqual(await thumbs(), { corner: true, gap: false, next: false, below: false, left: true },
    'the thumbnail left behind moves up');
  await click(1300, 110); // expand B
  await sleep(600);
  assert.deepEqual(await modes(), ['mini', 'floating'], 'the one left in the corner was B');
  await click(646, 66); // B's Back walks the history it had before the reload
  await sleep(500);
  assert.equal(await run((await frames())[1], () => location.search), '?b');

  // 6. Escape inside B's page closes B only; A's thumbnail stays.
  await click(1000, 400);
  await sleep(200);
  await ff.key(context, '\uE00C');
  await sleep(700);
  assert.deepEqual(await search(), ['?a']);
  assert.deepEqual(await modes(), ['mini']);
  assert.deepEqual(await state(), { rules: 1, workers: 1, saved: ['?a'] });
  assert(await hit(140, 790), "A's thumbnail stays");

  // 7. A fifth tile closes the one used least recently (A, at the back).
  for (const query of ['?c', '?d', '?e', '?f']) await float(query);
  assert.deepEqual(await search(), ['?c', '?d', '?e', '?f']);
  assert.deepEqual(await modes(), ['floating', 'floating', 'floating', 'floating']);
  assert.deepEqual(await state(), { rules: 4, workers: 1, saved: ['?c', '?d', '?e', '?f'] });

  // 8. Closing one leaves the others, and only they come back.
  await click(1410, 34); // C's close button
  await sleep(500);
  assert.deepEqual(await search(), ['?d', '?e', '?f']);
  await reload();
  await sleep(1500);
  assert.deepEqual(await search(), ['?d', '?e', '?f']);
  assert.deepEqual(await modes(), ['floating', 'floating', 'floating']);
  assert.deepEqual(await state(), { rules: 3, workers: 1, saved: ['?d', '?e', '?f'] });
  console.log('PASS tiles coexist → front on click → own history → stacked thumbnails → reload restores all → Esc closes one → cap of 4');
} finally {
  await ff.close();
}
