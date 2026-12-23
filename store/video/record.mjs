// Records the demo videos' raw material: the built extension (run `pnpm
// build` first) working on the demo pages, driven by real pointer and keyboard
// input. Each scene ends in the state it starts in where it can, so it loops
// without a cut; its first frame is also the poster.
//
//   node store/video/record.mjs            -> store/video/raw/<scene>/
//   node store/video/record.mjs hold dark  -> only those scenes
//
// raw/<scene>/frames/*.jpg are 2x screencast frames; raw/<scene>/timeline.json
// has each frame's time and the log of every pointer position, press, key and
// camera target, which render.mjs turns into the finished video.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE_SETTINGS, HOSTS, linkPoint, PROMO_VIEW, Recorder, session, shadowBoxes, sleep, startServer, VIEW } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RAW = path.join(here, 'raw');

/** The peek's frame (the newest one showing `name`), in page coordinates. */
async function peekBox(page, name) {
  for (let i = 0; i < 40; i++) {
    const frame = page.frames().filter((f) => f.url().includes(name)).at(-1);
    if (frame) {
      // A cross-site peek nests the page in the extension's own frame: the box
      // that matters is the outermost one.
      let el = frame;
      while (el.parentFrame() && el.parentFrame() !== page.mainFrame()) el = el.parentFrame();
      const box = await (await el.frameElement()).boundingBox();
      if (box) return box;
    }
    await sleep(100);
  }
  throw new Error(`no peek of ${name}`);
}
const frameOf = (page, name) => page.frames().filter((f) => f.url().includes(name)).at(-1);

/** The peek's title-bar buttons and resize handles, from its closed shadow root. */
async function control(page, action) {
  const boxes = await shadowBoxes(page, (n) => n.attrs['data-action'] === action || n.attrs['data-edge'] === action
    || (action === 'thumbnail' && n.nodeName === 'button' && (n.attrs.class ?? '').split(' ').includes('thumbnail')));
  const box = boxes.find((b) => b.width > 0 && b.height > 0);
  if (!box) throw new Error(`no ${action} control`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
}

async function shiftClick(rec) {
  await rec.holding('Shift', '⇧ Shift', async () => {
    await rec.wait(120);
    await rec.click();
    await rec.wait(80);
  });
}

/** Opens a peek of `sel` with Shift+click before recording (not logged). */
async function preShift(page, rec, at) {
  await rec.place(at.x, at.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(at.x, at.y);
  await page.keyboard.up('Shift');
}

/** Peeks `sel` once and closes it, so its page is cached and paints at once in the recording. */
async function warm(page, rec, sel, name) {
  const top = await page.evaluate(() => scrollY);
  await page.locator(sel).scrollIntoViewIfNeeded();
  await preShift(page, rec, await linkPoint(page, sel));
  await peekBox(page, name);
  await sleep(1500);
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.evaluate((y) => scrollTo(0, y), top);
  await sleep(200);
}

/**
 * Holds the link under the pointer until its peek opens (holdDuration 650). The
 * camera starts back as the ring appears, so the whole sheet is in view when it
 * arrives (see Recorder.camera).
 */
async function holdOpen(rec) {
  await rec.down();
  await rec.wait(200);
  rec.camera(1);
  await rec.wait(620);
  await rec.up();
}

const SCENES = {
  // Hero: an article with nothing open; hold a link and its peek opens, read
  // down it, close it, and the article is where it was.
  peek: {
    site: 'margin',
    file: 'article.html',
    settings: { holdDuration: 650 },
    async run(page, rec) {
      await warm(page, rec, '#link-memex', 'memex.html');
      const memex = await linkPoint(page, '#link-memex');
      const rest = { x: 1010, y: 560 };
      await rec.place(rest.x, rest.y);
      await sleep(800);

      await rec.start();
      rec.camera(1);
      await rec.wait(1000);
      rec.camera(1.2, VIEW.width / 2, 0);
      await rec.move(memex.x, memex.y, 1000);
      await rec.wait(250);
      await holdOpen(rec);
      await rec.wait(650);
      await rec.move(500, 430, 700);
      await rec.wait(200);
      await rec.scroll(270, 1300);
      await rec.wait(900);
      const close = await control(page, 'close');
      await rec.move(close.x, close.y, 850);
      await rec.wait(150);
      await rec.click();
      await rec.wait(350);
      await rec.move(rest.x, rest.y, 900);
      await rec.wait(700);
    },
  },

  // The store listing's video (1920x1080): the hero's story and Float's in one
  // take. Hold a link, read its peek, float it, make it narrow enough to sit
  // beside the article, read on, shrink it to its thumbnail, look at a second
  // link, bring the first back, close it.
  promo: {
    site: 'margin',
    file: 'article.html',
    layout: 'promo',
    view: PROMO_VIEW,
    loop: 'none',
    settings: { holdDuration: 650 },
    async run(page, rec) {
      const { width } = PROMO_VIEW;
      // No closer than this: the whole width of the window stays in the picture.
      await warm(page, rec, '#link-hypertext', 'hypertext.html');
      await warm(page, rec, '#link-memex', 'memex.html');
      const memex = await linkPoint(page, '#link-memex');
      await rec.place(1130, 560);
      await sleep(800);

      await rec.start();
      rec.camera(1);
      await rec.wait(1200);
      rec.camera(1.15, width / 2, 0);
      await rec.move(memex.x, memex.y, 1100);
      await rec.wait(250);
      rec.caption('Click and hold a link', 2000);
      await holdOpen(rec);
      await rec.wait(700);
      await rec.move(620, 440, 700);
      rec.mark('thumbnail');
      await rec.wait(450);
      await rec.scroll(250, 1200);
      await rec.wait(800);

      // Float it.
      const float = await control(page, 'minimize');
      rec.camera(1.15, width / 2, 0);
      await rec.move(float.x, float.y, 850);
      await rec.wait(150);
      rec.caption('Float it beside the page', 2600);
      await rec.click();
      await rec.wait(700);
      // Its left border, in to where the article's text ends.
      const left = await control(page, 'left');
      await rec.move(left.x, left.y, 700);
      await rec.wait(150);
      await rec.down();
      await rec.wait(80);
      await rec.move(1024, left.y + 6, 1150, { arc: 0.02, buttons: true });
      await rec.wait(80);
      await rec.up();
      await rec.wait(200);
      rec.camera(1);

      // Read on, with the tile beside the text.
      await rec.move(840, 600, 700);
      await rec.wait(100);
      await rec.scroll(360, 1500);
      await rec.wait(900);

      // Shrink it.
      const border = await control(page, 'left');
      rec.camera(1.15, width / 2, 0);
      await rec.move(border.x, border.y, 750);
      await rec.wait(150);
      rec.caption('Double-click a border to shrink it', 2100);
      await rec.doubleClick();
      await rec.wait(1000);

      // A second link, looked at and closed with a click outside.
      const hypertext = await linkPoint(page, '#link-hypertext');
      rec.camera(1.15, width / 2, 0);
      await rec.move(hypertext.x, hypertext.y, 850);
      await rec.wait(150);
      await holdOpen(rec);
      await rec.wait(700);
      await rec.move(1270, 470, 900);
      await rec.wait(700);
      await rec.click();
      await rec.wait(500);

      // Bring the first back, then close it.
      const thumb = await control(page, 'thumbnail');
      rec.camera(1.15, width / 2, 0);
      await rec.move(thumb.x, thumb.y, 800);
      await rec.wait(150);
      rec.caption('Click it to bring it back', 2000);
      await rec.click();
      await rec.wait(1200);
      const close = await control(page, 'close');
      await rec.move(close.x, close.y, 600);
      await rec.wait(150);
      await rec.click();
      await rec.wait(150);
      rec.camera(1);
      await rec.move(1130, 480, 900);
      await rec.wait(1300);
    },
  },

  // 01 Open: Esc, then click and hold a link: the ring fills and the peek opens.
  hold: {
    site: 'margin',
    file: 'article.html',
    settings: { holdDuration: 650 },
    async run(page, rec) {
      await page.evaluate(() => scrollTo(0, 240));
      await warm(page, rec, '#link-hypertext', 'hypertext.html');
      const link = await linkPoint(page, '#link-hypertext');
      const rest = { x: 860, y: 610 };
      // Opened with Shift+click: a mouse hold would leave the link focused,
      // and Esc would then show its focus ring.
      await preShift(page, rec, link);
      await peekBox(page, 'hypertext.html');
      await rec.place(rest.x, rest.y);
      await sleep(1600);

      await rec.start();
      rec.camera(1);
      await rec.wait(500);
      await rec.press('Escape', 'Esc');
      await rec.wait(450);
      rec.camera(1.5, VIEW.width / 2, link.y); // on the text column, so no line is cut
      await rec.move(link.x, link.y, 1000);
      await rec.wait(300);
      await holdOpen(rec);
      await rec.wait(500);
      await rec.move(rest.x, rest.y, 1000);
      await rec.wait(1300);
    },
  },

  // 03 Float: float the sheet into a tile, keep scrolling the page, shrink the
  // tile to a thumbnail and click it back.
  tiles: {
    site: 'margin',
    file: 'article.html',
    loop: 'crossfade',
    async run(page, rec) {
      await page.evaluate(() => scrollTo(0, 240));
      const memex = await linkPoint(page, '#link-memex');
      await preShift(page, rec, memex);
      await peekBox(page, 'memex.html');
      await rec.place(860, 610);
      await sleep(1600);

      await rec.start();
      rec.camera(1);
      await rec.wait(500);
      const float = await control(page, 'minimize');
      rec.camera(1.7, float.x - 80, float.y + 60);
      await rec.move(float.x, float.y, 950);
      await rec.wait(200);
      await rec.click();
      await rec.wait(250);
      rec.camera(1);
      await rec.move(420, 470, 900);
      await rec.wait(250);
      await rec.scroll(380, 1300);
      await rec.wait(250);
      const shrink = await control(page, 'minimize');
      rec.camera(1.6, shrink.x - 120, shrink.y + 90);
      await rec.move(shrink.x, shrink.y, 900);
      await rec.wait(150);
      await rec.click();
      await rec.wait(700);
      const thumb = await control(page, 'thumbnail');
      await rec.move(thumb.x, thumb.y, 650);
      await rec.wait(150);
      await rec.click();
      await rec.wait(250);
      rec.camera(1);
      await rec.move(430, 520, 900);
      await rec.wait(900);
    },
  },

  // 04 Same site: a peek of a page on the site itself; a link inside stays in
  // the peek, and the peek's own Back brings the first page back.
  'same-site': {
    site: 'guide',
    file: 'memex.html',
    async run(page, rec) {
      const link = await linkPoint(page, 'a[href="hypertext.html"]');
      await preShift(page, rec, link);
      await peekBox(page, 'hypertext.html');
      await sleep(1200);
      // Once round first, so the start (Forward lit) matches the end.
      const xan = await linkPoint(frameOf(page, 'hypertext.html'), 'a[href="xanadu.html"]');
      await page.mouse.click(xan.x, xan.y);
      await sleep(1200);
      const back = await control(page, 'back');
      await page.mouse.click(back.x, back.y);
      await sleep(1200);
      await rec.place(back.x, back.y);
      await sleep(400);

      await rec.start();
      rec.camera(1);
      await rec.wait(600);
      rec.camera(1.5, xan.x + 40, xan.y - 120);
      await rec.move(xan.x, xan.y, 1000);
      await rec.wait(200);
      await rec.click();
      await rec.wait(450);
      rec.camera(1);
      await rec.wait(1100);
      rec.camera(1.9, back.x + 230, back.y + 120);
      await rec.move(back.x, back.y, 900);
      await rec.wait(200);
      await rec.click();
      await rec.wait(550);
      rec.camera(1);
      await rec.wait(1600);
    },
  },

  // 05 Resize: drag the sheet's corner in, then back out.
  resize: {
    site: 'margin',
    file: 'article.html',
    async run(page, rec) {
      await page.evaluate(() => scrollTo(0, 240));
      const memex = await linkPoint(page, '#link-memex');
      await preShift(page, rec, memex);
      await peekBox(page, 'memex.html');
      const rest = { x: 860, y: 560 };
      await rec.place(rest.x, rest.y);
      await sleep(1600);

      await rec.start();
      rec.camera(1);
      await rec.wait(500);
      const corner = await control(page, 'corner');
      const c = { x: corner.x - 2, y: corner.y - 2 };
      rec.camera(1.35, c.x - 190, c.y - 160);
      await rec.move(c.x, c.y, 950);
      await rec.wait(200);
      await rec.down();
      await rec.wait(120);
      await rec.move(c.x - 150, c.y - 95, 1100, { arc: 0.03, buttons: true });
      await rec.wait(450);
      await rec.move(c.x, c.y, 1100, { arc: -0.03, buttons: true });
      await rec.wait(120);
      await rec.up();
      await rec.wait(200);
      rec.camera(1);
      await rec.move(rest.x, rest.y, 1000);
      await rec.wait(1100);
    },
  },

  // 06 Dark sites: a dark page's peek opens dark (its colour remembered from
  // an earlier peek).
  dark: {
    site: 'sky',
    file: 'sky.html',
    colorScheme: 'dark',
    async run(page, rec) {
      await page.evaluate(() => scrollTo(0, 120));
      const link = await linkPoint(page, '#link-geminids');
      // An earlier visit, so Arc Peek knows the site is dark.
      await preShift(page, rec, link);
      await peekBox(page, 'geminids.html');
      await sleep(1500);
      await page.keyboard.press('Escape');
      await sleep(600);
      await preShift(page, rec, link);
      await peekBox(page, 'geminids.html');
      const rest = { x: 860, y: 600 };
      await rec.place(rest.x, rest.y);
      await sleep(1600);

      await rec.start();
      rec.camera(1);
      await rec.wait(900);
      await rec.press('Escape', 'Esc');
      await rec.wait(650);
      rec.camera(1.6, link.x + 40, link.y);
      await rec.move(link.x, link.y, 950);
      await rec.wait(150);
      await shiftClick(rec);
      await rec.wait(120);
      rec.camera(1);
      await rec.move(rest.x, rest.y, 1000);
      await rec.wait(1800);
    },
  },

  // 07 Settings: change the animation and the background; the preview shows
  // each, then they go back to how they were.
  settings: {
    address: 'Arc Peek: Link preview',
    url: ({ extId }) => `chrome-extension://${extId}/options.html`,
    async run(page, rec) {
      await page.evaluate(() => scrollTo(0, 470));
      await sleep(300);
      const tab = async (name) => {
        const b = await page.getByRole('tab', { name, exact: true }).boundingBox();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      };
      const [grow, slide, dim, blur] = [await tab('Grow'), await tab('Slide up'), await tab('Dark'), await tab('Blur')];
      const rest = { x: 470, y: 470 };
      await rec.place(rest.x, rest.y);
      await sleep(300);

      // The card fills the frame at rest; the camera goes closer for each click.
      const card = { x: 576, y: 355 };
      await rec.start();
      rec.camera(1.05, card.x, card.y);
      await rec.wait(600);
      rec.camera(1.6, grow.x - 120, grow.y - 170);
      await rec.move(grow.x, grow.y, 900);
      await rec.wait(150);
      await rec.click();
      await rec.wait(1000);
      await rec.move(dim.x, dim.y, 650);
      await rec.wait(120);
      await rec.click();
      await rec.wait(800);
      await rec.move(slide.x, slide.y, 650);
      await rec.wait(120);
      await rec.click();
      await rec.wait(1000);
      await rec.move(blur.x, blur.y, 600);
      await rec.wait(120);
      await rec.click();
      await rec.wait(400);
      rec.camera(1.05, card.x, card.y);
      await rec.move(rest.x, rest.y, 1000);
      await rec.wait(1000);
    },
  },
};

const server = await startServer();
const only = process.argv.slice(2);
const TAKES = Number(process.env.TAKES ?? 2);
/** Recorded this many times slower than it plays (see Recorder). */
const SLOW = Number(process.env.SLOW ?? 3);
for (const [name, scene] of Object.entries(SCENES)) {
  if (only.length && !only.includes(name)) continue;
  // A busy machine drops frames: take the scene again until it's smooth
  // (closing a peek stalls the page for about 0.27 s on its own).
  for (let take = 1; ; take++) {
    const view = scene.view ?? VIEW;
    const stats = await session({ server, view, colorScheme: scene.colorScheme ?? 'light', settings: { ...BASE_SETTINGS, ...scene.settings } }, async (page, ctx) => {
      await page.goto(scene.file ? server.url(scene.site, scene.file) : scene.url(ctx));
      await page.evaluate(() => document.fonts.ready);
      await sleep(500);
      const rec = new Recorder(page, path.join(RAW, name), { view, slow: SLOW });
      await scene.run(page, rec, ctx);
      const address = scene.address ?? (scene.file ? `${HOSTS[scene.site]}/${scene.file}` : '');
      return rec.stop({ address, theme: scene.colorScheme ?? 'light', loop: scene.loop ?? 'same', layout: scene.layout ?? 'clip' });
    });
    const fps = stats.frames / stats.seconds;
    console.log(name, `take ${take}: ${stats.frames} frames, ${stats.seconds.toFixed(1)} s, ${fps.toFixed(0)} fps, longest gap ${(stats.maxGap * 1000).toFixed(0)} ms`);
    if ((fps >= 50 && stats.maxGap < 0.4) || take >= TAKES) break;
  }
}
server.close();
