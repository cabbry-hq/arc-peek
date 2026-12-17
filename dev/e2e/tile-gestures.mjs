// Tile gestures, in Firefox. Serve dev/ on port 5180 as for floating.mjs.
// A tile can hang past the viewport's edges; double-clicking a resize border
// (tile or sheet) shrinks it to the thumbnail; double-clicking the compact strip brings the
// full title bar back, and double-clicking the full bar's empty space compacts it.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
const KEY = { end: '', up: '', enter: '' };
try {
  const [{ context }] = await ff.tree();
  const page = (fn, ...a) => ff.evaluate(context, fn, ...a);
  const click = (x, y) => ff.click(context, x, y);
  const key = async (...values) => {
    for (const value of values) await ff.key(context, value);
    await sleep(120);
  };
  const move = (x, y) => ({ type: 'pointerMove', x, y });
  const mouse = (...actions) => ff.bidi('input.performActions', {
    context,
    actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }],
  });
  const down = { type: 'pointerDown', button: 0 };
  const up = { type: 'pointerUp', button: 0 };
  const drag = (x, y, endX, endY) => mouse(move(x, y), down, { ...move(endX, endY), duration: 200 }, up);
  const dblclick = (x, y) => mouse(move(x, y), down, up, down, up);
  const hit = (x, y) => page((x, y) => document.elementFromPoint(x, y)?.localName === 'arc-peek-view', x, y);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const frame = async () => (await ff.tree(context))[0].children[0]?.context;
  const inside = async (fn) => ff.evaluate(await frame(), fn);
  const openPeek = async () => {
    await ff.click(context, 55, 30, { shift: true });
    await sleep(1400);
    assert(await locked(), 'peek opened');
  };

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page(() => { document.querySelector('a').href = '/test-page.html'; });
  await sleep(300);

  // Float: 760px wide at the top right (x 664..1424).
  await openPeek();
  await click(1274, 45); // sheet minimize
  await sleep(700);
  assert(!(await locked()), 'floating');

  // Past the right edge: the tile keeps going instead of stopping at it.
  await drag(800, 34, 1400, 34);
  await sleep(300);
  assert(await hit(1300, 300), 'the tile now starts near x 1264');
  assert(!(await hit(1240, 300)), 'and hangs past the right edge');
  // Never above the top: the bar stays reachable.
  await drag(1360, 34, 1360, 0);
  await sleep(300);
  assert(await hit(1360, 20), 'the bar still in view at the top');

  // Double-clicking a resize border (here the bottom one) shrinks it to the
  // thumbnail, in the nearest corner.
  await dblclick(1300, 651);
  await sleep(800);
  assert(!(await hit(1300, 500)), 'no longer full size');
  assert(await hit(1380, 60), 'thumbnail in the top right corner');
  await click(1380, 60); // restore
  await sleep(700);
  assert(await hit(1300, 300), 'restored');
  await key('');
  await sleep(300);

  // From the sheet too: double-click its left border.
  await openPeek();
  await dblclick(82, 450); // the sheet's page starts at x 86
  await sleep(900);
  assert(!(await locked()), 'the sheet left for the thumbnail');
  assert(!(await hit(720, 450)), 'no longer full size');
  assert(await hit(1380, 60), 'thumbnail in the top right corner');
  await click(1380, 60);
  await sleep(700);
  await key('\uE00C');
  await sleep(300);

  // Compact strip: double-click brings the full title bar back, no menu.
  await openPeek();
  const fullHeight = await inside(() => innerHeight);
  await click(977, 45); // ⋯
  await key(KEY.end, KEY.up, KEY.up, KEY.enter); // Compact title bar
  await sleep(500);
  assert.equal(await inside(() => innerHeight), fullHeight + 22, 'compact');
  await dblclick(720, 34);
  await sleep(600);
  assert.equal(await inside(() => innerHeight), fullHeight, 'double-click restored the full bar');
  assert(await locked(), 'and the peek is still open');

  // And back: a double-click on the full bar's empty space makes it compact.
  await dblclick(300, 45); // between Forward and the address
  await sleep(600);
  assert.equal(await inside(() => innerHeight), fullHeight + 22, 'double-click on the full bar compacted it');
  assert(await locked(), 'the peek is still open');

  console.log('PASS tile past the edges, never above the top; double-click a border → thumbnail; double-click strip → full bar and full bar → strip');
} finally {
  await ff.close();
}
