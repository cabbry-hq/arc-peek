import type { Browser } from 'wxt/browser';
import { storage } from '#imports';
import type { ToBackground, ToContent } from '@/utils/messages';
import { PEEK_PAGE_PATH } from '@/utils/messages';
import { getSettings, migrateLegacySettings } from '@/utils/settings';

/**
 * Why sites "refused to connect" before 1.4: the old rule matched the exact
 * link text with `urlFilter`, so any redirect (http -> https, example.com ->
 * www.example.com, a login hop, Google's /url?q= tracker), a #fragment, or a
 * non-ASCII URL slipped past it and the site's X-Frame-Options still applied.
 *
 * Now the rule is scoped to the tab instead of the URL: while a peek is open in
 * a tab, every sub-frame response in that tab has its anti-framing headers
 * removed, whatever URL it ends up on. The rule is removed when the peek
 * closes, the tab navigates, or the tab closes.
 *
 * Whatever still fails (ad blockers, http-only sites, COEP, frame-busting
 * scripts) is detected below and handed to a popup window, so a peek never
 * ends on a dead frame.
 */
const STRIPPED_RESPONSE_HEADERS = [
  'x-frame-options',
  'content-security-policy',
  // Not enforced, but would send the site a violation report about the peek.
  'content-security-policy-report-only',
];

/** After the first page has shown, only these errors mean "can't be embedded". */
const BLOCKED_ERRORS = new Set([
  'net::ERR_BLOCKED_BY_RESPONSE',
  'net::ERR_BLOCKED_BY_CSP',
  'net::ERR_BLOCKED_BY_ORB',
  'net::ERR_BLOCKED_BY_CLIENT',
  'net::ERR_TOO_MANY_REDIRECTS',
]);

const peekWindows = storage.defineItem<number[]>('session:peekWindows', { fallback: [] });

// One key per tab / frame (not one shared list) so concurrent events can't
// overwrite each other's writes.
const activeTabKey = (tabId: number) => `session:peek-tab:${tabId}` as const;
/** Set once anything has committed inside the peek page in frame `peekFrameId`. */
const committedKey = (tabId: number, peekFrameId: number) =>
  `session:peek-committed:${tabId}:${peekFrameId}` as const;
/**
 * Which frames are our peek pages. webNavigation.getFrame() doesn't report
 * chrome-extension:// frames inside web pages, so record them as they commit.
 */
const peekFrameKey = (tabId: number, frameId: number) =>
  `session:peek-frame:${tabId}:${frameId}` as const;
type PeekFrame = { id: string; url: string };

export default defineBackground(() => {
  // No popup: the toolbar icon opens the settings page in a tab (or focuses it).
  browser.action.onClicked.addListener(() => void browser.runtime.openOptionsPage());

  browser.runtime.onInstalled.addListener(async () => {
    await migrateLegacySettings();
    // Rules from an older version would have different ids/shape; start clean.
    const stale = await browser.declarativeNetRequest.getSessionRules();
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: stale.map((rule) => rule.id),
    });
    browser.contextMenus.removeAll(() => {
      browser.contextMenus.create({
        id: 'peek-link',
        title: 'Peek link',
        contexts: ['link', 'image'],
      });
    });
  });

  browser.runtime.onMessage.addListener((message: ToBackground, sender, sendResponse) => {
    handleMessage(message, sender).then(sendResponse, (error) => {
      console.error('[Arc Peek]', message.type, error);
      sendResponse(undefined);
    });
    return true; // keep the channel open for the async response
  });

  browser.webNavigation.onCommitted.addListener(async (details) => {
    // The page itself navigated away: its peeks are gone, so is the rule.
    if (details.frameId === 0) return releaseTab(details.tabId);
    if (!(await isActiveTab(details.tabId))) return;
    const wrapper = parsePeekPage(details.url);
    if (wrapper) {
      await storage.setItem<PeekFrame>(peekFrameKey(details.tabId, details.frameId), wrapper);
    } else if (await peekOwningFrame(details.tabId, details.parentFrameId)) {
      await storage.setItem(committedKey(details.tabId, details.parentFrameId), true);
    }
  });

  browser.webNavigation.onErrorOccurred.addListener(async (details) => {
    const { tabId, frameId } = details;
    if (frameId === 0 || !(await isActiveTab(tabId))) return;

    // The peek page itself failed to load (e.g. the host page requires COEP).
    const wrapper = parsePeekPage(details.url);
    if (wrapper) return reportBlocked(tabId, wrapper.id, wrapper.url);

    const peek = await peekOwningFrame(tabId, details.parentFrameId);
    if (!peek) return;
    if (!(await storage.getItem(committedKey(tabId, details.parentFrameId)))) {
      // Nothing has shown yet: whatever the error, the peek would stay empty.
      // Use the original link (it may be http:// that we tried over https://).
      return reportBlocked(tabId, peek.id, peek.url);
    }
    // The user navigated inside a working peek and the next page refused.
    if (BLOCKED_ERRORS.has(details.error)) await reportBlocked(tabId, peek.id, details.url);
  });

  browser.tabs.onRemoved.addListener((tabId) => releaseTab(tabId));
  browser.windows.onRemoved.addListener(async (windowId) => {
    const ids = await peekWindows.getValue();
    if (ids.includes(windowId)) await peekWindows.setValue(ids.filter((id) => id !== windowId));
  });

  browser.commands.onCommand.addListener((command, tab) => {
    if (command === 'peek-hovered-link' && tab?.id != null) {
      // Every frame hears it; only the one under the pointer has a hovered link.
      browser.tabs.sendMessage(tab.id, { type: 'peek:hovered' } satisfies ToContent).catch(() => {});
    }
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    const url = info.linkUrl ?? info.srcUrl;
    if (info.menuItemId !== 'peek-link' || !url || !isWebUrl(url) || tab?.id == null) return;
    const delivered = await sendToTab(tab.id, { type: 'peek:open', url });
    if (!delivered) await openPeekWindow(url, tab.windowId);
  });
});

async function handleMessage(message: ToBackground, sender: Browser.runtime.MessageSender) {
  const tabId = sender.tab?.id;
  switch (message.type) {
    case 'peek:prepare':
      if (tabId != null) await allowFramingInTab(tabId);
      return true;
    case 'peek:release':
      if (tabId != null) await releaseTab(tabId);
      return true;
    case 'peek:relay-open':
      if (tabId == null || !isWebUrl(message.url)) return false;
      // No content script in the top frame (e.g. a restricted page): use a window.
      if (!(await sendToTab(tabId, { type: 'peek:open', url: message.url, instant: message.instant }))) {
        await openPeekWindow(message.url, sender.tab?.windowId);
      }
      return true;
    case 'peek:escape':
      if (tabId == null) return false;
      return sendToTab(tabId, { type: 'peek:close-top' });
    case 'peek:upgrade-timeout': {
      // The peek page timed this itself: an http-only site can hang on the
      // https attempt instead of failing. (Arming a timer on onBeforeNavigate
      // raced with recording the peek page on onCommitted.)
      if (tabId == null || sender.frameId == null || !sender.url) return false;
      const peek = parsePeekPage(sender.url);
      if (!peek || !(await isActiveTab(tabId))) return false;
      if (await storage.getItem(committedKey(tabId, sender.frameId))) return false;
      await reportBlocked(tabId, peek.id, peek.url);
      return true;
    }
    case 'peek:frame-blank': {
      // A frame-busting page hid itself. Find which peek the sender belongs to.
      if (tabId == null || sender.frameId == null || !sender.url) return false;
      const frame = await browser.webNavigation
        .getFrame({ tabId, frameId: sender.frameId })
        .catch(() => null);
      const peek = frame ? await peekOwningFrame(tabId, frame.parentFrameId) : null;
      if (peek) await reportBlocked(tabId, peek.id, sender.url);
      return true;
    }
    case 'peek:open-window':
      if (!isWebUrl(message.url)) return false;
      await openPeekWindow(message.url, sender.tab?.windowId);
      return true;
    case 'peek:window-escape': {
      const windowId = sender.tab?.windowId;
      if (windowId != null && (await peekWindows.getValue()).includes(windowId)) {
        await browser.windows.remove(windowId);
      }
      return true;
    }
  }
}

/** Session rule ids are per extension, and tab ids are unique per session. */
const ruleIdForTab = (tabId: number) => tabId;

async function allowFramingInTab(tabId: number) {
  const id = ruleIdForTab(tabId);
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          responseHeaders: STRIPPED_RESPONSE_HEADERS.map((header) => ({
            header,
            operation: 'remove',
          })),
          // Facebook (and others) refuse on the server when a page is requested
          // as an iframe. Ask the same way a tab would.
          requestHeaders: [{ header: 'sec-fetch-dest', operation: 'set', value: 'document' }],
        },
        condition: { tabIds: [tabId], resourceTypes: ['sub_frame'] },
      },
    ],
  });
  await storage.setItem(activeTabKey(tabId), true);
}

async function releaseTab(tabId: number) {
  await browser.declarativeNetRequest
    .updateSessionRules({ removeRuleIds: [ruleIdForTab(tabId)] })
    .catch(() => {});
  const all = await browser.storage.session.get(null);
  const prefixes = [`peek-committed:${tabId}:`, `peek-frame:${tabId}:`];
  const keys = Object.keys(all).filter((key) => prefixes.some((p) => key.startsWith(p)));
  await browser.storage.session.remove([...keys, `peek-tab:${tabId}`]);
}

async function isActiveTab(tabId: number) {
  return tabId >= 0 && (await storage.getItem<boolean>(activeTabKey(tabId))) === true;
}

/** If `frameId` is one of our peek pages, which peek is it? */
async function peekOwningFrame(tabId: number, frameId: number) {
  if (frameId < 0) return null;
  return storage.getItem<PeekFrame>(peekFrameKey(tabId, frameId));
}

/**
 * The page decides (window or message). If it can't be reached, the tab was
 * closed or navigated away, which also aborts its frames; do nothing then.
 */
async function reportBlocked(tabId: number, peekId: string, url: string) {
  await sendToTab(tabId, { type: 'peek:blocked', peekId, url });
}

/** Send to the tab's top frame. Resolves false when no content script answered. */
async function sendToTab(tabId: number, message: ToContent): Promise<boolean> {
  try {
    await browser.tabs.sendMessage(tabId, message, { frameId: 0 });
    return true;
  } catch {
    return false;
  }
}

function parsePeekPage(frameUrl: string): PeekFrame | null {
  if (!frameUrl.startsWith(browser.runtime.getURL(PEEK_PAGE_PATH))) return null;
  const params = new URL(frameUrl).searchParams;
  const id = params.get('id');
  const url = params.get('u');
  return id && url ? { id, url } : null;
}

function isWebUrl(url: string) {
  return /^https?:\/\//i.test(url);
}

/**
 * Last resort for sites that can't be embedded: a chromeless popup window
 * centred on the current window, using the same size as the peek. Escape
 * closes it (see the content script).
 */
async function openPeekWindow(url: string, parentWindowId?: number) {
  if (!isWebUrl(url)) return;
  const { width, height } = await getSettings();
  const parent = await (parentWindowId != null
    ? browser.windows.get(parentWindowId)
    : browser.windows.getLastFocused()
  ).catch(() => null);

  const bounds: Browser.windows.CreateData = {};
  if (parent?.width && parent.height && parent.left != null && parent.top != null) {
    bounds.width = Math.round((parent.width * width) / 100);
    bounds.height = Math.round((parent.height * height) / 100);
    bounds.left = Math.round(parent.left + (parent.width - bounds.width) / 2);
    bounds.top = Math.round(parent.top + (parent.height - bounds.height) / 2);
  }

  const options: Browser.windows.CreateData = { url, type: 'popup', focused: true };
  // Chrome rejects bounds that are mostly off-screen (multi-monitor setups,
  // odd window states). A default-sized window beats no window.
  const created = await browser.windows
    .create({ ...options, ...bounds })
    .catch(() => browser.windows.create(options));
  if (created?.id != null) {
    await peekWindows.setValue([...(await peekWindows.getValue()), created.id]);
  }
}
