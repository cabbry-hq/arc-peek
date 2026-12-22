import { check, launch, serviceWorker, SHOTS_DIR, pressEscape } from './launch.mjs';
const [extDir] = process.argv.slice(2);
const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);
const extId = new URL(sw.url()).host;
const log = (...a) => console.log(...a);

// 1. Popup
const popup = await ctx.newPage();
await popup.setViewportSize({ width: 1024, height: 900 });
await popup.goto(`chrome-extension://${extId}/options.html`);
await popup.waitForTimeout(500);
await popup.screenshot({ path: SHOTS_DIR + '/ui-options.png', fullPage: true });
// choose Dark backdrop through the UI
await popup.getByText('Dark', { exact: true }).click();
await popup.waitForTimeout(300);
log('settings after Dark:', JSON.stringify(await sw.evaluate(() => chrome.storage.sync.get(null))));
await popup.close();

// 2. Peek with dark backdrop on a real page
const page = await ctx.newPage();
await page.goto('https://en.wikipedia.org/wiki/Arc_(web_browser)');
await page.waitForTimeout(1500);
const link = page.locator('p a[href*="/wiki/"]:visible').first();
const box = await link.boundingBox();
await page.keyboard.down('Shift');
await page.mouse.click(box.x + 5, box.y + box.height / 2);
await page.keyboard.up('Shift');
await page.waitForTimeout(3500);
await page.screenshot({ path: SHOTS_DIR + '/ui-peek-dark.png' });

// The shadow root is closed; the peek's iframe fills the stage, and Playwright
// can still reach it through the frame tree. Wikipedia peeked from Wikipedia
// is a direct peek: its frame holds the site itself, with no peek page around it.
const peekFrame = () => page.mainFrame().childFrames().find((f) => f.url().includes('/wiki/'));
const stageRect = async () => {
  const peek = peekFrame();
  const r = await (await peek.frameElement()).boundingBox();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
};
const before = await stageRect();

// 3. Resize by dragging the right edge inwards by 150px (panel shrinks by 300px)
const right = before.x + before.w;
await page.mouse.move(right, 450);
await page.mouse.down();
await page.mouse.move(right - 150, 450, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
const after = await stageRect();
const storedWidth = await sw.evaluate(async () => (await chrome.storage.sync.get('settings')).settings.width);
check('resize shrinks the peek by twice the drag', Math.abs(before.w - after.w - 300) <= 8, before.w, '->', after.w);
check('resize is saved', Math.abs(storedWidth - (after.w / 1400) * 100) <= 1.5, 'stored', storedWidth);
await page.screenshot({ path: SHOTS_DIR + '/ui-peek-resized.png' });

// 3a. Editing the address: its text never runs under the buttons beside it.
const cdp = await ctx.newCDPSession(page);
const boxOf = async (selector) => {
  // pierce: DOM.getDocument also walks closed shadow roots.
  const { root } = await cdp.send('DOM.getDocument', { depth: -1, pierce: true });
  const find = (node, test) => {
    if (test(node)) return node;
    for (const child of [...(node.shadowRoots ?? []), ...(node.children ?? [])]) {
      const found = find(child, test);
      if (found) return found;
    }
  };
  const peek = find(root, (node) => node.localName === 'arc-peek-view');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: peek.shadowRoots[0].nodeId, selector });
  const [x1, y1, x2, , , y2] = (await cdp.send('DOM.getBoxModel', { nodeId })).model.content;
  return { left: x1, right: x2, y: (y1 + y2) / 2 };
};
const resting = await boxOf('.address input');
await page.mouse.click((resting.left + resting.right) / 2, resting.y);
await page.waitForTimeout(200);
const [reload, text, more] = [await boxOf('.address .reload'), await boxOf('.address input:focus'), await boxOf('.address .more')];
check('the address being edited stays between its buttons', reload.right <= text.left && text.right <= more.left,
  reload.right, text.left, text.right, more.left);
await page.screenshot({ path: SHOTS_DIR + '/ui-address.png' });

// 3b. The frame around the sheet is part of it: clicks on the rim (top, and
//     the outer edge of the side) don't close the peek.
const openPeekCount = () => page.evaluate(() => document.querySelectorAll('arc-peek-view').length);
await page.mouse.click(after.x + after.w / 2, after.y - 5);
await page.mouse.click(after.x + after.w + 4, after.y + 200);
await page.waitForTimeout(300);
check('a click on the frame keeps the peek open', (await openPeekCount()) === 1);

// 4. No nested peeks: inside a peek, Shift+click and click-and-hold do nothing
//    special, and a plain click navigates within the peek.
const innerFrame = peekFrame;
const openCount = () => page.evaluate(() => document.querySelectorAll('arc-peek-view').length);
const innerLink = innerFrame().locator('p a[href*="/wiki/"]:visible').nth(2);
const ib = await innerLink.boundingBox();
const ix = ib.x + 5, iy = ib.y + ib.height / 2;
const innerHref = await innerLink.evaluate((a) => a.href);
await page.mouse.move(ix, iy);
await page.mouse.down();
await page.waitForTimeout(800);
const ringInside = await innerFrame().evaluate(() => document.querySelectorAll('arc-peek-hold').length);
await page.mouse.up(); // a plain click after all: navigates inside the peek
await page.waitForTimeout(2500);
check('no nested peek from a hold inside a peek', (await openCount()) === 1 && ringInside === 0, 'open', await openCount(), 'ring', ringInside);
check('a click inside the peek navigates the peek', innerFrame().url() === innerHref);
check('the page behind stays put', page.url().includes('Arc_(web_browser)'));
await page.screenshot({ path: SHOTS_DIR + '/ui-peek-inner-click.png' });

// 5. Esc closes the peek
await pressEscape(page);
await page.waitForTimeout(700);
check('Esc closes the peek', (await openCount()) === 0);

// 6. Hover + shortcut (command delivered as the background would)
const l2 = page.locator('p a[href*="/wiki/"]:visible').nth(5);
const b2 = await l2.boundingBox();
await page.mouse.move(b2.x + 5, b2.y + b2.height / 2);
await page.waitForTimeout(200);
await sw.evaluate(async () => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  await chrome.tabs.sendMessage(tab.id, { type: 'peek:hovered' });
});
await page.waitForTimeout(1500);
check('the shortcut peeks the hovered link', (await openCount()) === 1);
await pressEscape(page);
await page.waitForTimeout(600);
check('scroll lock released', await page.evaluate(() => document.documentElement.style.overflow === '' && document.body.style.overflow === ''));
check('header rule removed', (await sw.evaluate(() => chrome.declarativeNetRequest.getSessionRules())).length === 0);
await ctx.close();
