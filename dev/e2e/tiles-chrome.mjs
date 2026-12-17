// Chromium half of the multi-tile focus check: two tiles of other sites (each
// inside the peek page), and a click into a field of the one behind brings
// it to the front with the field still focused, so typing lands there.
// Build first (`pnpm build`).
import { check, launch, SHOTS_DIR } from './launch.mjs';

const ctx = await launch(process.argv[2]);
try {
  const site = (name) => `<title>${name}</title><body style="margin:0;font:16px system-ui">
    <h1 style="margin:200px 40px">${name}</h1>
    <input id="field" style="position:fixed;top:0;right:0;width:30px;height:30px;margin:0;box-sizing:border-box">
    <div id="shadow-host" style="position:fixed;top:30px;right:0;width:30px;height:30px"></div>
    <script>
      document.getElementById('shadow-host').attachShadow({ mode: 'open' }).innerHTML =
        '<input id="inner" style="width:30px;height:30px;margin:0;box-sizing:border-box">';
    </script></body>`;
  await ctx.route('https://example.com/', (r) => r.fulfill({ contentType: 'text/html',
    body: '<a id="l" href="https://a.test/" style="position:fixed;top:20px;left:30px">peek</a>' }));
  await ctx.route('https://a.test/', (r) => r.fulfill({ contentType: 'text/html', body: site('A') }));
  await ctx.route('https://b.test/', (r) => r.fulfill({ contentType: 'text/html', body: site('B') }));
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('https://example.com/');
  const float = async (href) => {
    await page.evaluate((href) => { document.getElementById('l').href = href; }, href);
    await page.click('#l', { modifiers: ['Shift'] });
    await page.waitForTimeout(1800);
    await page.mouse.click(1274, 45); // sheet minimize
    await page.waitForTimeout(800);
  };
  await float('https://a.test/');
  await float('https://b.test/');
  const frameA = page.frames().find((f) => f.url() === 'https://a.test/');
  check('two cross-site tiles, A behind B', !!frameA && !!page.frames().find((f) => f.url() === 'https://b.test/'));
  await page.screenshot({ path: `${SHOTS_DIR}/tiles-chrome.png` });

  // A's fields sit down its right edge, where B (cascaded down-left) doesn't cover it.
  const typeInto = async (y, label, read) => {
    await page.mouse.click(1409, y);
    await page.waitForTimeout(400);
    await page.keyboard.type('hello');
    await page.waitForTimeout(200);
    const value = await frameA.evaluate(read);
    check(label, value === 'hello', JSON.stringify(value));
  };
  await typeInto(67, 'typing reaches the field in the tile brought forward', () => document.getElementById('field').value);
  // Back behind B (a click in B's strip left of A), then the field inside a shadow root.
  await page.mouse.click(640, 400);
  await page.waitForTimeout(400);
  check('a click in B takes focus from A', !(await frameA.evaluate(() => document.hasFocus())));
  await typeInto(97, 'and a field inside a shadow root', () => document.getElementById('shadow-host').shadowRoot.getElementById('inner').value);

  // A thumbnail in the top-right corner, then a new tile floats: it stays
  // clear of the thumbnail (233 × 188 at x 1191..1424, y 16..204), which
  // the user can still click.
  const second = await ctx.newPage();
  await second.setViewportSize({ width: 1440, height: 900 });
  await second.goto('https://example.com/');
  const floatIn = async (href) => {
    await second.evaluate((href) => { document.getElementById('l').href = href; }, href);
    await second.click('#l', { modifiers: ['Shift'] });
    await second.waitForTimeout(1800);
    await second.mouse.click(1274, 45); // sheet minimize
    await second.waitForTimeout(800);
  };
  await floatIn('https://a.test/');
  await second.mouse.click(1348, 34); // A's shrink
  await second.waitForTimeout(600);
  await floatIn('https://b.test/');
  const atThumb = await second.evaluate(() => {
    const hosts = [...document.querySelectorAll('arc-peek-view')];
    return hosts.indexOf(document.elementFromPoint(1307, 110));
  });
  check('a new tile leaves the thumbnail in the corner in reach', atThumb === 0, atThumb);
  // Another: it cascades from B (B's bar still shows above it), still clear
  // of the thumbnail.
  await floatIn('https://b.test/');
  await second.screenshot({ path: `${SHOTS_DIR}/tiles-chrome-cascade.png` });
  const hits = await second.evaluate(() => {
    const hosts = [...document.querySelectorAll('arc-peek-view')];
    return [[1307, 110], [1120, 30], [500, 400]].map(([x, y]) => hosts.indexOf(document.elementFromPoint(x, y)));
  });
  check('a third tile cascades, B still shows and the thumbnail stays in reach', hits.join() === '0,1,2', JSON.stringify(hits));
} finally {
  await ctx.close();
}
