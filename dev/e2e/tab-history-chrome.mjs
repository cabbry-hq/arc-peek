// Chromium half of tab-history.mjs: steps inside a peek (links, #fragment
// jumps, pushState, GET forms) add nothing to the tab's own history. Serve
// dev/ on port 5180 and build first (`pnpm build`).
import { check, launch } from './launch.mjs';

const ctx = await launch(process.argv[2]);
try {
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5180/corners.html');
  await page.evaluate(() => { document.querySelector('a').href = '/tab-history.html'; });
  const link = await page.locator('a').first().boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.click(link.x + 5, link.y + link.height / 2);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(2000);
  const peeked = () => page.frames().find((f) => f.url().includes('/tab-history.html'));
  check('peek opened', !!peeked());
  const start = await page.evaluate(() => history.length);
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
  const end = await page.evaluate(() => history.length);
  check('nothing added to the tab’s history', end === start, start, '->', end);
} finally {
  await ctx.close();
}
