// The tour off its straight path, in Chromium: done by hand, with other settings, no
// network, left half-way. Each scenario has a browser of its own, four at a time.
import { check, launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
import { readTour, STEPS } from './tour-page.mjs';

const [extDir, only] = process.argv.slice(2);
const WIKI = 'https://en.wikipedia.org/**';

const scenarios = {
  // The features the tour talks about, used on the peek itself: it follows.
  async 'by hand'(t) {
    await t.open({});
    await t.expect('Look inside a link');
    const { target } = await t.settled();
    await t.page.mouse.click(target.x, target.y);
    await t.page.waitForTimeout(300);
    t.check('a plain click stays on the tour', (await t.state()).title === 'Look inside a link');
    await t.hold(target.x, target.y);
    await t.expect('This is a peek');
    await t.press('Next');
    await t.expect('Browse in it like in a tab');
    await t.on('.more');
    await t.expect('Take the page with you', 'sheet menu');
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.expect('Make it the size you like');
    await t.on('.actions', { count: 2, dx: 110 });
    await t.expect('Give the page more room', 'sheet strip');
    await t.on('.dots');
    await t.page.waitForTimeout(500);
    t.check('one click on the strip opens the menu', (await t.state()).peek === 'sheet strip menu', (await t.state()).peek);
    await t.press('Next', 2); // the first press closes the menu
    await t.expect('Keep it open while you read', 'floating');
    t.check('the title bar setting is changed for now', await t.compactBar());
    await t.on('.handle-left', { count: 2 });
    await t.expect('Set it aside for later', 'mini');
    await t.on('.stage');
    await t.page.waitForTimeout(600);
    t.check('a click brings it back', (await t.state()).peek === 'floating');
    await t.press('Next');
    await t.expect('Open a few at once', 'mini');
    const second = (await t.settled()).target;
    await t.hold(second.x, second.y);
    await t.page.waitForTimeout(800);
    t.check('another peek opens', (await t.state()).peek === 'sheet strip', (await t.state()).peek);
    t.check('and is lit', (await t.state()).target.y > 250);
    await t.shot('second');
    await t.press('Next');
    await t.expect('Close it and carry on', 'floating');
    t.check('the card is over both', (await t.settled()).clickable);
    await t.shot('two');
    await t.on('.actions [data-action="close"]');
    await t.page.waitForTimeout(400);
    t.check('one is left', (await t.state()).peek !== 'none');
    await t.press('Finish');
    await t.expect('That’s the tour', 'none');
    await t.page.waitForTimeout(300);
    t.check('the title bar setting is back', !(await t.compactBar()));
  },
  async compact(t) {
    await t.open({ compactBar: true });
    await t.press('Open it for me');
    await t.expect('This is a peek', 'sheet strip');
    await t.walk(2);
    t.check('the setting is as it was', await t.compactBar());
  },
  async offline(t) {
    await t.ctx.unroute(WIKI);
    await t.ctx.route(WIKI, (r) => r.abort('internetdisconnected'));
    await t.open({});
    const pages = t.ctx.pages().length;
    await t.press('Open it for me');
    await t.expect('This is a peek');
    await t.page.waitForTimeout(1500);
    await t.shot('message');
    t.check('opens no window', t.ctx.pages().length === pages);
    await t.walk(2);
  },
  async closed(t) {
    await t.open({});
    await t.press('Open it for me');
    await t.expect('This is a peek');
    for (const n of [2, 3, 4, 5, 6]) {
      await t.press('Next');
      await t.expect(...STEPS[n]);
    }
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.expect('The peek is closed', 'none');
    t.check('the card points at the link', (await t.settled()).lit && (await t.state()).clickable);
    await t.shot('closed');
    await t.press('Open it for me');
    await t.expect('Keep it open while you read', 'floating');
    await t.press('Skip');
    await t.expect('Arc Peek gestures', 'none');
  },
  async 'tab closed'(t) {
    await t.open({});
    await t.press('Open it for me');
    await t.expect('This is a peek');
    await t.on('.actions', { count: 2, dx: 110 });
    await t.page.waitForTimeout(500);
    t.check('the bar is a strip', await t.compactBar());
    await t.page.close();
    await new Promise((r) => setTimeout(r, 500));
    t.check('closing the tab puts the title bar back', !(await t.compactBar()));
  },
  async 'no hold'(t) {
    for (const [settings, how] of [
      [{ holdToPeek: false }, 'Shift'],
      [{ holdToPeek: false, clickModifier: 'alt' }, 'Alt'],
      [{ holdToPeek: false, modifierClick: false }, 'Right'],
    ]) {
      await t.open(settings);
      await t.expect('Look inside a link');
      const { detail, target } = await t.settled();
      t.check(`says ${how}`, detail.includes(`${how}${how === 'Right' ? '-' : '+'}click this link`), detail);
      if (how === 'Right') {
        // The browser's own menu is out of reach: what choosing the item sends.
        await t.sw.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          chrome.contextMenus.onClicked.dispatch({ menuItemId: 'peek-link', linkUrl: 'https://en.wikipedia.org/wiki/Solar_wind', frameId: 0 }, tab);
        });
      } else {
        await t.page.keyboard.down(how);
        await t.page.mouse.click(target.x, target.y);
        await t.page.keyboard.up(how);
      }
      await t.expect('This is a peek');
    }
  },
};

async function run(name, scenario) {
  const ctx = await launch(extDir, { keepTour: true });
  const t = {
    ctx,
    check: (label, ok, ...detail) => check(`${name}: ${label}`, ok, ...detail),
    async open(settings) {
      t.sw = await serviceWorker(ctx);
      await t.sw.evaluate((value) => chrome.storage.sync.set({ settings: value }), settings);
      await t.page?.close();
      t.page = await ctx.newPage();
      await t.page.setViewportSize({ width: 1024, height: 640 });
      await t.page.goto(new URL('/tour.html', t.sw.url()).href);
    },
    state: () => t.page.evaluate(readTour),
    /** Once the peek has landed. */
    settled: async () => (await t.page.waitForTimeout(800), t.state()),
    async expect(title, peek) {
      let now;
      const there = () => now.title === title && (!peek || now.peek === peek);
      for (let i = 0; i < 40; i++) {
        now = await t.state();
        if (there()) break;
        await t.page.waitForTimeout(100);
      }
      if (!t.check(title, there(), there() ? '' : `${now.title} (${now.peek})`)) throw new Error('off the path');
    },
    async press(name, times = 1) {
      for (let i = 0; i < times; i++) {
        const { x, y } = (await t.settled()).buttons[name];
        await t.page.mouse.click(x, y);
      }
    },
    /** From step `from` to the end with Next, each with the peek as it should be. */
    async walk(from) {
      for (const each of STEPS.slice(from)) {
        await t.press('Next');
        await t.expect(...each);
        const { card, view, clickable } = await t.settled();
        t.check('  its card fits', clickable && card.left >= 0 && card.top >= 0 && card.right <= view.width && card.bottom <= view.height);
      }
      await t.press('Finish');
      await t.expect('That’s the tour', 'none');
    },
    async on(part, { count = 1, dx } = {}) {
      const box = (await t.settled()).bar[part];
      await t.page.mouse.click(dx ? box.left + dx : box.x, box.y, { clickCount: 1 });
      if (count === 2) await t.page.mouse.click(dx ? box.left + dx : box.x, box.y, { clickCount: 2 });
    },
    async hold(x, y) {
      await t.page.mouse.move(x, y);
      await t.page.mouse.down();
      await t.page.waitForTimeout(700);
      await t.page.mouse.up();
    },
    compactBar: () => t.sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings?.compactBar ?? false),
    shot: (label) => t.page.screenshot({ path: `${SHOTS_DIR}/tour-path-${name.replaceAll(' ', '-')}-${label}.png` }),
  };
  try {
    await ctx.route(WIKI, (r) => r.fulfill({ contentType: 'text/html', body: '<title>W</title><body style="font:18px system-ui;padding:40px"><h1>Solar wind</h1>' }));
    await scenario(t);
  } catch (error) {
    t.check('ran to the end', false, error.message);
  } finally {
    await ctx.close();
  }
}

const queue = Object.entries(scenarios).filter(([name]) => !only || name === only);
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let next; (next = queue.shift()); ) await run(...next);
}));
