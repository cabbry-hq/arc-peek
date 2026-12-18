// Chromium half of tab-history.mjs: steps inside a peek (links, #fragment
// jumps, pushState, GET forms) add nothing to the tab's own history. Serve
// dev/ on port 5180 and build first (`pnpm build`).
import { check, launch } from './launch.mjs';

const ctx = await launch(process.argv[2]);
try {
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5180/corners.html');
  await page.evaluate(() => { document.querySelector('a').href = '/tab-history.html'; });
  // Before the peek opens: opening it adds nothing either.
  const start = await page.evaluate(() => history.length);
  const link = await page.locator('a').first().boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.click(link.x + 5, link.y + link.height / 2);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(2000);
  const peeked = () => page.frames().find((f) => f.url().includes('/tab-history.html'));
  check('peek opened', !!peeked());
  const where = () => new URL(peeked().url()).search + new URL(peeked().url()).hash;
  const step = async (label, fn, expected, wait = 1000) => {
    await peeked().evaluate(fn);
    await page.waitForTimeout(wait);
    check(label, where() === expected, where());
  };
  await step('link followed', () => document.getElementById('next').click(), '?page=2');
  await step('fragment jump', () => document.getElementById('jump').click(), '?page=2#far', 400);
  await step('pushState', () => document.getElementById('spa').click(), '?route=spa', 400);
  await step('GET form', () => document.getElementById('search').requestSubmit(), '?q=arc');
  const loadedAt = await peeked().evaluate(() => loadedAt);
  await step('a link the page routes itself', () => document.getElementById('routed').click(), '?routed=1');
  const routed = await peeked().evaluate(() => ({ errors: interceptErrors, loadedAt, routed: document.body.dataset.routed }));
  check('the page’s intercept() ran, without a reload', routed.errors.length === 0 && routed.loadedAt === loadedAt && routed.routed === '1', JSON.stringify(routed));
  await step('the page’s own history.back() walks the peek', () => document.getElementById('back').click(), '?q=arc');
  check('and leaves the host page where it was', page.url().endsWith('/corners.html'), page.url());
  const end = await page.evaluate(() => history.length);
  check('nothing added to the tab’s history', end === start, start, '->', end);
  // A modal kept as a history entry of the page's own (same URL) closes on Back.
  const modal = () => peeked().evaluate(() => !document.getElementById('dialog').hidden);
  await peeked().evaluate(() => document.getElementById('modal').click());
  await page.waitForTimeout(300);
  check('the page’s modal opened', await modal());
  await peeked().evaluate(() => document.getElementById('close').click());
  await page.waitForTimeout(800);
  check('its history.back() closed it, on the same page', !(await modal()) && where() === '?q=arc', where());
  check('and the host page stayed', page.url().endsWith('/corners.html'), page.url());
  // A modal over a modal: two steps of the page's own, each closed natively
  // (popstate, no reload, nothing typed lost).
  const depth = () => peeked().evaluate(() => Number(document.getElementById('dialog').dataset.depth ?? 0));
  const loaded = await peeked().evaluate(() => loadedAt);
  await peeked().evaluate(() => { document.getElementById('modal').click(); document.getElementById('modal').click(); });
  await page.waitForTimeout(300);
  check('two modals open', await depth() === 2 && await modal());
  for (const left of [1, 0]) {
    await peeked().evaluate(() => document.getElementById('close').click());
    await page.waitForTimeout(800);
    check(`Back leaves ${left} open`, await depth() === left && (await modal()) === (left > 0), await depth());
  }
  check('without a reload', await peeked().evaluate(() => loadedAt) === loaded);
  // Again, but a frame of the host page adds a step of its own meanwhile:
  // Back mustn't undo that step. The peek's page loads again instead.
  await peeked().evaluate(() => document.getElementById('modal').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => new Promise((done) => {
    const frame = Object.assign(document.createElement('iframe'), { id: 'host-frame', src: '/test-page.html' });
    frame.onload = () => { frame.contentWindow.history.pushState(null, '', '?pushed'); done(); };
    document.body.append(frame);
  }));
  await peeked().evaluate(() => document.getElementById('close').click());
  await page.waitForTimeout(1200);
  const hostFrame = await page.evaluate(() => document.getElementById('host-frame').contentWindow.location.search);
  check('a host frame’s own step survives the peek’s Back', hostFrame === '?pushed', hostFrame);
  check('and the modal closed', !(await modal()) && where() === '?q=arc', where());
  // A #fragment jump, then Back: the same document, scrolled back, what
  // the user typed kept.
  await peeked().evaluate(() => { scrollTo(0, 0); document.querySelector('#search input').value = 'typed'; });
  const before = await peeked().evaluate(() => loadedAt);
  await step('a fragment jump', () => document.getElementById('jump').click(), '?q=arc#far', 400);
  check('scrolled to it', await peeked().evaluate(() => scrollY > 100));
  await step('Back from the fragment', () => document.getElementById('back').click(), '?q=arc', 600);
  const after = await peeked().evaluate(() => ({ loadedAt, y: scrollY, typed: document.querySelector('#search input').value }));
  check('the same document, scrolled back, typing kept', after.loadedAt === before && after.y === 0 && after.typed === 'typed', JSON.stringify(after));
  // A lightbox with its own address (pushState to #photo3), on a page
  // scrolled down with a state of its own: Back closes it through popstate,
  // brings that state back and leaves the scroll alone.
  await peeked().evaluate(() => { history.replaceState({ route: 'inbox' }, ''); scrollTo(0, 120); });
  const counted = await peeked().evaluate(() => popstates);
  await step('a photo opens', () => document.getElementById('photo').click(), '?q=arc#photo3', 400);
  await peeked().evaluate(() => scrollTo(0, 120));
  await step('Back from the photo', () => document.getElementById('back').click(), '?q=arc', 600);
  const photo = await peeked().evaluate(() => ({
    open: !document.getElementById('lightbox').hidden, popstates, route: history.state?.route, y: scrollY, loadedAt,
  }));
  check('closed through popstate, its state back, scroll kept, no reload',
    !photo.open && photo.popstates > counted && photo.route === 'inbox' && photo.y === 120 && photo.loadedAt === before,
    JSON.stringify(photo));
  // Photo 3, then photo 4, the page reading its state after each: Back
  // shows photo 3, with its state in the popstate event itself; Back again
  // closes it, with the page's state from before.
  await step('photo 3', () => document.getElementById('photo').click(), '?q=arc#photo3', 300);
  await step('photo 4', () => document.getElementById('photo').click(), '?q=arc#photo4', 300);
  await step('Back to photo 3', () => document.getElementById('back').click(), '?q=arc#photo3', 600);
  const three = await peeked().evaluate(() => ({ shown: document.getElementById('lightbox').dataset.photo, popped: poppedState, state: history.state }));
  check('photo 3 shows, its state in the event and in history.state',
    three.shown === '3' && three.popped?.photo === 3 && three.state?.photo === 3, JSON.stringify(three));
  await step('Back again', () => document.getElementById('back').click(), '?q=arc', 600);
  const closed = await peeked().evaluate(() => ({ open: !document.getElementById('lightbox').hidden, popped: poppedState, state: history.state }));
  check('closed, the page’s own state back in the event',
    !closed.open && closed.popped?.route === 'inbox' && closed.state?.route === 'inbox', JSON.stringify(closed));
  // The host page itself adds a step (a single-page app's route) while the
  // modal is up: Back closes the modal with a reload that leaves its state
  // behind, and the host's route stays.
  await peeked().evaluate(() => document.getElementById('modal').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => history.pushState(null, '', '?inbox'));
  await page.waitForTimeout(300);
  await peeked().evaluate(() => document.getElementById('close').click());
  await page.waitForTimeout(1500);
  check('after a host route, Back still closes the modal', !(await modal()) && where() === '?q=arc', where());
  check('and the host keeps its route', page.url().endsWith('/corners.html?inbox'), page.url());
} finally {
  await ctx.close();
}
