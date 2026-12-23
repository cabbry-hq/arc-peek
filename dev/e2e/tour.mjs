// The tour, in Chromium: opens by itself after an install, and the user
// does each thing at the lit spot; then once more with the card's button alone.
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
  const settings = () => sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings);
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

  const act = async (how) => {
    if (!how) return press('Next');
    const { x, y } = (await page.evaluate(readTour)).target;
    await page.mouse.move(x, y);
    if (how === 2) return page.mouse.dblclick(x, y);
    await page.mouse.down();
    if (how === 'link') await page.waitForTimeout(800);
    if (how === 'drag') await page.mouse.move(x - 60, y + 20, { steps: 5 });
    await page.mouse.up();
  };
  for (const [n, each] of STEPS.entries()) {
    await step(each, n + 1);
    const { buttons } = await page.evaluate(readTour);
    check(`${each[0]}: ${each[2] ? 'waits for the user' : 'has Next'}`, each[2] === 'drag' || !!each[2] !== ('Next' in buttons || 'Finish' in buttons), Object.keys(buttons).join());
    if (n === 1) check('the page shows in the peek', page.frames().some((f) => f.url().includes('wikipedia.org')));
    if (n < STEPS.length - 1) await act(each[2]);
  }
  await press('Finish');
  await page.waitForTimeout(400);
  const end = await page.evaluate(readTour);
  check('the end leaves the floating peek', end.title === 'That’s the tour' && end.peek === 'floating' && !end.card, end.title, end.peek);
  await page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-end.png` });
  const bar = end.bar['.actions'];
  await page.mouse.move(bar.left + 110, bar.y);
  await page.mouse.down();
  await page.mouse.move(bar.left + 60, bar.y + 40, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  const moved = (await page.evaluate(readTour)).bar['.actions'];
  check('it can still be moved', moved.left < bar.left - 20 && moved.top > bar.top + 20, Math.round(moved.left - bar.left), Math.round(moved.top - bar.top));
  const link = await page.locator('article a').last().boundingBox();
  await page.mouse.move(link.x + 10, link.y + link.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  await page.waitForTimeout(700);
  check('and a link opens another', (await page.evaluate(readTour)).peek === 'sheet');
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(400);
  const { compactBar, width } = await settings();
  check('the title bar setting is as it was, the size as dragged', compactBar === false && width < 88, compactBar, width);
  await page.screenshot({ path: `${SHOTS_DIR}/tour-${scheme ?? 'light'}-end-page.png`, fullPage: true });
  await page.getByText('Take the tour again').click();
  await page.waitForTimeout(400);
  check('taking it again starts with no peek', (await page.evaluate(readTour)).peek === 'none');
  // Stuck? The button does it. And Back undoes it.
  for (const [n, [title, peek, how]] of STEPS.entries()) {
    await page.waitForTimeout(700);
    const now = await page.evaluate(readTour);
    check(`shown: ${title}`, now.title === title && now.peek === peek, now.title, now.peek);
    if (n === STEPS.length - 1) break;
    if (title === 'Keep it open while you read') {
      for (const [back, was] of [['Float the peek', 'sheet'], ['Bring the title bar back', 'sheet strip']]) {
        await press('Back');
        await page.waitForTimeout(600);
        const at = await page.evaluate(readTour);
        check(`back to: ${back}`, at.title === back && at.peek === was, at.title, at.peek);
      }
      for (let i = 0; i < 2; i++) {
        await press('Show me');
        await page.waitForTimeout(700);
      }
      check('and on again', (await page.evaluate(readTour)).title === title);
    }
    await press(n === 0 ? 'Open it for me' : how && how !== 'drag' ? 'Show me' : 'Next');
  }
  await press('Finish');
  await page.waitForTimeout(300);
  await page.getByText('Take the tour again').click();
  await page.waitForTimeout(300);
  await press('Skip');
  check('skipping shows the gestures', await page.getByText('Start the tour').isVisible() && await page.getByText('Double-click a border').isVisible());
  await page.waitForTimeout(500);
  check('no header rules left', (await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length === 0);
} finally {
  await ctx.close();
}
