// The tour off its straight path, in Chromium: done by hand, with other settings, no
// network, left half-way. Each scenario has a browser of its own, four at a time.
import { check, launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
import { readTour, STEPS } from './tour-page.mjs';

const [extDir, only] = process.argv.slice(2);
const WIKI = 'https://en.wikipedia.org/**';

const scenarios = {
  // Ahead of the tour, or not quite what it asked: it follows, or waits.
  async 'own way'(t) {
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
    await t.expect('Make it the size you like', 'sheet');
    await t.on('.actions', { count: 2, dx: 110 });
    await t.expect('Bring the title bar back', 'sheet strip');
    t.check('the title bar setting is changed for now', await t.compactBar());
    await t.on('.dots');
    await t.page.waitForTimeout(500);
    t.check('one click on the strip opens the menu, and the step waits', (await t.state()).peek === 'sheet strip menu' && (await t.state()).title === 'Bring the title bar back');
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.on('.dots', { count: 2 });
    await t.expect('Float the peek', 'sheet');
    // The long way, through the menu: the item to choose lights up.
    await t.on('.more');
    await t.page.waitForTimeout(400);
    t.check('points at the item in the menu', /Float in a corner/.test((await t.settled()).detail), (await t.state()).detail);
    await t.shot('menu-item');
    const item = (await t.state()).target;
    await t.page.mouse.click(item.x, item.y);
    await t.expect('Keep it open while you read', 'floating');
    await t.on('.handle-left', { count: 2 });
    await t.expect('Open another one', 'mini');
    await t.on('.stage');
    await t.page.waitForTimeout(600);
    t.check('the thumbnail opened early: the step waits', (await t.state()).peek === 'floating' && (await t.state()).title === 'Open another one');
    await t.press('Show me');
    await t.expect('Close it', 'sheet');
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.page.waitForTimeout(500);
    await t.shot('early');
    t.check('goes on with the first', (await t.state()).peek !== 'none', (await t.state()).title, (await t.state()).peek);
  },
  async compact(t) {
    await t.open({ compactBar: true });
    await t.press('Open it for me');
    await t.expect('This is a peek', 'sheet strip');
    await t.walk(1);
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
    await t.walk(1);
  },
  async closed(t) {
    await t.open({});
    await t.press('Open it for me');
    await t.expect('This is a peek');
    await t.press('Next');
    await t.expect('Browse in it like in a tab');
    await t.press('Next');
    await t.expect('Open the menu');
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.expect('The peek is closed', 'none');
    t.check('the card points at the link', (await t.settled()).lit && (await t.state()).clickable);
    await t.shot('closed');
    await t.press('Open it for me');
    await t.expect('Open the menu', 'sheet');
    await t.press('Skip');
    await t.expect('Try Arc Peek on this page', 'none');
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
    /** From the step at `from` to the end, each thing done at the lit spot. */
    async walk(from) {
      for (const [title, peek, how] of STEPS.slice(from)) {
        await t.expect(title, title === 'This is a peek' ? undefined : peek);
        const { card, view, clickable, target } = await t.settled();
        t.check('  its card fits', clickable && card.left >= 0 && card.top >= 0 && card.right <= view.width && card.bottom <= view.height);
        if (how === 'link') await t.hold(target.x, target.y);
        else if (how === 'drag') {
          await t.page.mouse.move(target.x, target.y);
          await t.page.mouse.down();
          await t.page.mouse.move(target.x - 60, target.y + 20, { steps: 5 });
          await t.page.mouse.up();
        } else if (how === 2) await t.page.mouse.dblclick(target.x, target.y);
        else if (how) await t.page.mouse.click(target.x, target.y);
        else await t.press(title === STEPS.at(-1)[0] ? 'Finish' : 'Next');
      }
      await t.expect('That’s the tour', (await t.compactBar()) ? 'floating strip' : 'floating');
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
