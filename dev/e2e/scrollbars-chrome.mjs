// Peek scrollbars in Chromium (Firefox draws its own):
// - a scroll box shows its thumb under the pointer, and the page's own thumb
//   stays while the pointer is on its track;
// - a site that styles some widgets' scrollbars (like GitHub) keeps those
//   designs, ours stay everywhere else, including for stylesheets added later;
// - the same for Tailwind's `[&::-webkit-scrollbar]:…` classes and nested rules
//   (like x.com), which once made ours go from the whole page;
// - a site that styles every scrollbar keeps its design and ours go.
// Screenshots go to shots/. Serve dev/ on port 5180 (or set DEV_URL)
// and build first (`pnpm build`).
import { check, launch, SHOTS_DIR } from './launch.mjs';

const DEV_URL = process.env.DEV_URL ?? 'http://127.0.0.1:5180';
const ctx = await launch(process.argv[2]);
try {
  const page = await ctx.newPage();
  const openPeek = async (path) => {
    await page.goto(`${DEV_URL}/corners.html`);
    await page.evaluate((href) => { document.querySelector('a').href = href; }, path);
    const link = await page.locator('a').first().boundingBox();
    await page.keyboard.down('Shift');
    await page.mouse.click(link.x + 5, link.y + link.height / 2);
    await page.keyboard.up('Shift');
    await page.waitForTimeout(2500);
    return page.frames().find((f) => f.url().includes(path));
  };
  const ours = (frame) => frame.evaluate(() => [...document.styleSheets].some((s) => {
    try { return [...s.cssRules].some((r) => r.cssText.includes('arc-peek-scrollbars')); } catch { return false; }
  }));
  const gutter = (frame, id) => frame.evaluate((id) => {
    const el = id ? document.getElementById(id) : document.documentElement;
    return id ? el.offsetWidth - el.clientWidth : innerWidth - el.clientWidth;
  }, id);

  // A site that styles a few widgets.
  let frame = await openPeek('/scrollbars-scoped.html');
  check('peek opened', !!frame);
  check('our scrollbars stay on a site that styles a few widgets', await ours(frame));
  check('a plain box gets ours (12px)', (await gutter(frame, 'plain')) === 12, await gutter(frame, 'plain'));
  check('the site’s widget keeps its own (10px)', (await gutter(frame, 'picker')) === 10, await gutter(frame, 'picker'));
  check('the page itself gets ours (12px)', (await gutter(frame)) === 12, await gutter(frame));
  await page.waitForTimeout(1200); // the late stylesheet, then our check
  check('a widget styled by a later stylesheet keeps its own (6px)', (await gutter(frame, 'late')) === 6, await gutter(frame, 'late'));
  check('and ours stay for the rest', (await ours(frame)) && (await gutter(frame, 'plain')) === 12);

  const fr = await (await frame.frameElement()).boundingBox();
  const box = await frame.evaluate(() => { const r = plain.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  await page.mouse.move(fr.x + fr.width / 2, fr.y + fr.height - 40);
  await page.mouse.move(fr.x + box.x + 50, fr.y + box.y + 50);
  await page.waitForTimeout(300);
  await page.screenshot({ path: SHOTS_DIR + '/scrollbars-box.png', clip: { x: fr.x + box.x, y: fr.y + box.y, width: box.w + 4, height: box.h } });
  // The page's own thumb: <body> isn't hovered on its scrollbar, <html> is.
  await page.mouse.move(fr.x + fr.width - 5, fr.y + fr.height / 2);
  await page.waitForTimeout(300);
  check('the page stays hovered on its own scrollbar', await frame.evaluate(() => document.documentElement.matches(':hover')));
  await page.screenshot({ path: SHOTS_DIR + '/scrollbars-page-track.png', clip: { x: fr.x + fr.width - 30, y: fr.y, width: 40, height: 200 } });

  // A site with Tailwind's scrollbar utilities and nested rules, like x.com.
  frame = await openPeek('/scrollbars-tailwind.html');
  check('our scrollbars stay on a site with Tailwind scrollbar classes', await ours(frame));
  check('the page itself gets ours there (12px)', (await gutter(frame)) === 12, await gutter(frame));
  for (const [id, px] of Object.entries({ plain: 12, utility: 8, state: 9, nested: 6, deep: 7, implicit: 5 })) {
    check(`its ${id} box is ${px}px`, (await gutter(frame, id)) === px, await gutter(frame, id));
  }
  // The site's widgets are ours nowhere: a leftover thumb of ours would mix with theirs.
  const thumbs = await frame.evaluate(() => ['plain', 'utility', 'state', 'nested', 'deep', 'implicit'].map((id) =>
    getComputedStyle(document.getElementById(id), '::-webkit-scrollbar-thumb').borderTopWidth));
  // The plain box shows ours can be read this way.
  check('those widgets keep none of our thumb', thumbs.shift() === '4px' && thumbs.every((w) => w === '0px'), thumbs.join(' '));
  // x.com colours <body>'s scrollbars, which must not cost the page its own.
  await frame.evaluate(() => { document.body.style.scrollbarColor = 'rgb(62, 65, 68) rgb(22, 24, 28)'; });
  await page.waitForTimeout(300);
  check('a scrollbar-color on <body> leaves the page’s own as ours', (await gutter(frame)) === 12, await gutter(frame));

  // A site that styles every scrollbar.
  frame = await openPeek('/scrollbars-custom.html');
  check('a site styling every scrollbar keeps its own (18px), ours go', (await gutter(frame)) === 18 && !(await ours(frame)), await gutter(frame));
} finally {
  await ctx.close();
}
