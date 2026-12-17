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
  const timeOrigin = await inside(() => performance.timeOrigin);

  await click(1394, 237); // fourth side button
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
  await click(80, 300);
  assert.equal(await page(() => document.activeElement.localName), 'input');
  await escape();
  assert(await hit(1044, 34), 'host Escape left the tile open');

  await drag(1044, 34, 790, 135);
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
  await sleep(600);
  assert(await hit(790, 135), 'hover restores the dragged position');
  await mouse(move(255, 580));
  await sleep(800);
  await mini();
  await mouse(move(129, 141));
  await sleep(600);
  await click(685, 226); // inside the live iframe
  await mouse(move(255, 580));
  await sleep(800);
  assert(await hit(790, 135), 'click pins the tile');

  await click(457, 135); // toolbar minimize
  await sleep(500);
  assert(await hit(1300, 125), 'toolbar minimize snaps from the full window centre');
  await drag(1300, 125, 1270, 810);
  await sleep(500);
  assert(await hit(1300, 800), 'thumbnail dragged to bottom right');
  assert(!(await hit(1300, 125)));
  await click(1300, 800);
  await sleep(500);
  assert(await hit(790, 135));
  await click(428, 135); // back to sheet
  await sleep(500);
  assert(await locked());
  assert.equal(await inside(() => performance.timeOrigin), timeOrigin, 'same document after round trip');
  await escape();
  await sleep(300);
  assert(!(await locked()));
  assert.equal((await ff.tree(context))[0].children.length, 0);
  console.log('PASS sheet → tile → min-preview → hover → pin → sheet → close');
} finally {
  await ff.close();
}
