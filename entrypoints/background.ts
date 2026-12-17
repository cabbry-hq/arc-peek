import type { Browser } from 'wxt/browser';
import { storage } from '#imports';
import type { FloatingPeek, ToBackground, ToContent } from '@/utils/messages';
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

/**
 * Sites with a service worker (x.com) can answer a page load from a copy the
 * worker kept, headers and all, including X-Frame-Options: DENY. The worker
 * refreshes that copy with its own fetch, which belongs to no tab, so the tab
 * rule above never sees it. While a peek is open, these rules clean the
 * worker's fetches from the peeked host too; the refused peek is loaded once
 * more (RETRY_AFTER_MS), from the cleaned copy.
 *
 * Narrower than the tab rule: the worker's copy outlives the peek and is what
 * the site shows in its own tabs, so it keeps its CSP unless that CSP forbids
 * framing.
 *
 * Fixed ids, so these must not be tab ids (see allowFramingInTab). Chrome
 * only: Firefox ties a worker's requests to no tab in the same way, but has no
 * header conditions.
 */
const WORKER_RULE_IDS = { frameOptions: 2_147_483_000, csp: 2_147_483_001 } as const;
const WORKER_RULE_ID_SET = new Set<number>(Object.values(WORKER_RULE_IDS));
/** How long a refused peek waits for the site's worker to refresh its copy. */
const RETRY_AFTER_MS = 1500;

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
// Separate from the document's frame/rule keys: a top-frame commit keeps it.
const floatingKey = (tabId: number) => `session:peek-floating:${tabId}` as const;
/** The actual page, not the extension wrapper. Survives worker suspension. */
const pageKey = (tabId: number) => `session:peek-page:${tabId}` as const;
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
 * Frames that show a site directly, with no peek page around them (see
 * PeekView.direct). The peek page's frame stands for its peek in the keys
 * above; for a direct peek, its own frame does.
 */
const directFrameKey = (tabId: number, frameId: number) =>
  `session:peek-direct:${tabId}:${frameId}` as const;
/** Set once peek `peekId` has been loaded a second time after a refusal. */
const retriedKey = (tabId: number, peekId: string) => `session:peek-retried:${tabId}:${peekId}` as const;
/** The host the tab's open peek shows, for the service worker rules. */
const hostKey = (tabId: number) => `session:peek-host:${tabId}` as const;
/**
 * Fallback popup windows, so Escape can close them (and nothing else). The
 * value is the id of the tab the window was opened from.
 */
const peekWindowKey = (windowId: number) => `session:peek-window:${windowId}` as const;
/** Fallback tabs opened in split view, so Escape can close them (and nothing else). */
const splitTabKey = (tabId: number) => `session:peek-split:${tabId}` as const;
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
      await reportLoading(tabId, details.frameId, true);
      // A navigation starting in a peek: a pending dismiss for an earlier abort
      // is stale (Firefox aborts each cross-origin frame once, then loads it again).
      const owner = await peekOfNavigation(tabId, details.frameId, parentFrameId);
      if (owner) await storage.setItem(startedKey(tabId, owner.slot), timeStamp);
    });
  });

  browser.webNavigation.onCommitted.addListener((details) => {
    if (prerendering(details)) return; // a speculative page, not this tab's
    const { tabId, frameId } = details;
    void inTab(tabId, async () => {
      // The page itself navigated away: its peeks are gone, so is the rule.
      if (frameId === 0) return releaseIfActive(tabId);
      if (await recordPeekPage(tabId, frameId, details.url)) return;
      const owner = await peekOfNavigation(tabId, frameId, details.parentFrameId);
      if (!owner) return;
      await storage.setItem(committedKey(tabId, owner.slot), true);
      await storage.setItem(pageKey(tabId), frameId);
      // Show the committed URL even if this document cannot run content
      // scripts. Its own script will report which history entries it can use.
      if (isWebUrl(details.url)) {
        await sendToTab(tabId, {
          type: 'peek:page', peekId: owner.peek.id,
          state: { url: details.url },
        });
      }
    });
  });

  browser.webNavigation.onCompleted.addListener((details) => {
    if (details.frameId === 0 || prerendering(details)) return;
    void inTab(details.tabId, () => reportLoading(details.tabId, details.frameId, false));
  });

  browser.webNavigation.onErrorOccurred.addListener((details) => {
    if (details.frameId === 0 || prerendering(details)) return;
    const { tabId } = details;
    const error = netError(details.error);
    void inTab(tabId, async () => {
      await reportLoading(tabId, details.frameId, false);
      const active = await activePeekId(tabId);
      if (!active) return;

      // The peek page itself failed to load (e.g. the host page requires COEP).
      // Not an abort: Firefox aborts the peek page when a closing peek removes it.
      const wrapper = parsePeekPage(details.url);
      if (wrapper) {
        if (wrapper.id === active && error !== 'net::ERR_ABORTED') await reportBlocked(tabId, wrapper.id, wrapper.url);
        return;
      }

      const owner = await peekOfNavigation(tabId, details.frameId, details.parentFrameId);
      if (!owner) return;
      const { peek, slot } = owner;
      if (!(await storage.getItem(committedKey(tabId, slot)))) {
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
            setTimeout(() => void inTab(tabId, () => dismissIfEmpty(tabId, slot, peek.id, abortedAt)), 1000);
          }
          return;
        }
        // Refused at once: maybe a copy the site's service worker kept. Its
        // own refresh has the headers removed now; load the peek once more.
        if (error === 'net::ERR_BLOCKED_BY_RESPONSE' && (await retryOnce(tabId, slot, peek.id))) return;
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

  browser.tabs.onRemoved.addListener((tabId) => {
    void inTab(tabId, async () => {
      await storage.removeItem(floatingKey(tabId));
      await releaseIfActive(tabId);
    });
    void storage.removeItem(splitTabKey(tabId));
  });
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
    if (!delivered) await openFallback(url, tab);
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
    case 'peek:restore':
      if (!fromTop || !sender.url || !isWebUrl(sender.url)) return null;
      return inTab(tabId, () => storage.getItem<FloatingPeek>(floatingKey(tabId)));
    case 'peek:save':
      if (!fromTop) return false;
      return inTab(tabId, async () => {
        if (await activePeekId(tabId) !== message.peekId) return false;
        if (!message.state) await storage.removeItem(floatingKey(tabId));
        else if (isWebUrl(message.state.url)) await storage.setItem(floatingKey(tabId), message.state);
        return true;
      });
    case 'peek:prepare':
      if (!fromTop || !isWebUrl(message.url)) return false;
      return inTab(tabId, async () => {
        const ready = await allowFramingInTab(tabId, message.peekId, message.url);
        // A failed restore has no active owner to clear its snapshot on close.
        if (!ready) await storage.removeItem(floatingKey(tabId));
        return ready;
      });
    case 'peek:release':
      if (!fromTop) return false;
      return inTab(tabId, async () => {
        // Only the peek that installed the rule may remove it.
        if ((await activePeekId(tabId)) === message.peekId) {
          await storage.removeItem(floatingKey(tabId));
          await releaseTab(tabId);
        }
        return true;
      });
    case 'peek:relay-open':
      if (!hasTab || !isWebUrl(message.url)) return false;
      // No content script in the top frame (e.g. a restricted page): use a window.
      if (!(await sendToTab(tabId, { type: 'peek:open', url: message.url, instant: message.instant }))) {
        await openFallback(message.url, sender.tab);
      }
      return true;
    case 'peek:page':
      if (!hasTab || !sender.frameId || !isWebUrl(message.state.url)) return false;
      return inTab(tabId, async () => {
        const peekId = await activePeekId(tabId);
        if (!peekId || sender.frameId !== await storage.getItem(pageKey(tabId))) return false;
        return sendToTab(tabId, { type: 'peek:page', peekId, state: message.state });
      });
    case 'peek:control':
      if (!fromTop || (message.action.type === 'replace' && !isWebUrl(message.action.url))) return false;
      return inTab(tabId, async () => {
        if (message.peekId !== await activePeekId(tabId)) return false;
        const frameId = await storage.getItem<number>(pageKey(tabId));
        if (!frameId || frameId < 0) return false;
        // Never broadcast or fall back to the top frame.
        return browser.tabs.sendMessage(tabId, {
          type: 'peek:control', action: message.action,
        } satisfies ToContent, { frameId }).catch(() => false);
      });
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
      const owner = frame ? await peekOfNavigation(tabId, sender.frameId, frame.parentFrameId) : null;
      if (owner) await reportBlocked(tabId, owner.peek.id, sender.url);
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
          if (await storage.getItem(directFrameKey(tabId, frameId))) return depth;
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
      await openFallback(message.url, sender.tab);
      return true;
    case 'peek:options':
      if (!fromTop) return false;
      await browser.runtime.openOptionsPage();
      return true;
    case 'peek:surface':
      // The origin comes from Chrome, not the message: a page can only speak for itself.
      // Nothing is kept from private windows.
      if (!sender.url || !isWebUrl(sender.url) || sender.tab?.incognito) return false;
      await rememberSurface(new URL(sender.url).origin, message.color);
      return true;
    case 'peek:window-escape': {
      // True if this was a fallback window or split tab (now closing); false
      // tells the page to stop asking.
      if (fromTop && (await storage.getItem<number>(splitTabKey(tabId))) != null) {
        await browser.tabs.remove(tabId);
        return true;
      }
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

/** inTab's queue for the worker rules, which every tab shares (no tab has this id). */
const WORKER_QUEUE = -2;

/** Session rule ids are per extension and must be positive; a tab id fits. */
function ruleIdForTab(tabId: number) {
  return tabId;
}

/**
 * Installs the tab's header rule for peek `peekId`, which shows `url`.
 * Resolves false if Chrome refused the rule: the peek then falls back instead
 * of showing a dead frame.
 */
async function allowFramingInTab(tabId: number, peekId: string, url: string) {
  const id = ruleIdForTab(tabId);
  // The worker rules' ids; a tab with one of them (a 1 in 10^9 chance) uses windows.
  if (WORKER_RULE_ID_SET.has(id)) return false;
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
  await storage.setItem(hostKey(tabId), new URL(url).hostname);
  await updateWorkerRules();
  return true;
}

/**
 * Points the service worker rules (see WORKER_RULE_IDS) at the hosts of the
 * peeks open now, or removes them when none is. Runs one at a time.
 */
function updateWorkerRules() {
  if (import.meta.env.FIREFOX) return Promise.resolve();
  return inTab(WORKER_QUEUE, async () => {
    const all = await browser.storage.session.get(null);
    const hosts = [
      ...new Set(
        Object.entries(all)
          // Only tabs with a peek still recorded as open.
          .filter(([key, value]) => key.startsWith('peek-host:') && typeof value === 'string' && `peek-tab:${key.slice(10)}` in all)
          .map(([, value]) => value as string),
      ),
    ];
    const removeRuleIds = Object.values(WORKER_RULE_IDS);
    if (hosts.length === 0) {
      await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds }).catch(() => {});
      return;
    }
    type Rule = Browser.declarativeNetRequest.Rule;
    // TAB_ID_NONE: requests that belong to no tab, like a service worker's.
    const condition: Rule['condition'] = {
      tabIds: [-1],
      requestDomains: hosts,
      resourceTypes: ['xmlhttprequest', 'other'],
    };
    const removeHeader = (header: string): Rule['action'] => ({
      type: 'modifyHeaders',
      responseHeaders: [{ header, operation: 'remove' }],
    });
    const frameOptions: Rule = {
      id: WORKER_RULE_IDS.frameOptions,
      priority: 1,
      action: removeHeader('x-frame-options'),
      condition,
    };
    const csp: Rule = {
      id: WORKER_RULE_IDS.csp,
      priority: 1,
      action: removeHeader('content-security-policy'),
      // Header conditions need Chrome 128; without them only frameOptions goes in.
      condition: { ...condition, responseHeaders: [{ header: 'content-security-policy', values: ['*frame-ancestors*'] }] },
    };
    try {
      await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules: [frameOptions, csp] });
    } catch {
      await browser.declarativeNetRequest
        .updateSessionRules({ removeRuleIds, addRules: [frameOptions] })
        .catch((error) => console.error('[Arc Peek] could not install the worker rules', error));
    }
  });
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
  const prefixes = [
    `peek-committed:${tabId}:`,
    `peek-frame:${tabId}:`,
    `peek-started:${tabId}:`,
    `peek-direct:${tabId}:`,
    `peek-retried:${tabId}:`,
  ];
  const keys = Object.keys(all).filter((key) => prefixes.some((p) => key.startsWith(p)));
  await browser.storage.session.remove([...keys, `peek-tab:${tabId}`, `peek-host:${tabId}`, `peek-page:${tabId}`]);
  await updateWorkerRules();
}

/** The peek open in this tab, or null. */
/** Drives the peek's loading bar, for the page it shows (not frames inside it). */
async function reportLoading(tabId: number, frameId: number, loading: boolean) {
  if (frameId !== await storage.getItem<number>(pageKey(tabId))) return;
  const peekId = await activePeekId(tabId);
  if (peekId) await sendToTab(tabId, { type: 'peek:loading', peekId, loading });
}

async function activePeekId(tabId: number) {
  if (tabId < 0) return null;
  const id = await storage.getItem(activeTabKey(tabId));
  return typeof id === 'string' ? id : null;
}

/**
 * If `url` is the peek page of the tab's open peek, remember which frame it
 * is in. A peek page that some other page embeds is not recorded. A direct
 * peek's frame moves on to the site, so it is recorded as that.
 */
async function recordPeekPage(tabId: number, frameId: number, url: string) {
  const wrapper = parsePeekPage(url);
  if (!wrapper || wrapper.id !== (await activePeekId(tabId))) return false;
  const { id, url: link, direct } = wrapper;
  await storage.setItem<PeekFrame>((direct ? directFrameKey : peekFrameKey)(tabId, frameId), { id, url: link });
  return true;
}

/** If `frameId` is one of our peek pages, which peek is it? */
async function peekOwningFrame(tabId: number, frameId: number) {
  if (frameId < 0) return null;
  return storage.getItem<PeekFrame>(peekFrameKey(tabId, frameId));
}

/**
 * The peek whose page navigates in frame `frameId`, if any: a direct peek's
 * own frame, or the frame inside a peek page. `slot` is the frame the peek's
 * keys (committedKey, startedKey) are stored under.
 */
async function peekOfNavigation(tabId: number, frameId: number, parentFrameId: number) {
  const direct = await storage.getItem<PeekFrame>(directFrameKey(tabId, frameId));
  if (direct) return { peek: direct, slot: frameId };
  const wrapped = await peekOwningFrame(tabId, parentFrameId);
  return wrapped ? { peek: wrapped, slot: parentFrameId } : null;
}

/**
 * Asks the page to load peek `peekId` again, once, after RETRY_AFTER_MS.
 * False if it already had its second try (or this browser has no worker
 * rules to make one worth it): the caller falls back then.
 */
async function retryOnce(tabId: number, slot: number, peekId: string) {
  if (import.meta.env.FIREFOX || (await storage.getItem(retriedKey(tabId, peekId)))) return false;
  await storage.setItem(retriedKey(tabId, peekId), true);
  setTimeout(() => void inTab(tabId, async () => {
    if ((await activePeekId(tabId)) !== peekId) return;
    if (await storage.getItem(committedKey(tabId, slot))) return;
    await sendToTab(tabId, { type: 'peek:retry', peekId });
  }), RETRY_AFTER_MS);
  return true;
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

function parsePeekPage(frameUrl: string): (PeekFrame & { direct: boolean }) | null {
  if (!frameUrl.startsWith(browser.runtime.getURL(PEEK_PAGE_PATH))) return null;
  const params = new URL(frameUrl).searchParams;
  const id = params.get('id');
  const url = params.get('u');
  return id && url && isWebUrl(url) ? { id, url, direct: params.get('direct') === '1' } : null;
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
  // Hosts of peeks that are gone go too.
  void updateWorkerRules();
  for (const rule of rules) {
    if (WORKER_RULE_ID_SET.has(rule.id)) continue;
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
 * Opens a page that can't be shown in a peek: in a tab split beside `opener`
 * when the user chose that and Chrome can, otherwise in a popup window.
 */
async function openFallback(url: string, opener?: Browser.tabs.Tab) {
  if (!isWebUrl(url)) return;
  if (!import.meta.env.FIREFOX && opener && (await getSettings()).blockedFallback === 'split') {
    if (await openSplitTab(url, opener)) return;
  }
  await openPeekWindow(url, opener);
}

/**
 * Chrome 155+: a new tab beside `opener`, the two shown side by side. False
 * when Chrome can't (an older version, or `opener` is already split or
 * pinned): the caller opens a window instead.
 */
async function openSplitTab(url: string, opener: Browser.tabs.Tab) {
  // Missing from the typings: createSplit marks the version that has splitWithTabId.
  const tabs = browser.tabs as typeof browser.tabs & { createSplit?: unknown };
  if (typeof tabs.createSplit !== 'function' || opener.id == null || opener.pinned) return false;
  const splitViewId = (opener as { splitViewId?: number }).splitViewId;
  if (splitViewId != null && splitViewId !== -1) return false; // one split per tab
  try {
    const created = await browser.tabs.create({
      url,
      active: true,
      splitWithTabId: opener.id,
    } as Browser.tabs.CreateProperties);
    if (created.id != null) await storage.setItem(splitTabKey(created.id), opener.id);
    return true;
  } catch (error) {
    console.warn('[Arc Peek] split view refused, using a window', error);
    return false;
  }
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
