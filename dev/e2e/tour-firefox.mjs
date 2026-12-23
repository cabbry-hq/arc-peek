// The tour in Firefox: every step done at the lit spot, to the end.
// Peeks the tour's own Wikipedia link, so it needs the network.
import { setTimeout as sleep } from 'node:timers/promises';
import { check } from './launch.mjs';
import { launchFirefox } from './gecko.mjs';
import { readTour, STEPS } from './tour-page.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  await sleep(1500);
  check('a temporary add-on opens no tour', (await ff.tree()).length === 1);
  await ff.openExtensionPage('/tour.html');
  await ff.classic('POST', '/window/rect', { width: 1440, height: 1000 });
  const state = () => ff.run(readTour);
  const press = async (at, ms = 0, times = 1, drag = 0) => {
    await sleep(900);
    const { x, y } = at(await state());
    const actions = [{ type: 'pointerMove', duration: 0, x: Math.round(x), y: Math.round(y) }];
    for (let i = 0; i < times; i++) actions.push({ type: 'pointerDown', button: 0 }, { type: 'pause', duration: ms }, ...(drag ? [{ type: 'pointerMove', duration: 200, x: Math.round(x) - drag, y: Math.round(y) + 20 }] : []), { type: 'pointerUp', button: 0 });
    await ff.classic('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  };
  const expect = async ([title, peek]) => {
    let now;
    for (let i = 0; i < 40; i++) {
      now = await state();
      if (now.title === title && now.peek === peek) break;
      await sleep(100);
    }
    check(title, now.title === title && now.peek === peek, now.title, now.peek);
  };
  for (const step of STEPS) {
    await expect(step);
    const [title, , how] = step;
    if (how) await press((now) => now.target, how === 'link' ? 800 : 0, how === 2 ? 2 : 1, how === 'drag' ? 60 : 0);
    else await press((now) => now.buttons[title === STEPS.at(-1)[0] ? 'Finish' : 'Next']);
  }
  await expect(['That’s the tour', 'floating']);
} finally {
  await ff.close();
}
