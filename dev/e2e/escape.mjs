// Escape in a peek closes one layer at a time: the page's open dialog first,
// then the peek; twice quickly always closes it. Serve dev/ on port 5180.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
const ESC = '';
try {
  const [{ context }] = await ff.tree();
  const page = (fn, ...a) => ff.evaluate(context, fn, ...a);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const frame = async () => (await ff.tree(context))[0].children[0]?.context;
  const inside = async (fn) => ff.evaluate(await frame(), fn);
  const escape = async (wait = 700) => {
    await ff.key(context, ESC);
    await sleep(wait);
  };
  const openPeek = async () => {
    await ff.click(context, 55, 30, { shift: true });
    await sleep(1400);
    assert(await locked(), 'peek opened');
  };

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page(() => { document.querySelector('a').href = '/escape-layers.html'; });
  await sleep(300);

  // An open dialog takes the first Escape; the next one closes the peek.
  await openPeek();
  await inside(() => { document.getElementById('native').showModal(); document.getElementById('native').focus(); });
  await escape();
  assert(await locked(), 'the page’s dialog took Escape; the peek stays');
  assert.equal(await inside(() => document.getElementById('native').open), false, 'and the dialog closed');
  await escape();
  assert(!(await locked()), 'with nothing open, Escape closes the peek');

  // An overlay that ignores Escape keeps the peek open on single presses...
  await openPeek();
  await inside(() => { document.getElementById('sticky').style.display = 'block'; document.body.focus(); });
  await escape();
  await escape();
  assert(await locked(), 'single presses leave it to the page');
  // ...but twice quickly always closes.
  await ff.key(context, ESC);
  await sleep(120);
  await escape();
  assert(!(await locked()), 'a double press always closes the peek');

  console.log('PASS Escape: page layer first, then the peek; double press always closes');
} finally {
  await ff.close();
}
