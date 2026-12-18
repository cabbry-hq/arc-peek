// The peek's ⋯ menu and the compact title bar, in Firefox. Serve dev/ on port
// 5180 as for floating.mjs. Options: --dark (a dark page behind the peek, so
// the frame turns dark) and --shots=<dir> (screenshots of each state).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const args = process.argv.slice(2);
const extDir = args.find((a) => !a.startsWith('--')) ?? '.output/firefox-mv3';
const dark = args.includes('--dark');
const shots = args.find((a) => a.startsWith('--shots='))?.slice('--shots='.length);
if (shots) mkdirSync(shots, { recursive: true });

const KEY = { escape: '', enter: '', tab: '', up: '', down: '', end: '' };
const ff = await launchFirefox(extDir);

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
  const drag = (x, y, endX, endY) => mouse(
    move(x, y), { type: 'pointerDown', button: 0 },
    { ...move(endX, endY), duration: 200 }, { type: 'pointerUp', button: 0 },
  );
  const hit = (x, y) => page((x, y) => document.elementFromPoint(x, y)?.localName === 'arc-peek-view', x, y);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const frame = async () => (await ff.tree(context))[0].children[0]?.context;
  const inside = async (fn) => ff.evaluate(await frame(), fn);
  const shot = async (name) => {
    if (!shots) return;
    await sleep(350);
    await ff.screenshot(context, join(shots, `${name}-${dark ? 'dark' : 'light'}.png`));
  };
  const openPeek = async () => {
    await ff.click(context, 55, 30, { shift: true });
    await sleep(1200);
    assert(await locked(), 'peek opened');
  };

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page((dark) => {
    document.querySelector('a').href = '/test-page.html';
    if (dark) document.documentElement.style.cssText = 'background:#16171a;color-scheme:dark';
  }, dark);
  await sleep(300);

  // ---- Sheet: the bar, the menu, the keyboard ----------------------------
  await openPeek();
  await inside(() => {
    history.pushState({}, '', '?one');
    history.pushState({}, '', '?two');
  });
  await sleep(300);
  await mouse(move(700, 500));
  await shot('bar-sheet');

  await click(977, 45); // ⋯ at the address pill's right end
  await mouse(move(880, 81)); // rest on Back (Forward is disabled at the newest entry)
  await shot('menu-sheet');
  // The pointer's item has focus, as with the keyboard: Enter runs it.
  await key(KEY.enter);
  await sleep(300);
  assert.equal(await inside(() => location.search), '?one', 'Back from the menu');

  // Escape closes only the menu, and focus is back on ⋯: Enter reopens it
  // from the keyboard with the first item (Back) focused.
  await click(977, 45);
  await key(KEY.escape);
  assert(await locked(), 'Escape in the menu left the peek open');
  await key(KEY.enter, KEY.down, KEY.enter); // reopen, Forward
  await sleep(300);
  assert.equal(await inside(() => location.search), '?two', 'Forward from the keyboard');

  // A click outside closes the menu, not the peek; the next one closes the peek.
  await click(977, 45);
  await click(40, 450);
  await sleep(200);
  assert(await locked(), 'a click outside the menu kept the peek');
  await click(40, 450);
  await sleep(300);
  assert(!(await locked()), 'backdrop closes the peek once the menu is shut');

  // Tab closes the menu, so the next Escape closes the peek.
  await openPeek();
  await click(977, 45);
  await key(KEY.tab, KEY.escape);
  await sleep(300);
  assert(!(await locked()), 'Tab closed the menu');

  // ---- Compact title bar ---------------------------------------------------
  await openPeek();
  const fullHeight = await inside(() => innerHeight);
  const timeOrigin = await inside(() => performance.timeOrigin);
  await click(977, 45);
  await key(KEY.end, KEY.up, KEY.up, KEY.enter); // Close, Settings, Compact title bar
  await sleep(500);
  assert.equal(await inside(() => innerHeight), fullHeight + 22, 'the page grows into the bar');
  assert.equal(await inside(() => performance.timeOrigin), timeOrigin, 'the frame kept its document');
  await mouse(move(720, 34)); // the strip's dots
  await shot('compact-sheet-hover');
  await click(720, 34);
  await sleep(300); // a single click waits out a possible double-click
  await shot('compact-sheet-menu');
  await key(KEY.escape);
  assert(await locked(), 'Escape closed the strip menu only');
  await key(KEY.escape);
  await sleep(300);
  assert(!(await locked()));

  // Remembered for the next peek.
  await openPeek();
  assert.equal(await inside(() => innerHeight), fullHeight + 22, 'compact bar persisted');

  // ---- Floating tile with the compact strip -------------------------------
  await click(720, 34);
  await sleep(250);
  await click(720, 231); // Float in a corner, with the mouse this time
  await sleep(700);
  assert(!(await locked()), 'floating');
  assert(await hit(1044, 23), 'the strip sits 14px above the tile');
  assert(!(await hit(1044, 8)));
  await mouse(move(1044, 23));
  await shot('compact-tile-hover');

  await drag(800, 23, 600, 223); // the whole strip drags
  await sleep(200);
  assert(await hit(470, 400), 'dragged by the strip');
  assert(!(await hit(1300, 100)));
  // Smaller, to show the menu in a small tile.
  await drag(1226, 844, 786, 552);
  await sleep(300);
  assert.equal(await inside(() => innerWidth), 320);
  await click(624, 223); // press and release on the strip opens the menu
  await sleep(300);
  await mouse(move(624, 300));
  await shot('menu-tile-small-compact');
  await key(KEY.escape);
  assert(await hit(624, 400), 'Escape closed the menu, not the tile');

  // Show title bar again: the tile's page keeps its box, the bar grows above it.
  const tileOrigin = await inside(() => performance.timeOrigin);
  await click(624, 223);
  await sleep(300);
  await key(KEY.end, KEY.up, KEY.up, KEY.enter);
  await sleep(500);
  assert.equal(await inside(() => performance.timeOrigin), tileOrigin);
  assert(await hit(624, 200), 'the full bar is back above the tile');
  await click(681, 212); // ⋯ beside the window controls in a narrow tile
  await shot('menu-tile-small');
  await key(KEY.end, KEY.enter); // Close peek
  await sleep(300);
  assert(!(await hit(624, 400)), 'Close peek from the menu');
  console.log(`PASS menu keyboard, Escape and outside click, compact bar toggles, persists and drags (${dark ? 'dark' : 'light'})`);
} finally {
  await ff.close();
}
