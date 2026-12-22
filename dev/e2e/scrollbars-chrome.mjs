// Peek scrollbars in Chromium (Firefox draws its own):
// - a scroll box shows its thumb under the pointer, and the page's own thumb
//   stays while the pointer is on its track;
// - a site that styles some widgets' scrollbars (like GitHub) keeps those
//   designs, ours stay everywhere else, including for stylesheets added later;
// - the same for Tailwind's `[&::-webkit-scrollbar]:…` classes and nested rules
//   (like x.com), which once made ours go from the whole page;
// - a site that styles every scrollbar keeps its design and ours go;
// - a site that only colours its scrollbars gets ours in its colours, on the
//   first paint and as they change; scrollbar-width and hidden ones stay its own.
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

  // A site that only colours its scrollbars: our bar, in its colours.
  const bar = (frame, id) => frame.evaluate((id) => {
    const el = id ? document.getElementById(id) : document.documentElement;
    const own = id ? el : document.body; // the page's bar takes its style from <body>
    const px = id ? el.offsetWidth - el.clientWidth : innerWidth - el.clientWidth;
    const resolve = (name) => {
      const probe = document.createElement('i');
      probe.style.color = `var(${name}, lime)`; // lime: none
      own.append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    };
    return `${px} ${resolve('--arc-peek-thumb')} ${resolve('--arc-peek-track')}`;
  }, id);
  const is = async (label, frame, id, expected) => {
    const got = await bar(frame, id);
    check(label, got === expected, got);
  };
  const NONE = 'rgb(0, 255, 0) rgb(0, 255, 0)';
  const PINK = 'rgb(200, 30, 90) rgb(250, 220, 230)';
  const BLUE = 'rgb(90, 200, 255) rgb(20, 40, 60)';
  const CLEAR = 'rgba(0, 0, 0, 0)';
  frame = await openPeek('/scrollbars-colours.html');
  await is('colours only: the page gets our bar in them', frame, '', `12 ${PINK}`);
  await is('a box inheriting them too', frame, 'inherits', `12 ${PINK}`);
  await is('a box with its own', frame, 'green', `12 rgb(0, 128, 0) ${CLEAR}`);
  await is('a box in a thin box', frame, 'inThin', `12 ${PINK}`);
  await is('a box back to auto gets the neutral ones', frame, 'default', `12 ${NONE}`);
  await is('a transparent thumb stays transparent', frame, 'clear', `12 ${CLEAR} ${CLEAR}`);
  await is('a later cascade layer wins', frame, 'layered', `12 rgb(9, 9, 9) ${CLEAR}`);
  await is('a nested rule counts', frame, 'nested', `12 rgb(7, 7, 7) ${CLEAR}`);
  await is('a ::-webkit-scrollbar design Chrome ignores stays ignored', frame, 'old', `12 ${PINK}`);
  check('a box hidden the WebKit way stays hidden', (await gutter(frame, 'hidden')) === 0, await gutter(frame, 'hidden'));
  check('scrollbar-width: none stays hidden', (await gutter(frame, 'none')) === 0);
  const thin = await frame.evaluate(() => { const c = getComputedStyle(document.getElementById('thin')); return `${c.scrollbarWidth} ${c.scrollbarColor}`; });
  check('a thin box keeps its own bar, colours and all', thin === `thin ${PINK}`, thin);

  await page.emulateMedia({ colorScheme: 'dark' });
  await is('dark mode is followed', frame, 'media', '12 rgb(255, 255, 0) rgb(0, 0, 0)');
  await page.emulateMedia({ colorScheme: 'light' });
  await is('and back', frame, 'media', `12 ${PINK}`);
  await frame.evaluate(() => document.documentElement.classList.add('dark'));
  await is('a theme class is followed at once', frame, 'inherits', `12 ${BLUE}`);
  await is('by the page too', frame, '', `12 ${BLUE}`);
  // The thumb as painted: none at rest, the site's colour under the pointer.
  const view = await (await frame.frameElement()).boundingBox();
  const paint = async (id, onStrip) => {
    const r = await frame.evaluate((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; }, id);
    await page.mouse.move(view.x + r.x + (onStrip ? r.w - 6 : 40), view.y + r.y + (onStrip ? 80 : 40));
    await page.waitForTimeout(250);
    const png = (await page.screenshot({ clip: { x: view.x + r.x + r.w - 12, y: view.y + r.y + 12, width: 12, height: 1 } })).toString('base64');
    return page.evaluate(async (png) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
      const g = new OffscreenCanvas(12, 1).getContext('2d');
      g.drawImage(image, 0, 0);
      return [1, 6].map((x) => [...g.getImageData(x, 0, 1, 1).data].slice(0, 3).join());
    }, png);
  };
  await page.mouse.move(5, 5);
  const hovered = await paint('inherits', false);
  check('hover paints the site’s thumb, thin, and no track', hovered[1] === '90,200,255' && hovered[0] !== '20,40,60', hovered.join(' '));
  const strip = await paint('inherits', true);
  check('the strip paints the site’s track', strip[0] === '20,40,60', strip.join(' '));
  await page.screenshot({ path: SHOTS_DIR + '/scrollbars-colours.png' });

  // Pages made here, with a stylesheet from another origin we can't read.
  let served = {};
  await ctx.route('**/made/*', (route) => {
    const file = new URL(route.request().url()).pathname.split('/').pop();
    return route.fulfill({ contentType: file.endsWith('.css') ? 'text/css' : 'text/html', body: served[file] ?? '' });
  });
  const FAR = 'http://localhost:9/made/far.css';
  const BODY = '<body style="height:3000px"><div id="box" style="width:200px;height:90px;overflow:auto"><p style="height:500px">';
  // Every page width that gets painted: a flash of Chrome's bar would show as 15px less.
  const WATCH = '<script>gutters = new Set(); new ResizeObserver(() => gutters.add(innerWidth - document.documentElement.clientWidth)).observe(document.documentElement);</script>';
  const make = async (head, far = '', body = BODY) => {
    served = { 'page.html': `<!doctype html>${WATCH}${head}${body}`, 'far.css': far };
    return openPeek('/made/page.html');
  };
  const painted = async (label, expected) => {
    const got = (await frame.evaluate(() => [...gutters])).filter((px) => px !== 0).join();
    check(label, got === expected, got);
  };

  frame = await make(`<style>html { scrollbar-color: ${PINK}; }</style>`);
  await painted('no flash of Chrome’s bar on load', '12');

  // Too many rules to read before the first paint: the page's colours can't wait, a box's can.
  const many = Array.from({ length: 12000 }, (_, i) => `.c${i} .d${i}, .e${i}:hover { margin: ${i % 9}px; }`).join('');
  frame = await make(`<style>${many} html { scrollbar-color: ${PINK}; } #box { scrollbar-color: ${BLUE}; }</style>`);
  await painted('nor with a very large stylesheet', '12');
  await is('whose colours the page gets', frame, '', `12 ${PINK}`);
  await is('and a box once it has loaded', frame, 'box', `12 ${BLUE}`);

  frame = await make(`<link rel="stylesheet" href="${FAR}">`, `html { scrollbar-color: ${PINK}; } html.dark { scrollbar-color: ${BLUE}; } html.off { scrollbar-color: auto; }`);
  await is('a sheet we can’t read: the page', frame, '', `12 ${PINK}`);
  await is('and what inherits it', frame, 'box', `12 ${PINK}`);
  await painted('no flash there either', '12');
  for (const [name, expected] of [['dark', BLUE], ['off', NONE], ['', PINK]]) {
    await frame.evaluate((name) => { document.documentElement.className = name; }, name);
    await page.waitForTimeout(400);
    await is(`its theme class "${name}" is followed`, frame, 'box', `12 ${expected}`);
  }

  frame = await make('', '', BODY.replace('style="', `style="scrollbar-color:${PINK};`));
  await is('an inline scrollbar-color on <body>', frame, 'box', `12 ${PINK}`);
  await frame.evaluate((c) => { document.body.style.scrollbarColor = c; }, BLUE);
  await page.waitForTimeout(400);
  await is('and when it changes', frame, 'box', `12 ${BLUE}`);

  frame = await make('');
  await frame.evaluate((c) => { document.head.append(Object.assign(document.createElement('style'), { textContent: `body { scrollbar-color: ${c}; }` })); }, PINK);
  await page.waitForTimeout(400);
  await is('a late stylesheet', frame, 'box', `12 ${PINK}`);

  // Its colours are what Chrome shows, so its WebKit design is a dead fallback.
  frame = await make(`<style>html { scrollbar-color: ${PINK}; } ::-webkit-scrollbar { width: 20px; } ::-webkit-scrollbar-thumb { background: red; }</style>`);
  await is('colours next to a WebKit design for old browsers', frame, '', `12 ${PINK}`);

  frame = await make(`<style>html { scrollbar-width: thin; scrollbar-color: ${PINK}; }</style>`);
  const own = await frame.evaluate(() => getComputedStyle(document.documentElement).scrollbarColor);
  check('a thin page keeps its own bar', own === PINK, own, await gutter(frame));
  frame = await make(`<style>* { scrollbar-width: thin; scrollbar-color: ${PINK}; }</style>`);
  check('a site making every bar thin keeps them', (await gutter(frame)) < 12 && (await gutter(frame, 'box')) < 12, await gutter(frame), await gutter(frame, 'box'));
  frame = await make(`<style>html { scrollbar-width: none; scrollbar-color: ${PINK}; }</style>`);
  check('a page without a bar stays without', (await gutter(frame)) === 0, await gutter(frame));
} finally {
  await ctx.close();
}
