// The tour in Firefox: the same gestures as tour.mjs, made where the tour points.
// Peeks the tour's own Wikipedia link, so it needs the network.
import { setTimeout as sleep } from 'node:timers/promises';
import { check } from './launch.mjs';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  await sleep(1500);
  check('a temporary add-on opens no tour', (await ff.tree()).length === 1);
  await ff.openExtensionPage('/tour.html');
  await ff.classic('POST', '/window/rect', { width: 1440, height: 1000 });
  const title = () => ff.run(async () => document.querySelector('.spotlight [role=status] p')?.textContent ?? document.querySelector('h1').textContent);
  const target = () => ff.run(async () => {
    const r = document.querySelector('.target').getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  const act = async (...presses) => {
    await sleep(1000);
    const { x, y } = await target();
    const actions = [{ type: 'pointerMove', duration: 0, x, y }];
    for (const ms of presses) actions.push({ type: 'pointerDown', button: 0 }, { type: 'pause', duration: ms }, { type: 'pointerUp', button: 0 });
    await ff.classic('POST', '/actions', { actions: [{ type: 'pointer', id: 'mouse', parameters: { pointerType: 'mouse' }, actions }] });
  };
  const expect = async (label, text) => {
    let now;
    for (let i = 0; i < 40 && (now = await title()) !== text; i++) await sleep(100);
    check(label, now === text, now);
  };
  await expect('starts on the hold', 'Press and hold the link');
  await act(800);
  await expect('the peek opened', 'Double-click the title bar');
  await act(0, 0);
  await expect('the bar is a strip', 'Click the strip');
  await act(0);
  await expect('its menu opened', 'Choose “Show title bar”');
  await act(0);
  await expect('the bar is back', 'Double-click the border');
  await act(0, 0);
  await expect('a thumbnail', 'Click the thumbnail');
  await act(0);
  await expect('floating', 'Close the peek');
  await act(0);
  await expect('the end', 'That’s the tour');
} finally {
  await ff.close();
}
