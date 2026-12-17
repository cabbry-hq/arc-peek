// Peek scrollbars in Chromium (Firefox draws its own): a scroll box shows its
// thumb under the pointer, the page's own thumb stays while the pointer is on
// its track, and the page never sees our fade's transition events. Screenshots
// go to shots/. Serve dev/ on port 5180 and build first (`pnpm build`).
import { check, launch, SHOTS_DIR } from './launch.mjs';
const ctx = await launch(process.argv[2]);
try {
  const page = await ctx.newPage();
  await page.goto('http://127.0.0.1:5180/corners.html');
  await page.evaluate(() => { document.querySelector('a').href = '/scrollbars-plain.html'; });
  const link = await page.locator('a').first().boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.click(link.x + 5, link.y + link.height / 2);
  await page.keyboard.up('Shift');
  await page.waitForTimeout(2500);
  const frame = page.frames().find((f) => f.url().includes('scrollbars-plain'));
  check('peek opened', !!frame);
  await frame.evaluate(() => {
    const box = document.createElement('div');
    box.id = 'box';
    box.style.cssText = 'width:200px;height:200px;overflow:auto;border:1px solid #ccc';
    box.innerHTML = '<div style="height:900px">tall</div>';
    document.body.prepend(box);
    window.ends = 0;
    document.addEventListener('transitionend', () => window.ends++);
    window.addEventListener('transitionrun', () => window.ends++, true);
  });
  const fr = await (await frame.frameElement()).boundingBox();
  const box = await frame.evaluate(() => { const r = box.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.mouse.move(fr.x + fr.width / 2, fr.y + fr.height - 40); await page.waitForTimeout(500);
  await page.mouse.move(fr.x + box.x + 50, fr.y + box.y + 50); await page.waitForTimeout(500);
  await page.screenshot({ path: SHOTS_DIR + '/scrollbars-box.png', clip: { x: fr.x + box.x, y: fr.y + box.y, width: box.w + 4, height: box.h } });
  await page.mouse.move(fr.x + fr.width - 5, fr.y + fr.height / 2); await page.waitForTimeout(500);
  // The page's own thumb: <body> isn't hovered on its scrollbar, <html> is.
  const thumb = await frame.evaluate(() => document.documentElement.matches(':hover'));
  check('the page stays hovered on its own scrollbar', thumb);
  await page.screenshot({ path: SHOTS_DIR + '/scrollbars-page-track.png', clip: { x: fr.x + fr.width - 30, y: fr.y, width: 40, height: 200 } });
  check('the page never sees our fade’s transition events', (await frame.evaluate(() => window.ends)) === 0, await frame.evaluate(() => window.ends));
  check('scrollbar rules present', await frame.evaluate(() => [...document.styleSheets].some((s) => { try { return [...s.cssRules].some((r) => r.cssText.includes('arc-peek-scrollbars')); } catch { return false; } })));
} finally {
  await ctx.close();
}
