// Same-origin frame-buster: a peeked page on the host's own origin tries `top.location = self.location`.
import { launch, serviceWorker, SHOTS_DIR } from './launch.mjs';
const [extDir] = process.argv.slice(2);
const ctx = await launch(extDir);
await ctx.route('https://example.com/bust*', (r) => r.fulfill({ contentType: 'text/html',
  body: `<h1>buster page</h1><script>setTimeout(() => { if (top !== self) top.location = self.location.href; }, ${'300'});</script>` }));
await ctx.route('https://example.com/target-top', (r) => r.fulfill({ contentType: 'text/html', body: '<h1>top link</h1>' }));
await ctx.route('https://example.com/tl*', (r) => r.fulfill({ contentType: 'text/html',
  body: `<h1>has a _top link</h1><a id="t" target="_top" href="https://example.com/target-top" style="font-size:40px">go top</a>` }));
const page = await ctx.newPage();
page.on('console', (m) => { if (/sandbox|navigat|Unsafe|blocked/i.test(m.text())) console.log('   [console]', m.text().slice(0, 200)); });
async function run(target) {
  await page.goto('https://example.com/');
  await page.evaluate((href) => { const a = document.createElement('a'); a.id = 'p'; a.href = href; a.textContent = 'PEEK'; a.style.cssText = 'position:fixed;top:100px;left:100px;z-index:2147483647;font-size:40px;background:#ff0'; document.body.append(a); }, target);
  await page.click('#p', { modifiers: ['Shift'] });
  await page.waitForTimeout(2500);
  return { url: page.url(), peeks: await page.evaluate(() => [...document.querySelectorAll('arc-peek-view')].filter((h) => h.shadowRoot?.querySelector('dialog')?.open).length).catch(() => 'navigated') };
}
console.log('frame-buster   :', JSON.stringify(await run('https://example.com/bust')));
// A user click on a target=_top link inside the peek should still work.
const r = await run('https://example.com/tl');
const inner = page.frames().find((f) => f.url().startsWith('https://example.com/tl'));
if (inner) { await inner.click('#t'); await page.waitForTimeout(1500); }
console.log('_top user click:', JSON.stringify(r), '-> after click url', page.url());
await ctx.close();
