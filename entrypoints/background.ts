import type { Browser } from 'wxt/browser';
import { storage } from '#imports';
import type { ToBackground, ToContent } from '@/utils/messages';
import { PEEK_PAGE_PATH } from '@/utils/messages';
import { getSettings, migrateLegacySettings, writeSettings } from '@/utils/settings';
import { rememberSurface } from '@/utils/surfaces';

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
 * Not narrowed to requests the peek starts (excludedInitiatorDomains with the
 * host page's domain): that also covers its subdomains, so a GitHub page
 * peeked from GitHub would refuse every link clicked inside it.
 *
 * Trade-off: DNR can remove a header but not edit it, so the previewed page
 * loses its whole CSP, not just frame-ancestors, while it is in a peek.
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

/**
 * Firefox reports errors as "Error code <nsresult>". The ones the peek logic
 * tells apart, under Chrome's names.
 */
const FIREFOX_ERRORS: Record<string, string> = {
  // NS_BINDING_ABORTED. Firefox also reports it for every cross-origin frame
  // just before it moves the load to the site's own process, then commits.
  'Error code 2152398850': 'net::ERR_ABORTED',
  'Error code 2153381986': 'net::ERR_BLOCKED_BY_RESPONSE', // X-Frame-Options
  'Error code 2153381984': 'net::ERR_BLOCKED_BY_CSP', // CSP frame-ancestors
  'Error code 2152398879': 'net::ERR_TOO_MANY_REDIRECTS', // NS_ERROR_REDIRECT_LOOP
};

/** A navigation error under Chrome's name, whichever browser reported it. */
function netError(error: string) {
  return FIREFOX_ERRORS[error] ?? error;
}

// One key per tab / frame / window (not one shared list) so concurrent events
// can't overwrite each other's writes.
/** The id of the peek open in this tab, while its header rule is installed. */
const activeTabKey = (tabId: number) => `session:peek-tab:${tabId}` as const;
/** Set once anything has committed inside the peek page in frame `peekFrameId`. */
const committedKey = (tabId: number, peekFrameId: number) =>
  `session:peek-committed:${tabId}:${peekFrameId}` as const;
/** When the last navigation inside the peek page in frame `peekFrameId` started. */
const startedKey = (tabId: number, peekFrameId: number) =>
  `session:peek-started:${tabId}:${peekFrameId}` as const;
/**
 * Which frames are our peek pages. webNavigation.getFrame() doesn't report
 * chrome-extension:// frames inside web pages, so record them as they load.
 */
const peekFrameKey = (tabId: number, frameId: number) =>
  `session:peek-frame:${tabId}:${frameId}` as const;
/**
 * Fallback popup windows, so Escape can close them (and nothing else). The
 * value is the id of the tab the window was opened from.
 */
const peekWindowKey = (windowId: number) => `session:peek-window:${windowId}` as const;
type PeekFrame = { id: string; url: string };

export default defineBackground(() => {
  // No popup: the toolbar icon opens the settings page in a tab (or focuses it).
  browser.action.onClicked.addListener(() => {
    void browser.runtime.openOptionsPage();
    void dropOrphanRules();
  });

  // A rule whose peek is gone (its removal failed, or the worker stopped
  // mid-release) is dropped whenever the worker starts.
  void dropOrphanRules();

  browser.runtime.onInstalled.addListener(async () => {
    await migrateLegacySettings();
    // Rules from an older version would have different ids/shape; start clean.
    const stale = await browser.declarativeNetRequest.getSessionRules();
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: stale.map((rule) => rule.id),
    });
    await browser.contextMenus.removeAll();
    browser.contextMenus.create({
      id: 'peek-link',
      title: 'Peek link',
      contexts: ['link', 'image'],
    });
  });

  browser.runtime.onMessage.addListener((message: ToBackground, sender, sendResponse) => {
    handleMessage(message, sender).then(sendResponse, (error) => {
      console.error('[Arc Peek]', message.type, error);
      sendResponse(undefined);
    });
    return true; // keep the channel open for the async response
  });

  // Navigation events and peek messages for one tab run one at a time (see
  // inTab), so a peek page is recorded before its frame's first error or
  // commit is looked at, and a late release can't undo the next peek's prepare.
  browser.webNavigation.onBeforeNavigate.addListener((details) => {
    if (details.frameId === 0 || prerendering(details)) return;
    const { tabId, parentFrameId, timeStamp } = details;
    void inTab(tabId, async () => {
      if (await recordPeekPage(tabId, details.frameId, details.url)) return;
      // A navigation starting in a peek: a pending dismiss for an earlier abort
      // is stale (Firefox aborts each cross-origin frame once, then loads it again).
      if (await peekOwningFrame(tabId, parentFrameId)) {
        await storage.setItem(startedKey(tabId, parentFrameId), timeStamp);
      }
    });
  });

  browser.webNavigation.onCommitted.addListener((details) => {
    if (prerendering(details)) return; // a speculative page, not this tab's
    const { tabId, frameId } = details;
    void inTab(tabId, async () => {
      // The page itself navigated away: its peeks are gone, so is the rule.
      if (frameId === 0) return releaseIfActive(tabId);
      if (await recordPeekPage(tabId, frameId, details.url)) return;
      if (await peekOwningFrame(tabId, details.parentFrameId)) {
        await storage.setItem(committedKey(tabId, details.parentFrameId), true);
      }
    });
  });

  browser.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId === 0 || prerendering(details)) return;
    const { tabId } = details;
    const error = netError(details.error);
    void inTab(tabId, async () => {
      const active = await activePeekId(tabId);
      if (!active) return;

      // The peek page itself failed to load (e.g. the host page requires COEP).
      // Not an abort: Firefox aborts the peek page when a closing peek removes it.
      const wrapper = parsePeekPage(details.url);
      if (wrapper) {
        if (wrapper.id === active && error !== 'net::ERR_ABORTED') await reportBlocked(tabId, wrapper.id, wrapper.url);
        return;
      }

      const peek = await peekOwningFrame(tabId, details.parentFrameId);
      if (!peek) return;
      if (!(await storage.getItem(committedKey(tabId, details.parentFrameId)))) {
        // A download, an empty (204) response or a mailto:/app link aborts the
        // frame: the browser has handled it, and a window would do it again.
        // Nothing will show, so close the peek quietly. Wait a moment first: a
        // navigation that replaced this one also aborts it, then commits.
        // An http:// link is tried over https first, and a hanging attempt can
        // end aborted too: leave those to the upgrade timer, which opens the
        // original link in a window.
        if (error === 'net::ERR_ABORTED') {
          if (/^https:/i.test(peek.url)) {
            const abortedAt = details.timeStamp;
            setTimeout(() => void inTab(tabId, () => dismissIfEmpty(tabId, details.parentFrameId, peek.id, abortedAt)), 1000);
          }
          return;
        }
        // Nothing has shown yet: whatever the error, the peek would stay empty.
        // Use the original link (it may be http:// that we tried over https://).
        return reportBlocked(tabId, peek.id, peek.url);
      }
      // The user navigated inside a working peek and the next page refused.
      if (BLOCKED_ERRORS.has(error)) {
        await reportBlocked(tabId, peek.id, isWebUrl(details.url) ? details.url : peek.url);
      }
    });
  });

  browser.tabs.onRemoved.addListener((tabId) => void inTab(tabId, () => releaseIfActive(tabId)));
  browser.windows.onRemoved.addListener((windowId) => void storage.removeItem(peekWindowKey(windowId)));

  browser.commands.onCommand.addListener((command, tab) => {
    if (command === 'peek-hovered-link' && tab?.id != null) {
      // Every frame hears it; only the one under the pointer has a hovered link.
      browser.tabs.sendMessage(tab.id, { type: 'peek:hovered' } satisfies ToContent).catch(() => {});
    }
  });

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    const url = info.linkUrl ?? info.srcUrl;
    if (info.menuItemId !== 'peek-link' || !url || !isWebUrl(url)) return;
    if (tab?.id == null || tab.id < 0) return; // TAB_ID_NONE: e.g. a devtools page
    const delivered = await sendToTab(tab.id, { type: 'peek:open', url });
    if (!delivered) await openPeekWindow(url, tab);
  });
});

async function handleMessage(message: ToBackground, sender: Browser.runtime.MessageSender) {
  const tabId = sender.tab?.id ?? -1;
  const hasTab = tabId >= 0;
  // Only our own content scripts and pages can message us (there is no
  // externally_connectable), but only the top frame owns the tab's peek.
  const fromTop = hasTab && sender.frameId === 0;
  switch (message.type) {
    case 'settings:update':
      // The worker is the one writer, so two settings pages can't lose edits.
      return writeSettings(message.patch);
    case 'peek:prepare':
      if (!fromTop) return false;
      return inTab(tabId, () => allowFramingInTab(tabId, message.peekId));
    case 'peek:release':
      if (!fromTop) return false;
      return inTab(tabId, async () => {
        // Only the peek that installed the rule may remove it.
        if ((await activePeekId(tabId)) === message.peekId) await releaseTab(tabId);
        return true;
      });
    case 'peek:relay-open':
      if (!hasTab || !isWebUrl(message.url)) return false;
      // No content script in the top frame (e.g. a restricted page): use a window.
      if (!(await sendToTab(tabId, { type: 'peek:open', url: message.url, instant: message.instant }))) {
        await openPeekWindow(message.url, sender.tab);
      }
      return true;
    case 'peek:escape':
      if (!(await activePeekId(tabId))) return false;
      return sendToTab(tabId, { type: 'peek:close-top' });
    case 'peek:upgrade-timeout': {
      // The peek page timed this itself: an http-only site can hang on the
      // https attempt instead of failing.
      const frameId = sender.frameId;
      const peek = sender.url ? parsePeekPage(sender.url) : null;
      if (!hasTab || frameId == null || !peek) return false;
      return inTab(tabId, async () => {
        if ((await activePeekId(tabId)) !== peek.id) return false;
        if (await storage.getItem(committedKey(tabId, frameId))) return false;
        await reportBlocked(tabId, peek.id, peek.url);
        return true;
      });
    }
    case 'peek:frame-blank': {
      // A frame-busting page hid itself. Find which peek the sender belongs to.
      if (!hasTab || sender.frameId == null || !sender.url || !isWebUrl(sender.url)) return false;
      const frame = await browser.webNavigation
        .getFrame({ tabId, frameId: sender.frameId })
        .catch(() => null);
      const peek = frame ? await peekOwningFrame(tabId, frame.parentFrameId) : null;
      if (peek) await reportBlocked(tabId, peek.id, sender.url);
      return true;
    }
    case 'peek:depth': {
      // Firefox has no location.ancestorOrigins, so a frame asks here whether
      // it is inside a peek: 0 for the page the peek shows, 1 for a frame in
      // that page, and so on; null outside peeks.
      if (!hasTab || sender.frameId == null) return null;
      const start = sender.frameId;
      // In the tab's queue: after the peek page's own navigation is recorded.
      return inTab(tabId, async () => {
        if (!(await activePeekId(tabId))) return null; // most frames: no peek open
        let frameId = start;
        for (let depth = 0; frameId > 0 && depth < 32; depth++) {
          const frame = await browser.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
          if (!frame || frame.parentFrameId < 0) return null;
          if (await peekOwningFrame(tabId, frame.parentFrameId)) return depth;
          frameId = frame.parentFrameId;
        }
        return null;
      });
    }
    case 'peek:open-window':
      if (!fromTop || !isWebUrl(message.url)) return false;
      await openPeekWindow(message.url, sender.tab);
      return true;
    case 'peek:surface':
      // The origin comes from Chrome, not the message: a page can only speak for itself.
      // Nothing is kept from private windows.
      if (!sender.url || !isWebUrl(sender.url) || sender.tab?.incognito) return false;
      await rememberSurface(new URL(sender.url).origin, message.color);
      return true;
    case 'peek:window-escape': {
      // True if this was a fallback window (now closing); false tells the page
      // to stop asking.
      const windowId = sender.tab?.windowId;
      if (!fromTop || windowId == null || (await storage.getItem<number>(peekWindowKey(windowId))) == null) return false;
      await browser.windows.remove(windowId);
      return true;
    }
  }
}

/**
 * Runs `task` after every earlier task for the same tab has settled. The
 * queue lives in the worker's memory: a restart drops it, but a restart also
 * means nothing was in flight.
 */
const tabQueues = new Map<number, Promise<unknown>>();
function inTab<T>(tabId: number, task: () => Promise<T>): Promise<T> {
  const run = (tabQueues.get(tabId) ?? Promise.resolve()).then(task);
  const settled = run.catch(() => {});
  tabQueues.set(tabId, settled);
  void settled.then(() => {
    if (tabQueues.get(tabId) === settled) tabQueues.delete(tabId);
  });
  return run;
}

/** webNavigation also reports pages Chrome prerenders under the tab that may show them. */
function prerendering(details: { documentLifecycle?: string }) {
  return details.documentLifecycle === 'prerender';
}

/** Session rule ids are per extension and must be positive; a tab id fits. */
function ruleIdForTab(tabId: number) {
  return tabId;
}

/**
 * Installs the tab's header rule for peek `peekId`. Resolves false if Chrome
 * refused the rule: the peek then falls back instead of showing a dead frame.
 */
async function allowFramingInTab(tabId: number, peekId: string) {
  const id = ruleIdForTab(tabId);
  try {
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
  } catch (error) {
    console.error('[Arc Peek] could not install the header rule', error);
    return false;
  }
  try {
    await storage.setItem(activeTabKey(tabId), peekId);
  } catch (error) {
    // Without its owner recorded, no release would ever remove the rule.
    console.error('[Arc Peek] could not record the peek', error);
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [id] }).catch(() => {});
    return false;
  }
  return true;
}

/** Releases the tab only if a peek holds it: most navigations have none. */
async function releaseIfActive(tabId: number) {
  if (await activePeekId(tabId)) await releaseTab(tabId);
}

async function releaseTab(tabId: number) {
  try {
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleIdForTab(tabId)] });
  } catch (error) {
    // Forget the peek anyway: with no owner left, dropOrphanRules removes the
    // rule, now in a moment or when the worker next starts. (A kept owner
    // would make it skip the rule for good.)
    console.error('[Arc Peek] could not remove the header rule', error);
    setTimeout(() => void dropOrphanRules(), 5000);
  }
  const all = await browser.storage.session.get(null);
  const prefixes = [`peek-committed:${tabId}:`, `peek-frame:${tabId}:`, `peek-started:${tabId}:`];
  const keys = Object.keys(all).filter((key) => prefixes.some((p) => key.startsWith(p)));
  await browser.storage.session.remove([...keys, `peek-tab:${tabId}`]);
}

/** The peek open in this tab, or null. */
async function activePeekId(tabId: number) {
  if (tabId < 0) return null;
  const id = await storage.getItem(activeTabKey(tabId));
  return typeof id === 'string' ? id : null;
}

/**
 * If `url` is the peek page of the tab's open peek, remember which frame it
 * is in. A peek page that some other page embeds is not recorded.
 */
async function recordPeekPage(tabId: number, frameId: number, url: string) {
  const wrapper = parsePeekPage(url);
  if (!wrapper || wrapper.id !== (await activePeekId(tabId))) return false;
  await storage.setItem<PeekFrame>(peekFrameKey(tabId, frameId), wrapper);
  return true;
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
  return id && url && isWebUrl(url) ? { id, url } : null;
}

function isWebUrl(url: string) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/** Removes header rules for tabs with no peek recorded (see releaseTab). */
async function dropOrphanRules() {
  const rules = await browser.declarativeNetRequest.getSessionRules().catch(() => []);
  for (const rule of rules) {
    void inTab(rule.id, async () => {
      if (!(await activePeekId(rule.id))) {
        await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [rule.id] }).catch(() => {});
      }
    });
  }
}

/**
 * The peek's frame aborted before showing anything (see onErrorOccurred). If
 * it still hasn't, close the peek without a window, and keep the http upgrade
 * timer from opening one later.
 */
async function dismissIfEmpty(tabId: number, peekFrameId: number, peekId: string, abortedAt: number) {
  if ((await activePeekId(tabId)) !== peekId) return;
  if (await storage.getItem(committedKey(tabId, peekFrameId))) return;
  // Another navigation started after the abort: its own commit or error decides.
  if (((await storage.getItem<number>(startedKey(tabId, peekFrameId))) ?? 0) > abortedAt) return;
  await storage.setItem(committedKey(tabId, peekFrameId), true);
  await sendToTab(tabId, { type: 'peek:dismiss', peekId });
}

/**
 * Last resort for sites that can't be embedded: a chromeless popup window
 * centred on the current window, using the same size as the peek. Escape
 * closes it (see the content script).
 */
async function openPeekWindow(url: string, opener?: Browser.tabs.Tab) {
  if (!isWebUrl(url)) return;
  const { width, height } = await getSettings();
  const parent = await (opener?.windowId != null
    ? browser.windows.get(opener.windowId)
    : browser.windows.getLastFocused()
  ).catch(() => null);

  const bounds: Browser.windows.CreateData = {};
  if (parent?.width && parent.height && parent.left != null && parent.top != null) {
    bounds.width = Math.round((parent.width * width) / 100);
    bounds.height = Math.round((parent.height * height) / 100);
    bounds.left = Math.round(parent.left + (parent.width - bounds.width) / 2);
    bounds.top = Math.round(parent.top + (parent.height - bounds.height) / 2);
  }

  // A link from a private window opens in a private window.
  const incognito = opener?.incognito ?? parent?.incognito ?? false;
  const options: Browser.windows.CreateData = { url, type: 'popup', focused: true, incognito };
  // Chrome rejects bounds that are mostly off-screen (multi-monitor setups,
  // odd window states). A default-sized window beats no window.
  const created = await browser.windows
    .create({ ...options, ...bounds })
    .catch(() => browser.windows.create(options));
  if (created?.id != null) await storage.setItem(peekWindowKey(created.id), opener?.id ?? -1);
}
