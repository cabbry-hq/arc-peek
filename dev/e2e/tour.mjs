// The tour, in Chromium: opens by itself after an install, and Next walks
// through the whole product, putting the peek in each state it talks about.
import { check, launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
import { readTour, STEPS } from './tour-page.mjs';

const [extDir, scheme] = process.argv.slice(2);
const ctx = await launch(extDir, { keepTour: true });
try {
  const sw = await serviceWorker(ctx);
  await ctx.route('https://en.wikipedia.org/**', (r) => r.fulfill({ contentType: 'text/html', body: '<title>W</title><body style="font:18px system-ui;padding:40px;height:3000px"><h1>Solar wind</h1><p>A stream of charged particles.</p>' }));
  const page = ctx.pages().find((p) => p.url().endsWith('/tour.html'));
  check('a new install opens the tour', !!page);
  if (scheme) await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize({ width: 1440, height: 900 });
  const settings = () => sw.evaluate(async () => JSON.stringify((await chrome.storage.sync.get('settings')).settings ?? null));
  const before = await settings();
  const press = async (name) => {
    const { x, y } = (await page.evaluate(readTour)).buttons[name];
    await page.mouse.click(x, y);
  };
  const step = async ([title, peek], n) => {
    let now;
    for (let i = 0; i < 40; i++) {
      now = await page.evaluate(readTour);
      if (now.title === title && now.peek === peek) break;
      await page.waitForTimeout(100);
    }
    check(title, now.title === title && now.peek === peek, now.title, now.peek);
    await page.waitForTimeout(1000);
    now = await page.evaluate(readTour);
    check(`${title}: stays`, now.title === title && now.peek === peek, now.title, now.peek);
    const { card, target, view } = now;
    const dx = Math.max(card.left - target.right, target.left - card.right, 0);
    const dy = Math.max(card.top - target.bottom, target.top - card.bottom, 0);
    const away = Math.hypot(dx, dy);
    const inside = card.left >= 0 && card.top >= 0 && card.right <= view.width && card.bottom <= view.height;
    check(`${title}: lit, with a card to click beside it`, now.lit && inside && now.clickable && (now.side === 'over' || (away > 0 && away < 60)), now.side, Math.round(away), inside, now.clickable);
    await page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-${n}.png` });
  };

  for (const [n, each] of STEPS.entries()) {
    await step(each, n + 1);
    if (n === 1) check('the page shows in the peek', page.frames().some((f) => f.url().includes('wikipedia.org')));
    if (n < STEPS.length - 1) await press(n === 0 ? 'Open it for me' : 'Next');
  }
  // All the way back, then on with Enter alone.
  for (let n = STEPS.length - 2; n > 0; n--) {
    await press('Back');
    await page.waitForTimeout(500);
    const now = await page.evaluate(readTour);
    check(`back to: ${STEPS[n][0]}`, now.title === STEPS[n][0] && now.peek === STEPS[n][1], now.title, now.peek);
  }
  for (const [title, peek] of STEPS.slice(2)) {
    await page.keyboard.press('Enter');
    await page.waitForTimeout(600);
    const now = await page.evaluate(readTour);
    check(`Enter: ${title}`, now.title === title && now.peek === peek, now.title, now.peek);
  }
  await press('Finish');
  await page.waitForTimeout(400);
  const end = await page.evaluate(readTour);
  check('the end, with no peek left', end.title === 'That’s the tour' && end.peek === 'none', end.title, end.peek);
  check('no setting changed', (await settings()) === before, await settings());
  await page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-end.png`, fullPage: true });
  await page.getByText('Take it again').click();
  await page.waitForTimeout(300);
  await press('Skip');
  check('skipping shows the gestures', (await page.locator('h1').textContent()) === 'Arc Peek gestures');
  check('no header rules left', (await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length === 0);
} finally {
  await ctx.close();
}
