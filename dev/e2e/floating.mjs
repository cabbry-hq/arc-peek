// Local fixture only. Run with the Firefox build and dev/ served on port 5180.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3', {
  prefs: { 'ui.prefersReducedMotion': process.argv.includes('--reduced') ? 1 : 0 },
});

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
  // Hit testing works through the closed shadow boundary without a test API.
  const hit = (x, y) => page((x, y) => document.elementFromPoint(x, y)?.localName === 'arc-peek-view', x, y);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const escape = () => ff.key(context, '\uE00C');

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page(() => {
    document.querySelector('a').href = '/test-page.html';
    document.body.style.height = '2000px';
    document.body.insertAdjacentHTML('beforeend', '<input style="position:fixed;top:280px;left:40px;height:40px">');
  });
  await sleep(300);
  await ff.click(context, 55, 30, { shift: true });
  await sleep(1000);
  assert(await locked());
  const frame = (await ff.tree(context))[0].children[0].context;
  const inside = (fn) => ff.evaluate(frame, fn);
  const host = await page(() => {
    history.pushState({}, '', '#host');
    return location.href;
  });
  await click(102, 45); // disabled Back must never traverse the host
  assert.equal(await page(() => location.href), host);
  await inside(() => {
    history.pushState({}, '', '?one');
    history.pushState({}, '', '?two');
  });
  await sleep(300);
  await click(102, 45);
  await sleep(300);
  assert.equal(await inside(() => location.search), '?one');
  await click(134, 45);
  await sleep(300);
  assert.equal(await inside(() => location.search), '?two');
  await page(() => history.pushState({}, '', '#later'));
  await click(102, 45); // use the stored URL without rewinding the host SPA
  await sleep(300);
  assert.equal(await page(() => location.hash), '#later');
  assert.equal(await inside(() => location.search), '?one');
  await click(134, 45);
  await sleep(350);
  assert.equal(await inside(() => location.search), '?two');
  const beforeReload = await inside(() => performance.timeOrigin);
  await click(464, 45); // Reload, at the address pill's left end
  await sleep(800);
  const sheetReload = await inside(() => performance.timeOrigin);
  assert.notEqual(sheetReload, beforeReload);
  assert.equal(await inside(() => location.search), '?two');
  assert.equal(await page(() => location.hash), '#later');

  await click(1274, 45); // sheet minimize
  await sleep(500);
  assert(!(await locked()));
  assert(await hit(1044, 34));
  await ff.key(context, '\uE012'); // Left on the focused grip
  assert(!(await hit(1423, 100)));
  await ff.key(context, '\uE014'); // Right
  assert(await hit(1423, 100));
  await ff.key(context, '\uE007'); // Enter on grip minimizes
  await sleep(500);
  assert(!(await hit(1044, 34)));
  await ff.key(context, '\uE007'); // Enter on thumbnail restores
  await sleep(500);
  assert(await hit(1044, 34));
  // The upper-right thumbnail lands under the button that shrank it. Resting
  // on it, or leaving and coming back, never expands it: only a click does.
  await click(1348, 34);
  await mouse(move(1348, 34), ...Array.from({ length: 15 }, (_, i) => ({ ...move(1348 + i % 2, 34), duration: 100 })));
  await mouse(move(900, 200), move(1348, 34));
  await sleep(700);
  assert(!(await hit(1044, 34)), 'hovering the thumbnail does not expand it');
  await click(1348, 34);
  await sleep(500);
  assert(await hit(1044, 34), 'a click expands the thumbnail');
  await click(80, 300);
  assert.equal(await page(() => document.activeElement.localName), 'input');
  await escape();
  assert(await hit(1044, 34), 'host Escape left the tile open');

  await drag(1425, 665, 985, 665);
  assert.equal(await inside(() => innerWidth), 320);
  await click(743, 34); // URL hidden at minimum width, Reload moves beside Forward
  await sleep(800);
  const timeOrigin = await inside(() => performance.timeOrigin);
  assert.notEqual(timeOrigin, sheetReload);
  assert.equal(await inside(() => location.search), '?two');
  await drag(985, 665, 1425, 665);
  assert.equal(await inside(() => innerWidth), 760);

  await drag(800, 34, 546, 135);
  assert(!(await hit(1044, 34)));
  assert(await hit(790, 135));
  await drag(1171, 765, 1071, 685);
  assert.equal(await inside(() => innerWidth), 660, 'ordinary resize reflows the live page');
  await drag(1071, 685, 631, 384); // pull past minimum, release in upper left
  await sleep(500);
  const mini = async () => {
    assert(await hit(130, 140));
    assert(!(await hit(790, 135)));
    assert(!(await locked()));
    assert.equal(await inside(() => innerWidth), 660, 'thumbnail scales the original viewport');
  };
  await mini();
  await mouse(move(130, 140));
  await sleep(700);
  await mini();
  // The expanding click is the thumbnail's own: neither page sees it.
  // Events from the peek's shadow root reach the host window aimed at the
  // peek element itself; only something else being the target is a leak.
  const count = () => {
    window.clicks = 0;
    const tally = (e) => e.target.localName !== 'arc-peek-view' && window.clicks++;
    addEventListener('pointerdown', tally, true);
    addEventListener('click', tally, true);
  };
  await page(count);
  await inside(count);
  await click(130, 140);
  await sleep(500);
  assert.equal(await page(() => window.clicks), 0, 'the host page never sees the expanding click');
  assert.equal(await inside(() => window.clicks), 0, 'the peeked page never sees the expanding click');
  assert(await hit(790, 135), 'the tile expands back where it was');
  assert(!(await hit(130, 140)));

  await drag(540, 135, 150, 135); // by the bar, into the left half, so it shrinks to the left
  await click(603, 135); // toolbar minimize
  await sleep(500);
  assert(await hit(130, 125), 'toolbar minimize snaps from the full window centre');
  await drag(130, 125, 1270, 810);
  await sleep(500);
  assert(await hit(1300, 800), 'thumbnail dragged to bottom right');
  assert(!(await hit(130, 125)));
  await click(1300, 800);
  await sleep(500);
  assert(await hit(1100, 420));
  await click(1377, 334); // maximize to sheet
  await sleep(500);
  assert(await locked());
  assert.equal(await inside(() => performance.timeOrigin), timeOrigin, 'same document after round trip');
  await escape();
  await sleep(300);
  assert(!(await locked()));
  assert.equal((await ff.tree(context))[0].children.length, 0);
  console.log('PASS sheet → tile → min-preview → click expands in place → sheet → close');
} finally {
  await ff.close();
}
