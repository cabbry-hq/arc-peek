// Firefox: a peek of the host's own site, where the host's CSP sets frame-src
// without 'self' (as every github.com page does). The peek must show the page,
// logged in (SameSite cookies), with no step in the tab's history, and keep its
// own Back. See direct-csp-chrome.mjs for Chromium.
import assert from 'node:assert/strict';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchFirefox } from './gecko.mjs';

const HEADERS = {
  'content-type': 'text/html',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; frame-src viewscreen.githubusercontent.com notebooks.githubusercontent.com",
  'x-frame-options': 'deny',
};
const cookies = [];
const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname !== '/repo') cookies.push(`${pathname} ${req.headers.cookie ?? ''}`);
  const body = {
    '/repo': '<title>repo</title><a id="l" href="/commit" style="position:fixed;top:20px;left:30px">commit</a>',
    '/commit': '<title>commit</title><h1>commit</h1><a id="next" href="/tree">tree</a>',
    '/tree': '<title>tree</title><h1>tree</h1>',
  }[pathname] ?? '<title>?</title>';
  res.writeHead(200, {
    ...HEADERS,
    ...(pathname === '/repo' && { 'set-cookie': 'session=yes; SameSite=Lax; Path=/' }),
  }).end(body);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const ff = await launchFirefox(process.argv[2] ?? '.output/firefox-mv3');
try {
  const [{ context }] = await ff.tree();
  const page = (fn, ...a) => ff.evaluate(context, fn, ...a);
  const frame = async () => (await ff.tree(context))[0].children[0];
  const where = async () => (await frame())?.url;
  const tabs = async () => (await ff.tree()).length;

  await ff.bidi('browsingContext.setViewport', { context, viewport: { width: 1440, height: 900 } });
  await ff.navigate(context, `${origin}/repo`);
  const start = await page(() => history.length);
  const windows = await tabs();
  await ff.click(context, 45, 30, { shift: true });
  await sleep(2000);
  assert.equal(await where(), `${origin}/commit`, 'the peek shows the page');
  assert.equal(await tabs(), windows, 'no window opened instead');
  assert.equal(cookies[0], '/commit session=yes', 'logged in: the SameSite cookie went along');
  assert.equal(await page(() => history.length), start, 'no step in the tab’s history');

  await ff.evaluate((await frame()).context, () => document.getElementById('next').click());
  await sleep(1500);
  assert.equal(await where(), `${origin}/tree`, 'a link in the peek opens in it');
  assert(cookies.includes('/tree session=yes'), 'still logged in there');
  await ff.evaluate((await frame()).context, () => history.back());
  await sleep(1500);
  assert.equal(await where(), `${origin}/commit`, 'Back in the peek returns to the first page');
  assert.equal(await page(() => history.length), start, 'still no step in the tab’s history');
  assert.equal(await page(() => location.pathname), '/repo', 'the host page stayed');
  console.log('PASS direct-csp (Firefox)');
} catch (error) {
  console.log('FAIL', error.message, JSON.stringify(cookies));
  console.log(JSON.stringify(await ff.tree(), null, 1).slice(0, 1500));
  console.log(ff.log().split('\n').filter((l) => /arc|csp|security|frame|error/i.test(l)).slice(-25).join('\n'));
  process.exitCode = 1;
} finally {
  await ff.close();
  server.close();
}
