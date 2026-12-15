// Checks the paths that must end in a popup window instead of a dead frame.
import { check, launch, OPEN_PEEKS, serviceWorker, SHOTS_DIR } from './launch.mjs';
const [extDir] = process.argv.slice(2);
const ctx = await launch(extDir);
const sw = await serviceWorker(ctx);

async function peekFrom(host, target, { setup, expectWindow = true } = {}) {
  const page = await ctx.newPage();
  await page.goto(host);
  if (setup) await setup(page);
  await page.evaluate((href) => { const a = document.createElement('a'); a.id='p'; a.href=href; a.textContent='PEEK'; a.style.cssText='position:fixed;top:100px;left:100px;z-index:2147483647;font-size:40px;background:#ff0'; document.body.append(a); }, target);
  const t0 = Date.now();
  const popup = ctx.waitForEvent('page', { timeout: 15000 }).catch((e) => { console.log('   wait err', String(e.message).slice(0, 120)); return null; });
  await page.click('#p', { modifiers: ['Shift'] });
  const win = await popup;
  console.log('   waited', Date.now() - t0, 'ms');
  if (!win) console.log('   SW state:', JSON.stringify(await sw.evaluate(async () => ({ session: await chrome.storage.session.get(null), rules: (await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id), wins: (await chrome.windows.getAll()).length }))));
  if (win) await win.waitForLoadState('domcontentloaded').catch(() => {});
  const open = await page.evaluate(OPEN_PEEKS);
  console.log(target.padEnd(40), '=>', win ? `WINDOW ${win.url()}` : 'no window', '| peeks still open:', open);
  check(`${target} ${expectWindow ? 'falls back to a window' : 'stays in the peek'}`, expectWindow ? !!win && open === 0 : !win && open === 1);
  if (win) {
    // Esc inside the fallback window closes it.
    // The window may close between keydown and keyup, so a failed keyup is fine.
    await win.keyboard.press('Escape').catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    check('   esc closes the window', win.isClosed());
  }
  await page.close();
}

// 1. http-only site: https upgrade fails -> window with the original http URL
await peekFrom('https://example.com/', 'http://neverssl.com/');
if (process.env.ONLY) { await ctx.close(); process.exit(0); }
// 2. ad-blocker style block (simulated with a DNR block rule) -> window
await sw.evaluate(() => chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 999, priority: 2, action: { type: 'block' }, condition: { urlFilter: '||httpbin.org/html', resourceTypes: ['sub_frame'] } }] }));
await peekFrom('https://example.com/', 'https://httpbin.org/html');
await sw.evaluate(() => chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [999] }));
// 3. control: a normal site stays in the peek
await peekFrom('https://example.com/', 'https://en.wikipedia.org/wiki/Main_Page', { expectWindow: false });
await ctx.close();
