// Arc Peek in Firefox: open, header rule, Escape from inside the peek, the
// site's surface, the add-on's origin hidden from the site, the window
// fallback, click-and-hold, no nested peeks, the click after a hold.
//
//   pnpm build:firefox
//   (cd dev && python3 -m http.server 5180 --bind 127.0.0.1)
//   node dev/e2e/firefox.mjs .output/firefox-mv3
import { launchFirefox } from './gecko.mjs';
import { SHOTS_DIR } from './launch.mjs';

const [extDir = '.output/firefox-mv3'] = process.argv.slice(2);
const PAGE = 'http://127.0.0.1:5180/corners.html';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ESCAPE = '';

function check(label, ok, ...detail) {
  console.log(ok ? 'PASS' : 'FAIL', label, ...detail);
  if (!ok) process.exitCode = 1;
}

async function run(mode, prefs) {
  console.log(`\n# ${mode}`);
  const ff = await launchFirefox(extDir, { prefs });
  try {
    const [top] = await ff.tree();
    const tab = top.context;
    await ff.bidi('browsingContext.setViewport', { context: tab, viewport: { width: 1440, height: 900 } });
    await ff.navigate(tab, PAGE);
    // The add-on's own page, to read its state (WebDriver can't open it itself).
    await ff.openExtensionPage('/options.html');
    const state = () =>
      ff.run(async () => ({
        windows: (await browser.windows.getAll()).length,
        // One per peek, and one all peeks share for the sites' service workers (WORKER_RULE_IDS).
        rules: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id < 2_147_483_000).length,
        workers: (await browser.declarativeNetRequest.getSessionRules()).filter((rule) => rule.id >= 2_147_483_000).length,
        surfaces: Object.keys((await browser.storage.local.get('peek-surfaces'))['peek-surfaces'] ?? {}),
      }));
    await ff.bidi('browsingContext.activate', { context: tab });

    /** The peek pages in the tab, each with the URLs of the frames inside it. */
    const peeks = async () =>
      (await ff.tree(tab))[0].children
        .filter((c) => c.url.startsWith('moz-extension://'))
        .map((c) => c.children.map((x) => x.url));
    const linkAt = (href) =>
      ff.evaluate(tab, (href) => {
        const r = document.querySelector(`a[href="${href}"]`).getClientRects()[0];
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, href);
    const closeWithEscape = async () => {
      await ff.key(tab, ESCAPE);
      await sleep(600);
    };

    // 1. Shift+click opens a peek, and the site loads inside it.
    let at = await linkAt('https://example.com/');
    await ff.click(tab, at.x, at.y, { shift: true });
    await sleep(3000);
    let open = await peeks();
    check('shift+click opens a peek showing the site', open.length === 1 && open[0][0] === 'https://example.com/', JSON.stringify(open));
    let s = await state();
    check('no fallback window', s.windows === 1, JSON.stringify(s));
    check('header rule installed while open', s.rules === 1 && s.workers === 1, JSON.stringify(s));
    check('the peeked page reports its surface', s.surfaces.includes('https://example.com'), s.surfaces);
    await ff.screenshot(tab, `${SHOTS_DIR}/firefox-${mode}-peek.png`);
    // The peek page's origin carries an id unique to this install: pages mustn't see it.
    const shown = (await ff.tree(tab))[0].children[0].children[0].context;
    const ancestors = await ff.evaluate(shown, () => [...(location.ancestorOrigins ?? [])]);
    check("the previewed page can't see the add-on's origin", !ancestors.some((o) => o.startsWith('moz-extension:')), JSON.stringify(ancestors));

    // 2. Escape with focus inside the previewed page closes the peek: only a
    //    frame that knows it is inside a peek asks the background to.
    await closeWithEscape();
    check('Escape inside the peeked page closes it', (await peeks()).length === 0);
    s = await state();
    check('header rule removed on close', s.rules === 0 && s.workers === 0, JSON.stringify(s));

    // 3. A site that refuses framing (X-Frame-Options: deny) still shows.
    at = await linkAt('https://github.com/wxt-dev/wxt');
    await ff.click(tab, at.x, at.y, { shift: true });
    await sleep(5000);
    open = await peeks();
    check('an X-Frame-Options site loads in the peek', open.length === 1 && open[0][0]?.startsWith('https://github.com/'), JSON.stringify(open));
    s = await state();
    check('...without a fallback window', s.windows === 1, JSON.stringify(s));
    await closeWithEscape();

    // 4. A page that can't load at all ends in a window, not a dead peek.
    at = await ff.evaluate(tab, () => {
      const a = Object.assign(document.createElement('a'), { href: 'https://no-such-host.invalid/', textContent: 'dead link' });
      a.style.cssText = 'position:fixed;left:600px;top:200px';
      document.body.append(a);
      const r = a.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    await ff.click(tab, at.x, at.y, { shift: true });
    await sleep(4000);
    s = await state();
    check('an unreachable link falls back to a window', (await peeks()).length === 0 && s.windows === 2, JSON.stringify(s));
    await ff.bidi('browsingContext.activate', { context: tab }); // the window took focus

    // 5. Click and hold a link.
    at = await linkAt('https://en.wikipedia.org/wiki/Hyperlink');
    await ff.click(tab, at.x, at.y, { holdMs: 1100 });
    await sleep(3000);
    open = await peeks();
    const url = (await ff.tree(tab))[0].url;
    check('click and hold opens a peek', open.length === 1, JSON.stringify(open));
    check('...and the page behind stays put', url === PAGE, url);
    await ff.screenshot(tab, `${SHOTS_DIR}/firefox-${mode}-hold.png`);

    // 6. No nested peeks: a hold inside the peeked page shows no ring and
    //    opens nothing; letting go is a plain click, which navigates the peek.
    const site = (await ff.tree(tab))[0].children[0].children[0].context;
    const inner = await ff.evaluate(site, () => {
      const a = [...document.querySelectorAll('p a[href*="/wiki/"]')].find((el) => el.getClientRects().length);
      a.scrollIntoView({ block: 'center' });
      const r = a.getClientRects()[0];
      return { x: r.x + 3, y: r.y + r.height / 2, href: a.href };
    });
    await ff.click(site, inner.x, inner.y, {
      holdMs: 1100,
      during: async () => {
        const rings = await ff.evaluate(site, () => document.querySelectorAll('arc-peek-hold').length);
        check('no hold ring inside a peek', rings === 0, rings);
      },
    });
    await sleep(2500);
    open = await peeks();
    check('no nested peek, and the click navigates the peek', open.length === 1 && open[0][0] === inner.href, JSON.stringify(open));
    await closeWithEscape();
    check('Escape closes the peek after a navigation inside it', (await peeks()).length === 0);

    // 7. After a peek opened by a hold (the button came up over the sheet),
    //    the next click on the page still completes: the drag of the link the
    //    hold left pressed is cancelled (hold.ts, staleDrag).
    at = await linkAt('https://example.com/');
    await ff.click(tab, at.x, at.y, { shift: true });
    await sleep(3000);
    check('a click after a hold-opened peek still peeks', (await peeks()).length === 1);
    await closeWithEscape();

    // 8. A hold whose release lands on the peek leaves no pointerup for the
    //    page: the click it would swallow never comes. Enter on a button and
    //    a script's click() afterwards must still reach the page.
    at = await linkAt('https://en.wikipedia.org/wiki/Hyperlink');
    await ff.click(tab, at.x, at.y, { holdMs: 1100 });
    await sleep(2500);
    check('a hold opens a peek again', (await peeks()).length === 1);
    await closeWithEscape();
    await ff.evaluate(tab, () => {
      const button = Object.assign(document.createElement('button'), { id: 'after-hold', textContent: 'count' });
      button.style.cssText = 'position:fixed;left:600px;top:260px';
      window.afterHoldClicks = 0;
      button.addEventListener('click', () => window.afterHoldClicks++);
      document.body.append(button);
      button.focus();
    });
    await ff.key(tab, ''); // Enter
    await sleep(300);
    await ff.evaluate(tab, () => document.getElementById('after-hold').click());
    const clicks = await ff.evaluate(tab, () => window.afterHoldClicks);
    check('after a hold, Enter and a script click still reach the page', clicks === 2, clicks);
  } catch (error) {
    check(`${mode}: ran to the end`, false, error.message);
  } finally {
    await ff.close();
  }
}

await run('firefox', {});
