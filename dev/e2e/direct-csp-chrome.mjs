// Chromium: a peek of the host's own site, where the host's CSP sets
// frame-src without 'self' (as every github.com page does). The peek must
// show the page, logged in (SameSite cookies), with no step in the tab's
// history, and keep its own Back. Build first (`pnpm build`).
import http from 'node:http';
import { check, launch, OPEN_PEEKS } from './launch.mjs';

// GitHub's own headers, trimmed: its pages may frame only these two hosts,
// and refuse to be framed themselves.
const HEADERS = {
  'content-type': 'text/html',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; frame-src viewscreen.githubusercontent.com notebooks.githubusercontent.com; script-src 'unsafe-inline'",
  'x-frame-options': 'deny',
};
const cookies = [];
// A real server, not ctx.route: the extension's header rule never sees a
// response Playwright fulfills, so the site's own headers would refuse it.
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname !== '/repo') cookies.push(`${pathname} ${req.headers.cookie ?? ''}`);
  const body = {
    '/repo': '<title>repo</title><a id="l" href="/commit" style="position:fixed;top:20px;left:30px">commit</a>',
    '/commit': '<title>commit</title><h1>commit</h1><a id="next" href="/tree">tree</a>',
    '/tree': '<title>tree</title><h1>tree</h1>',
  }[pathname] ?? '<title>?</title>';
  res.writeHead(200, HEADERS).end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const ctx = await launch(process.argv[2]);
try {
  await ctx.addCookies([{ name: 'session', value: 'yes', url: origin, sameSite: 'Lax' }]);
  const page = await ctx.newPage();
  const blocked = [];
  page.on('console', (m) => /violates the following Content Security Policy directive: "frame-src/.test(m.text()) && blocked.push(m.text()));
  await page.goto(`${origin}/repo`);
  const tabSteps = await page.evaluate(() => history.length);
  const windows = ctx.pages().length;
  await page.click('#l', { modifiers: ['Shift'] });
  await page.waitForTimeout(2500);
  const frame = (path) => page.frames().find((f) => f.url() === `${origin}${path}`);
  check('the peek stays open', (await page.evaluate(OPEN_PEEKS)) === 1);
  check('it shows the page', !!frame('/commit'), page.frames().map((f) => f.url()).join(' '));
  check('the host page\'s frame-src did not refuse it', blocked.length === 0, blocked[0]?.slice(0, 120));
  check('no window opened instead', ctx.pages().length === windows, ctx.pages().length);
  check('logged in: the SameSite cookie went along', cookies[0] === '/commit session=yes', JSON.stringify(cookies));
  check('no step in the tab\'s history', (await page.evaluate(() => history.length)) === tabSteps);

  await frame('/commit')?.click('#next');
  await page.waitForTimeout(1500);
  // The host's frame-src refuses the frame's own load; a new frame takes it.
  check('a link in the peek opens in it', !!frame('/tree') && !frame('/commit'), page.frames().map((f) => f.url()).join(' '));
  check('still logged in there', cookies.includes('/tree session=yes'), JSON.stringify(cookies));
  await frame('/tree')?.evaluate(() => history.back());
  await page.waitForTimeout(1500);
  check('Back in the peek returns to the first page', !!frame('/commit') && !frame('/tree'), page.frames().map((f) => f.url()).join(' '));
  check('still no step in the tab\'s history', (await page.evaluate(() => history.length)) === tabSteps);
  check('the host page stayed', page.url() === `${origin}/repo`, page.url());
} finally {
  await ctx.close();
  server.close();
}
