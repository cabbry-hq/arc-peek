// http:// link whose https:// version never answers: expect a window after ~6s.
import { launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
const [extDir] = process.argv.slice(2);
const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);
await ctx.route('https://example.org/hang', () => {}); // never answers
await ctx.route('http://example.org/hang', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>http only</h1>' }));
const page = await ctx.newPage();
await page.goto('https://example.com/');
await page.evaluate(() => { const a = document.createElement('a'); a.id = 'p'; a.href = 'http://example.org/hang'; a.textContent = 'PEEK'; a.style.cssText = 'position:fixed;top:100px;left:100px;z-index:2147483647;font-size:40px;background:#ff0'; document.body.append(a); });
const t0 = Date.now();
await page.click('#p', { modifiers: ['Shift'] });
let result = 'no window';
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(250);
  const hit = await sw.evaluate(async () => (await chrome.windows.getAll()).some((w) => w.type === 'popup'));
  if (hit) { result = `popup window after ${Date.now() - t0}ms`; break; }
}
const open = await page.evaluate(() => [...document.querySelectorAll('arc-peek-view')].filter((h) => h.shadowRoot?.querySelector('dialog')?.open).length);
console.log(result, '| peeks open:', open);
await ctx.close();
