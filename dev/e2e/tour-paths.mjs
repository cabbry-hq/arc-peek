// The tour off its straight path, in Chromium: other settings, no network, left
// half-way, two peeks at once. Each scenario has a browser of its own, four at a time.
import { check, launch, serviceWorker, SHOTS_DIR } from './launch.mjs';

const [extDir, only] = process.argv.slice(2);
const WIKI = 'https://en.wikipedia.org/**';

const scenarios = {
  async compact(t) {
    await t.open({ compactBar: true });
    await t.does('Press and hold the link');
    await t.does('Click the strip');
    await t.does('Choose “Show title bar”');
    await t.does('Double-click the title bar');
    await t.does('Double-click the border');
    await t.does('Click the thumbnail');
    await t.expect('Close the peek');
    t.check('says how to close a peek with a strip', /click the strip/.test((await t.state()).detail));
    // The ring follows the peek once it has grown back from the thumbnail.
    let boxes = 0;
    for (let i = 0; i < 20 && boxes !== 1; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, 150));
      boxes = (await t.state()).boxes.length;
    }
    t.check('and points at it', boxes === 1, String(boxes));
    await t.shot('close');
    await t.does('Close the peek'); // the strip: its menu opens
    await t.does('Choose “Close peek”');
    await t.expect('That’s the tour');
    t.check('the bar ends as a strip, as it was', await t.compactBar());
  },
  async offline(t) {
    await t.ctx.unroute(WIKI);
    await t.ctx.route(WIKI, (r) => r.abort('internetdisconnected'));
    await t.open({});
    const pages = t.ctx.pages().length;
    await t.does('Press and hold the link');
    await t.page.waitForTimeout(1500);
    await t.shot('message');
    t.check('opens no window', t.ctx.pages().length === pages);
    await t.does('Double-click the title bar');
    await t.does('Click the strip');
    await t.expect('Choose “Show title bar”');
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.does('Double-click the strip');
    await t.does('Double-click the border');
    await t.does('Click the thumbnail');
    await t.does('Close the peek');
    await t.expect('That’s the tour');
  },
  async skipped(t) {
    await t.open({});
    await t.does('Press and hold the link');
    await t.does('Double-click the title bar');
    await t.expect('Click the strip');
    t.check('the bar is a strip', await t.compactBar());
    await t.page.keyboard.press('Escape').catch(() => {});
    await t.expect('Press and hold the link');
    await t.page.getByText('Skip the tour').click();
    await t.expect('Arc Peek gestures');
    await t.page.waitForTimeout(300);
    t.check('skipping puts the title bar back', !(await t.compactBar()));
  },
  async 'tab closed'(t) {
    await t.open({});
    await t.does('Press and hold the link');
    await t.does('Double-click the title bar');
    await t.expect('Click the strip');
    t.check('the bar is a strip', await t.compactBar());
    await t.page.close();
    await new Promise((r) => setTimeout(r, 500));
    t.check('closing the tab puts the title bar back', !(await t.compactBar()));
  },
  async 'no hold'(t) {
    for (const [settings, title] of [
      [{ holdToPeek: false }, 'Shift+click the link'],
      [{ holdToPeek: false, clickModifier: 'alt' }, 'Alt+click the link'],
      [{ holdToPeek: false, modifierClick: false }, 'Right-click the link'],
    ]) {
      await t.open(settings);
      await t.does(title);
      await t.expect('Double-click the title bar');
    }
  },
  async 'two peeks'(t) {
    await t.open({});
    await t.does('Press and hold the link');
    await t.does('Double-click the title bar');
    // Twice instead of once: the bar is back before the menu was seen, so the strip comes again.
    await t.expect('Click the strip');
    const strip = (await t.settled()).boxes[0];
    await t.page.mouse.dblclick(strip.x, strip.y);
    await t.does('Double-click the title bar');
    await t.does('Click the strip');
    await t.does('Choose “Show title bar”');
    await t.does('Double-click the border');
    await t.does('Click the thumbnail');
    await t.expect('Close the peek');
    const first = (await t.settled()).boxes[0];
    const link = await t.page.locator('article a').nth(1).boundingBox();
    await t.hold(link.x + 8, link.y + 8);
    // Float the second one: two buttons left of the close button.
    const close = (await t.settled()).boxes[0];
    await t.page.mouse.click(close.x - 60, close.y);
    const second = (await t.settled()).boxes[0];
    t.check('points at the peek in front', Math.abs(second.x - first.x) + Math.abs(second.y - first.y) > 20, first, second);
    // The first one's title bar shows above the second.
    await t.page.mouse.click(first.x - 130, first.y - 8);
    const raised = (await t.settled()).boxes[0];
    t.check('and at the first once that is in front', Math.abs(raised.x - first.x) + Math.abs(raised.y - first.y) < 3, first, raised);
    t.check('the card stays over both', await t.coachOnTop());
    await t.shot('raised');
    // Shrunk again instead of closed: the way back comes first.
    await t.page.mouse.click(raised.x - 60, raised.y);
    await t.does('Click the thumbnail');
    await t.does('Close the peek');
    await t.does('Close the peek');
    await t.expect('That’s the tour');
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
    state: () => t.page.evaluate(() => ({
      title: (document.querySelector('.spotlight [role=status] p') ?? document.querySelector('h1'))?.textContent,
      detail: document.querySelector('.spotlight [role=status] p:last-child')?.textContent,
      boxes: [...document.querySelectorAll('.spotlight:not([data-lost]) .target')].map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }),
    })),
    /** Once the peek has landed. */
    settled: async () => (await t.page.waitForTimeout(800), t.state()),
    async expect(title) {
      let now;
      for (let i = 0; i < 40 && (now = (await t.state()).title) !== title; i++) await t.page.waitForTimeout(100);
      if (!t.check(title, now === title, now === title ? '' : now)) throw new Error('off the path');
    },
    async hold(x, y) {
      await t.page.mouse.move(x, y);
      await t.page.mouse.down();
      await t.page.waitForTimeout(700);
      await t.page.mouse.up();
    },
    /** Waits for the step, then makes its gesture where the tour points. */
    async does(title) {
      await t.expect(title);
      const { x, y } = (await t.settled()).boxes[0];
      const { mouse, keyboard } = t.page;
      if (title.startsWith('Press')) return t.hold(x, y);
      if (title.startsWith('Double')) return mouse.dblclick(x, y);
      const key = /^(Shift|Alt)\+/.exec(title)?.[1];
      if (key) {
        await keyboard.down(key);
        await mouse.click(x, y);
        return keyboard.up(key);
      }
      // The browser's own menu is out of reach: what choosing the item sends.
      if (title.startsWith('Right')) {
        return t.sw.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          chrome.contextMenus.onClicked.dispatch({ menuItemId: 'peek-link', linkUrl: 'https://en.wikipedia.org/wiki/Solar_wind', frameId: 0 }, tab);
        });
      }
      return mouse.click(x, y);
    },
    compactBar: () => t.sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings?.compactBar ?? false),
    /**
     * The card's top edge, which the tiles reach. The spotlight lets clicks
     * through, so hit testing sees it only while it doesn't.
     */
    coachOnTop: () => t.page.evaluate(() => {
      const card = document.querySelector('.card');
      const r = card.getBoundingClientRect();
      card.style.pointerEvents = 'auto';
      const points = [r.left + 20, r.left + r.width / 2, r.right - 20].map((x) => card.contains(document.elementFromPoint(x, r.top + 2)));
      card.style.pointerEvents = '';
      return points.every(Boolean);
    }),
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
