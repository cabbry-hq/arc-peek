import { sendToBackground, type ToPeekPage } from '@/utils/messages';

/**
 * The peek page sits between the website the user is reading and the site
 * being previewed. It is an extension page, so the host page's CSP can't stop
 * it from loading, and it never has to be relaxed.
 */
/** How long an http:// link gets over https:// before it falls back to a window. */
const HTTP_UPGRADE_TIMEOUT_MS = 6000;

const params = new URLSearchParams(location.search);
const url = params.get('u');
// The colour the site painted last time. Checked: any page can load this one
// with a query string of its own.
const surface = params.get('bg');
if (surface && CSS.supports('color', surface)) document.documentElement.style.setProperty('--surface', surface);

// A direct peek (see PeekView.direct) only needs this page to load, so the
// background learns which frame is the peek's (its id stays with the frame).
// Then the frame moves on to the site, as a replacement: a step of its own
// would stay in the tab's history.
const direct = params.get('direct') === '1';

// Pages can load this page too, with a query string of their own; while a
// peek is open, what it loads would skip the site's protection against being
// framed. Only the frame the background recorded for an open peek goes on.
if (url && /^https?:\/\//i.test(url)) {
  void sendToBackground<boolean>({ type: 'peek:verify' }).catch(() => false).then((verified) => {
    if (!verified) return;
    if (direct) location.replace(url);
    else showSite(url);
  });
}

function showSite(url: string) {
  const frame = frameSite(url);
  // Back and Forward to a page the peek showed before (see peek:control).
  // Only once verified: a copy of this page some site embeds never listens.
  const peekId = params.get('id');
  browser.runtime.onMessage.addListener((message: ToPeekPage, _sender, sendResponse) => {
    if (message?.type !== 'peek:replace-site' || message.peekId !== peekId) return;
    if (!/^https?:\/\//i.test(message.url) || !frame.contentWindow) return;
    frame.contentWindow.location.replace(message.url);
    sendResponse(true);
  });
}

function frameSite(url: string) {
  const frame = document.createElement('iframe');
  frame.allow = 'fullscreen; autoplay; clipboard-write; encrypted-media; picture-in-picture';
  // In Firefox, this page's origin (moz-extension://<a random id per install>)
  // would show in the previewed page's location.ancestorOrigins: an id pages
  // could track the user by. No referrer hides it there ("null").
  frame.referrerPolicy = import.meta.env.FIREFOX ? 'no-referrer' : 'strict-origin-when-cross-origin';
  frame.title = URL.canParse(url) ? new URL(url).host : url;
  // This page is a secure context, so an http:// frame would be blocked as mixed
  // content. Try https; if the site has none, the background sees the network
  // error and falls back to a window with the original http:// URL.
  frame.src = url.replace(/^http:/i, 'https:');
  if (/^http:/i.test(url)) {
    // An http-only site can hang on https instead of failing. Ask the background
    // to fall back if nothing has shown by then.
    setTimeout(() => void sendToBackground({ type: 'peek:upgrade-timeout' }), HTTP_UPGRADE_TIMEOUT_MS);
  }
  document.body.append(frame);
  // Hand keyboard focus to the previewed page once it exists, unless the user
  // has moved it. Until then focus stays here, where the Escape handler below
  // can hear it.
  frame.addEventListener('load', () => {
    if (document.hasFocus() && document.activeElement === document.body) frame.focus();
  }, { once: true });
  // Focus that reaches this page (a tile brought to the front focuses its
  // frame) goes on to the site: keys belong there. This page may still list
  // the frame as its active element from before; focus() alone then does
  // nothing, so the frame is blurred first. A task later: during the focus
  // event, Chromium drops focus moved into another process's frame.
  window.addEventListener('focus', () => setTimeout(() => {
    if (!frame.isConnected || !document.hasFocus()) return;
    if (document.activeElement === frame) frame.blur();
    frame.focus();
  }));
  return frame;
}

// Focus is here before the previewed page loads, or if it has no content script.
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') void sendToBackground({ type: 'peek:escape' });
});
