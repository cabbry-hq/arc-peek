// Steps inside a peek stay out of the tab's own history: links, #fragment
// jumps, GET forms and pushState all replace the frame's entry, and the peek's
// own Back and Forward still walk them. Serve dev/ on port 5180.
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  const [{ context }] = await ff.tree();
  const page = (fn, ...a) => ff.evaluate(context, fn, ...a);
  const locked = () => page(() => document.documentElement.style.overflow === 'hidden');
  const frame = async () => (await ff.tree(context))[0].children[0]?.context;
  const inside = async (fn) => ff.evaluate(await frame(), fn);
  const where = () => inside(() => location.search + location.hash);
  const tabLength = () => page(() => history.length);

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, 'http://127.0.0.1:5180/corners.html');
  await page(() => { document.querySelector('a').href = '/tab-history.html'; });
  await sleep(300);
  const start = await tabLength();
  await ff.click(context, 55, 30, { shift: true });
  await sleep(1400);
  assert(await locked(), 'peek opened');
  const navigationApi = await inside(() => 'navigation' in window);

  await inside(() => document.getElementById('next').click());
  await sleep(900);
  assert.equal(await where(), '?page=2', 'link followed');
  await inside(() => document.getElementById('jump').click());
  await sleep(400);
  assert.equal(await where(), '?page=2#far', 'fragment jump');
  await inside(() => document.getElementById('spa').click());
  await sleep(400);
  assert.equal(await where(), '?route=spa', 'pushState');
  await inside(() => document.getElementById('search').requestSubmit());
  await sleep(900);
  assert.equal(await where(), '?q=arc', 'GET form');
  const loadedAt = await inside(() => loadedAt);
  await inside(() => document.getElementById('routed').click());
  await sleep(900);
  assert.equal(await where(), '?routed=1', 'a link the page routes itself');
  assert.deepEqual(
    await inside(() => ({ errors: interceptErrors, loadedAt, routed: document.body.dataset.routed })),
    { errors: [], loadedAt, routed: '1' },
    'the page’s intercept() ran, without a reload',
  );
  await inside(() => document.getElementById('back').click());
  await sleep(900);
  assert.equal(await where(), '?q=arc', 'the page’s own history.back() walks the peek');
  assert(await page(() => location.pathname === '/corners.html'), 'and leaves the host page where it was');
  await inside(() => history.forward());
  await sleep(900);
  assert.equal(await where(), '?routed=1', 'history.forward() too');
  assert.equal(await tabLength(), start, 'nothing added to the tab’s history');

  // The peek's own Back and Forward still walk every step.
  const back = async (expected) => {
    await ff.click(context, 102, 45);
    await sleep(900);
    assert.equal(await where(), expected);
  };
  await back('?q=arc');
  await back('?route=spa');
  await back('?page=2#far');
  await back('?page=2');
  await back('');
  await ff.click(context, 134, 45); // Forward
  await sleep(900);
  assert.equal(await where(), '?page=2');
  assert.equal(await tabLength(), start, 'nor by walking back and forward');

  // A modal kept as a history entry of the page's own (same URL) closes on Back.
  const modal = () => inside(() => !document.getElementById('dialog').hidden);
  await inside(() => document.getElementById('modal').click());
  await sleep(300);
  assert(await modal(), 'the page’s modal opened');
  await inside(() => document.getElementById('close').click());
  await sleep(900);
  assert(!(await modal()), 'its history.back() closed it');
  assert.equal(await where(), '?page=2', 'on the same page');
  assert(await page(() => location.pathname === '/corners.html'), 'and the host page stayed');

  // A lightbox with its own address (pushState to #photo3) on a scrolled page
  // with a state of its own: Back closes it through popstate, brings the
  // state back and leaves the scroll alone, without a reload.
  const loaded = await inside(() => { history.replaceState({ route: 'inbox' }, ''); scrollTo(0, 120); return performance.timeOrigin; });
  await inside(() => document.getElementById('photo').click());
  await sleep(400);
  assert.equal(await where(), '?page=2#photo3', 'the photo opened');
  await inside(() => document.getElementById('back').click());
  await sleep(900);
  const photo = await inside(() => ({
    open: !document.getElementById('lightbox').hidden, route: history.state?.route, y: scrollY, loaded: performance.timeOrigin,
  }));
  assert.deepEqual(photo, { open: false, route: 'inbox', y: 120, loaded }, 'Back closed the photo in place');
  assert.equal(await where(), '?page=2');

  // Photo 3, then 4: Back shows 3, its state in the popstate event itself.
  for (const n of [3, 4]) {
    await inside(() => document.getElementById('photo').click());
    await sleep(300);
    assert.equal(await where(), `?page=2#photo${n}`);
  }
  await inside(() => document.getElementById('back').click());
  await sleep(900);
  assert.deepEqual(
    await inside(() => ({ shown: document.getElementById('lightbox').dataset.photo, popped: poppedState?.photo, state: history.state?.photo })),
    { shown: '3', popped: 3, state: 3 }, 'Back to photo 3, with its state in the event',
  );
  await inside(() => document.getElementById('back').click());
  await sleep(900);
  assert.deepEqual(
    await inside(() => ({ open: !document.getElementById('lightbox').hidden, popped: poppedState?.route })),
    { open: false, popped: 'inbox' }, 'Back again closes it, the page’s state in the event',
  );

  console.log(`PASS links, fragments, pushState and GET forms stay out of the tab's history (Navigation API: ${navigationApi})`);
} finally {
  await ff.close();
}
