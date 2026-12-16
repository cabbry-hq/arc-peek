// Peek each target from a neutral host page and report whether it rendered.
// usage: node targets.mjs <extensionDir> <label> [filter]
import { launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
import { TARGETS } from './sites.mjs';
import fs from 'node:fs';
import path from 'node:path';

const [extDir, label, filter] = process.argv.slice(2);
const outDir = path.join(SHOTS_DIR, label);
fs.mkdirSync(outDir, { recursive: true });


const targets = TARGETS.filter((t) => !filter || t.includes(filter));

const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);
const extId = new URL(sw.url()).host;

const results = [];
for (const target of targets) {
  const page = await ctx.newPage();
  const popups = [];
  const onPage = (p) => p !== page && popups.push(p);
  ctx.on('page', onPage);
  let result = 'no-peek';
  let detail = '';
  try {
    await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(400);
    await page.evaluate((href) => {
      const a = document.createElement('a');
      a.id = 'peek-me';
      a.href = href;
      a.textContent = 'PEEK ME';
      a.style.cssText = 'display:block;font-size:40px;padding:20px';
      document.body.prepend(a);
    }, target);
    await page.click('#peek-me', { modifiers: ['Shift'] });
    await page.waitForTimeout(9000);

    const frames = page.frames().filter((f) => f !== page.mainFrame());
    const peekPage = frames.find((f) => f.url().startsWith(`chrome-extension://${extId}/peek.html`));
    // New build: target is a child of peek.html. Old build: direct child of the page.
    const parent = peekPage ?? page.mainFrame();
    const targetFrame = parent.childFrames()[0];
    if (popups.length) {
      result = 'fallback-window';
      detail = popups[0].url();
    } else if (!targetFrame) {
      result = 'no-frame';
    } else {
      const url = targetFrame.url();
      if (url.startsWith('chrome-error://')) {
        result = 'REFUSED';
      } else {
        const text = await targetFrame
          .evaluate(() => (document.body?.innerText ?? '').trim().length)
          .catch(() => -1);
        result = text > 0 ? 'loaded' : 'blank';
        detail = `${url.slice(0, 70)} text=${text}`;
      }
    }
    await page.screenshot({ path: path.join(outDir, encodeURIComponent(target).slice(0, 80) + '.png') });
  } catch (e) {
    result = 'error';
    detail = String(e.message).split('\n')[0];
  }
  ctx.off('page', onPage);
  results.push({ target, result, detail });
  console.log(result.padEnd(16), target, detail ? `| ${detail}` : '');
  for (const p of popups) await p.close().catch(() => {});
  await page.close();
}

const counts = results.reduce((acc, r) => ((acc[r.result] = (acc[r.result] ?? 0) + 1), acc), {});
console.log('\nSUMMARY', label, JSON.stringify(counts));
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
await ctx.close();
