// The tour, in Chromium: opens by itself after an install, and each step moves on
// when the gesture is really made, at the spot the tour points at.
import { check, launch, serviceWorker, SHOTS_DIR } from './launch.mjs';

const [extDir, scheme] = process.argv.slice(2);
const ctx = await launch(extDir, { keepTour: true });
try {
  const sw = await serviceWorker(ctx);
  await ctx.route('https://en.wikipedia.org/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>W</title><body style="font:18px system-ui;padding:40px;height:3000px"><h1>Solar wind</h1><p>A stream of charged particles.</p>' }));
  const page = ctx.pages().find((p) => p.url().endsWith('/tour.html'));
  check('a new install opens the tour', !!page);
  if (scheme) await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = () => page.locator('.spotlight [role=status] p').first().textContent();
  const shot = (name) => page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-${name}.png` });
  const boxes = () => page.evaluate(() => [...document.querySelectorAll('.spotlight:not([data-lost]) .target')].map((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  }));
  const at = async (i = 0) => (await page.waitForTimeout(900), (await boxes())[i]);
  const step = async (label, expected) => {
    await page.waitForFunction((t) => document.querySelector('.spotlight [role=status] p')?.textContent === t, expected, { timeout: 4000 }).catch(() => {});
    check(label, (await title()) === expected, await title());
    await page.waitForTimeout(700);
    await shot(expected.toLowerCase().replaceAll(/[^a-z]+/g, '-'));
  };
  const compact = () => sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings?.compactBar ?? false);
  const hold = async () => {
    const { x, y } = await at();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
  };

  await step('starts on the hold', 'Press and hold the link');
  const link = await at();
  await page.mouse.click(link.x, link.y);
  await page.waitForTimeout(300);
  check('a plain click stays on the tour', page.url().endsWith('/tour.html') && (await title()) === 'Press and hold the link');

  await hold();
  await step('the peek opened', 'Double-click the title bar');
  await page.waitForTimeout(800);
  check('the page shows in the peek', page.frames().some((f) => f.url().includes('wikipedia.org')));
  /** The card sits beside what it points at, and only that spot is lit. */
  const beside = async (label) => {
    const now = await page.evaluate(() => {
      const [card, target] = ['.card', '.target'].map((s) => document.querySelector(s).getBoundingClientRect());
      const dx = Math.max(card.left - target.right, target.left - card.right, 0);
      const dy = Math.max(card.top - target.bottom, target.top - card.bottom, 0);
      const path = document.querySelector('.dim path');
      const dimmed = (x, y) => path.isPointInFill(new DOMPoint(x, y));
      return {
        away: Math.round(Math.hypot(dx, dy)),
        inside: card.left >= 0 && card.top >= 0 && card.right <= innerWidth && card.bottom <= innerHeight,
        lit: !dimmed(target.x + target.width / 2, target.y + target.height / 2),
        dark: dimmed(innerWidth - 5, innerHeight - 5) && dimmed(5, 5),
      };
    });
    check(`${label}: the card is beside a spotlight on it`, now.away > 0 && now.away < 60 && now.inside && now.lit && now.dark, JSON.stringify(now));
  };
  await beside('title bar');

  // Closing it half-way asks for it again, and doesn't lose the place.
  await page.keyboard.press('Escape').catch(() => {});
  await step('closed early', 'Press and hold the link');
  await hold();
  await step('open again', 'Double-click the title bar');

  let p = await at();
  await page.mouse.dblclick(p.x, p.y);
  await step('the bar is a strip', 'Click the strip');
  check('saved as compact', await compact());
  await beside('strip');
  p = await at();
  await page.mouse.click(p.x, p.y);
  await step('one click opens its menu', 'Choose “Show title bar”');
  await beside('menu');
  p = await at();
  await page.mouse.click(p.x, p.y);
  await step('the bar is back', 'Double-click the border');
  await beside('border');
  check('the user’s own setting is back too', !(await compact()));
  p = await at();
  await page.mouse.dblclick(p.x, p.y);
  await step('a thumbnail', 'Click the thumbnail');
  await beside('thumbnail');
  p = await at();
  await page.mouse.click(p.x, p.y);
  await step('floating', 'Close the peek');
  await beside('close');
  p = await at();
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(500);
  check('the end', (await page.locator('h1').textContent()) === 'That’s the tour');
  await page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-end.png`, fullPage: true });

  await page.getByText('Take it again').click();
  await page.getByText('Skip the tour').click();
  check('skipping shows the gestures', (await page.locator('h1').textContent()) === 'Arc Peek gestures');
  check('no header rules left', (await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length === 0);
} finally {
  await ctx.close();
}
