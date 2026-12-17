// Local Firefox fixture. Serve dev/ on port 5180 as for floating.mjs.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  const [{ context }] = await ff.tree();
  const page = (fn) => ff.evaluate(context, fn);
  const click = (x, y) => ff.click(context, x, y);
  const reload = () => ff.bidi('browsingContext.reload', { context, wait: 'complete' });
  const check = async (search, mini = false) => {
    await sleep(650);
    const { children } = (await ff.tree(context))[0];
    assert.equal(children.length, 1);
    assert.equal(new URL(children[0].url).search, search);
    assert.equal(await page(() => document.documentElement.style.overflow), '');
    assert.equal(await page(() => document.elementFromPoint(850, 320)?.localName === 'arc-peek-view'), !mini);
    assert.equal(await page(() => document.elementFromPoint(1300, 100)?.localName), 'arc-peek-view');
    return children[0].context;
  };

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page(() => { document.querySelector('a').href = '/test-page.html?one'; });
  await sleep(300);
  await ff.click(context, 55, 30, { shift: true });
  await sleep(1000);
  await click(1274, 45);
  const frame = await check('?one');
  await ff.evaluate(frame, () => history.pushState({}, '', '?two'));
  await sleep(300);
  await reload();
  await check('?two');
  await click(678, 34); // Back in the restored tile
  await check('?one');
  await page(() => { document.querySelector('a').href = '/test-page.html?host'; });
  await click(55, 30);
  await check('?one');
  assert.equal(await page(() => location.search), '?host');
  await ff.bidi('browsingContext.traverseHistory', { context, delta: -1 });
  await check('?one'); // a cached host must not bring back a second tile
  assert.equal(await page(() => location.pathname), '/corners.html');
  await click(708, 34); // Forward still works on the restored host
  await check('?two');
  await click(1348, 34); // shrink
  await sleep(500);
  await reload();
  await reload();
  await check('?two', true);
  await click(1300, 100);
  await check('?two');
  await click(1379, 34); // return to sheet
  await sleep(500);
  await reload();
  await sleep(600);
  assert.equal((await ff.tree(context))[0].children.length, 0);
  console.log('PASS floating and mini restore, history across documents, modal excluded');
} finally {
  await ff.close();
}
