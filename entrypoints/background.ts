import type { Browser } from 'wxt/browser';
import { storage } from '#imports';
import type { SavedTile, ToBackground, ToContent, ToPeekPage } from '@/utils/messages';
import { MAX_TILES, PEEK_PAGE_PATH } from '@/utils/messages';
import { getSettings, migrateLegacySettings, writeSettings } from '@/utils/settings';
import { rememberSurface } from '@/utils/surfaces';
import { PUSH_EVENT, REPLACE_EVENT, RESTATE_EVENT, TRAVERSE_EVENT, patchPageHistory } from '@/utils/tab-history';

/**
 * Why sites "refused to connect" before 1.4: the old rule matched the exact
 * link text with `urlFilter`, so any redirect (http -> https, example.com ->
 * www.example.com, a login hop, Google's /url?q= tracker), a #fragment, or a
 * non-ASCII URL slipped past it and the site's X-Frame-Options still applied.
 *
 * Now the rule is scoped to the tab and to who starts the navigation, not to
 * the URL: while a peek is open in a tab, a sub-frame response has its
 * anti-framing headers removed, whatever URL it ends up on, when the peek page
 * started the load, or the page the peek shows now (a link clicked in it, a
 * frame it embeds). Other frames in the tab keep their protection.
 * The rule is removed when the peek closes, the tab navigates, or the tab
 * closes. A peek of the host's own site has to cover that site's frames too.
 *
 * Trade-off: DNR can remove a header but not edit it, so the previewed page
 * loses its whole CSP, not just frame-ancestors, while it is in a peek.
 *
 * Whatever still fails (ad blockers, http-only sites, COEP, frame-busting
 * scripts) is detected below and handed to a popup window, so a peek never
 * ends on a dead frame.
 */
/** This extension's host (its id in Chrome, a per-install id in Firefox): the peek page's navigations start here. */
const EXTENSION_HOST = new URL(browser.runtime.getURL('/')).hostname;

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
 * Firefox ties a worker's requests to no tab in the same way, and also the page
 * load itself when the worker answers it with a navigation preload (YouTube).
 * It has no header conditions, so there only X-Frame-Options is removed: taking
 * the whole CSP off would leave the site's own tabs without it.
 *
 * Fixed ids, which the per-peek rules never take (see allowFramingInTab).
 */
const WORKER_RULE_IDS = { frameOptions: 2_147_483_000, csp: 2_147_483_001 } as const;
const WORKER_RULE_ID_SET = new Set<number>(Object.values(WORKER_RULE_IDS));
/** How long a refused peek waits for the site's worker to refresh its copy. */
const RETRY_AFTER_MS = 1500;
/** How long a direct peek waits for another's claim on the same page (see peek:prepare). */
const CLAIM_WAIT_MS = 3000;
const CLAIM_POLL_MS = 50;
/** peek:prepare's answer while it waits its turn. */
const CLAIM_BUSY = Symbol('claim busy');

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
  'Error code 2153381984': 'net::ERR_BLOCKED_BY_RESPONSE', // X-Frame-Options
  'Error code 2153381986': 'net::ERR_BLOCKED_BY_CSP', // CSP frame-ancestors
  // NS_ERROR_CONTENT_BLOCKED: a content policy, the host page's frame-src among them.
  'Error code 2153644038': 'net::ERR_BLOCKED_BY_CSP',
  'Error code 2152398879': 'net::ERR_TOO_MANY_REDIRECTS', // NS_ERROR_REDIRECT_LOOP
};

/** A navigation error under Chrome's name, whichever browser reported it. */
function netError(error: string) {
  return FIREFOX_ERRORS[error] ?? error;
}

// One key per tab / frame / window (not one shared list) so concurrent events
// can't overwrite each other's writes.
/**
 * The peeks open in this tab, each with the id of its own header rule (see
 * allowFramingInTab). A floating tile and a sheet opened over it are both here.
 */
const tabPeeksKey = (tabId: number) => `session:peek-tab:${tabId}` as const;
type TabPeeks = Record<string, number>;
/**
 * The tab's floating tiles, back to front, kept for the next document.
 * Separate from the document's frame/rule keys: a top-frame commit keeps them.
 * Each entry's `peekId` is the peek that owns it; only that peek's release
 * forgets it.
 */
const floatingKey = (tabId: number) => `session:peek-floating:${tabId}` as const;
/** The frame of peek `peekId`'s actual page, not the extension wrapper. Survives worker suspension. */
const pageKey = (tabId: number, peekId: string) => `session:peek-page:${tabId}:${peekId}` as const;
/** The reverse of pageKey: which peek's page is in frame `frameId`. */
const pageOwnerKey = (tabId: number, frameId: number) => `session:peek-page-owner:${tabId}:${frameId}` as const;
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
/**
 * The address a direct peek is about to load in a new frame, until that frame
 * is recorded: its first frame in Chromium (see recordDirectFrame), and a new
 * frame in place of one the host page refused a load to (PeekView.reframe).
 */
const directPendingKey = (tabId: number, peekId: string) =>
  `session:peek-direct-pending:${tabId}:${peekId}` as const;
/** Set once peek `peekId` has been loaded a second time after a refusal. */
const retriedKey = (tabId: number, peekId: string) => `session:peek-retried:${tabId}:${peekId}` as const;
/** The host peek `peekId` shows, for the service worker rules. */
const hostKey = (tabId: number, peekId: string) => `session:peek-host:${tabId}:${peekId}` as const;
/**
 * Fallback popup windows, so Escape can close them (and nothing else). The
 * value is the id of the tab the window was opened from.
 */
const peekWindowKey = (windowId: number) => `session:peek-window:${windowId}` as const;
/** Fallback tabs opened in split view, so Escape can close them (and nothing else). */
const splitTabKey = (tabId: number) => `session:peek-split:${tabId}` as const;
type PeekFrame = { id: string; url: string };
/** `temporary`: Firefox, for an add-on loaded from about:debugging. */
type InstalledDetails = Browser.runtime.InstalledDetails & { temporary?: boolean };

/**
 * The tour's edition, not the extension's version. Everyone sees each edition
 * once, on install or with the update that brings it. Raise it only when a
 * release has something the tour should show people who already took it: every
 * user then gets a tab. Leave it alone and updates open nothing.
 */
const TOUR_EDITION = 1;
/** The last edition this browser opened. Missing before the tour existed (up to 1.5.2). */
const TOUR_SHOWN_KEY = 'local:tour-shown';
/** One at a time: onInstalled and onStartup can fire together. */
let tourCheck: Promise<unknown> = Promise.resolve();

function showTourOnce(reason: 'install' | 'update') {
  // Not a dev copy: it is installed again and again.
  if (import.meta.env.COMMAND === 'serve') return;
  tourCheck = tourCheck.then(async () => {
    if (((await storage.getItem<number>(TOUR_SHOWN_KEY)) ?? 0) >= TOUR_EDITION) return;
    const updated = reason === 'update';
    // An update arrives while someone is busy with something else: its tab waits in the background.
    await browser.tabs.create({
      url: browser.runtime.getURL(updated ? '/tour.html?updated' : '/tour.html'),
      active: !updated,
    });
    await storage.setItem(TOUR_SHOWN_KEY, TOUR_EDITION);
  }).catch((error) => console.warn('[Arc Peek] could not open the tour', error));
  return tourCheck;
}

export default defineBackground(() => {
  // No popup: the toolbar icon opens the settings page in a tab (or focuses it).
  browser.action.onClicked.addListener(() => {
    void browser.runtime.openOptionsPage();
    void dropOrphanRules();
  });

  // A rule whose peek is gone (its removal failed, or the worker stopped
  // mid-release) is dropped whenever the worker starts.
  void dropOrphanRules();

  browser.runtime.onInstalled.addListener(async ({ reason, temporary }: InstalledDetails) => {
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
    if (!temporary && (reason === 'install' || reason === 'update')) await showTourOnce(reason);
  });
  // An update can go in while no window is open; the tour then waits for the next start.
  browser.runtime.onStartup.addListener(() => void showTourOnce('update'));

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
      // A direct peek's first load is the site itself: record the frame, then
      // treat it like any load in the peek.
      await recordDirectFrame(tabId, details.frameId, parentFrameId, details.url);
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
      // The page itself navigated away: its peeks are gone, so are their rules.
      // A floating tile's snapshot stays for the next document to restore.
      if (frameId === 0) return releaseTab(tabId);
      if (await recordPeekPage(tabId, frameId, details.url)) return;
      const owner = await peekOfNavigation(tabId, frameId, details.parentFrameId);
      if (!owner) return;
      await storage.setItem(committedKey(tabId, owner.slot), true);
      await setPageFrame(tabId, owner.peek.id, frameId);
      if (isWebUrl(details.url)) await allowInitiator(tabId, owner.peek.id, new URL(details.url).hostname);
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

      // The peek page itself failed to load (e.g. the host page requires COEP).
      // Not an abort: Firefox aborts the peek page when a closing peek removes it.
      const wrapper = parsePeekPage(details.url);
      if (wrapper) {
        if (error !== 'net::ERR_ABORTED' && (await isOpen(tabId, wrapper.id))) {
          await reportBlocked(tabId, wrapper.id, wrapper.url);
        }
        return;
      }

      const owner = await peekOfNavigation(tabId, details.frameId, details.parentFrameId);
      if (!owner) return;
      const { peek, slot } = owner;
      // A direct peek's frame went on from a page it showed, and the host
      // page's own frame-src refused that (see PeekView.reframe): load it in
      // a new frame. A new frame refused at once (nothing committed in it)
      // falls back below, so this can't go round. Nor while another peek's
      // claim on that page is pending: the two new frames couldn't be told
      // apart (see peek:prepare), so this one falls back too.
      if (
        error === 'net::ERR_BLOCKED_BY_CSP' && isWebUrl(details.url)
        && (await storage.getItem(directFrameKey(tabId, details.frameId)))
        && (await storage.getItem(committedKey(tabId, slot)))
        && !(await claimPending(tabId, details.url))
      ) {
        await storage.setItem(directPendingKey(tabId, peek.id), details.url);
        if (await sendToTab(tabId, { type: 'peek:reframe', peekId: peek.id, url: details.url })) return;
        await storage.removeItem(directPendingKey(tabId, peek.id));
      }
      // Nothing committed: the peek's history forgets the step it expected.
      // An abort can be Firefox moving the load to another process: only if
      // no navigation started after it.
      const failed = () => reportLoading(tabId, details.frameId, false, details.url);
      if (error !== 'net::ERR_ABORTED') await failed();
      else {
        const abortedAt = details.timeStamp;
        setTimeout(() => void inTab(tabId, async () => {
          if (((await storage.getItem<number>(startedKey(tabId, slot))) ?? 0) <= abortedAt) await failed();
        }), 1000);
      }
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
      await releaseTab(tabId);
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
    // No peeks from inside a peek: with a floating tile open, its links would
    // otherwise open a sheet over it.
    if (info.frameId && (await inTab(tab.id, () => frameDepth(tab.id!, info.frameId!))) != null) return;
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
      if (!fromTop || !sender.url || !isWebUrl(sender.url)) return [];
      return inTab(tabId, () => savedTiles(tabId));
    case 'peek:save':
      if (!fromTop) return false;
      return inTab(tabId, async () => {
        const { peekId, state, front } = message;
        if (!(await isOpen(tabId, peekId))) return false;
        const tiles = await savedTiles(tabId);
        const index = tiles.findIndex((tile) => tile.peekId === peekId);
        if (!state) {
          if (index === -1) return true;
          tiles.splice(index, 1);
        } else if (isWebUrl(state.url)) {
          // A new tile, or one brought to the front, goes last: it restores on top.
          const entry = { ...state, peekId };
          if (index === -1) tiles.push(entry);
          else if (front) {
            tiles.splice(index, 1);
            tiles.push(entry);
          } else tiles[index] = entry;
        }
        await saveTiles(tabId, tiles);
        return true;
      });
    case 'peek:prepare': {
      if (!fromTop || !isWebUrl(message.url)) return false;
      // Decided here from the sender's own address, as the content script
      // decides it (PeekView.direct): a page can't claim to be another site.
      const direct = !!sender.url && isWebUrl(sender.url) && new URL(sender.url).origin === new URL(message.url).origin;
      // Chromium knows a direct peek's frame only by the address its first
      // load asks for (recordDirectFrame), so two claims on one page (two
      // restored tiles of it) can't be told apart: wait for the other's frame.
      // Checked in the same task that makes the claim, and for a while only.
      const claims = direct && !import.meta.env.FIREFOX;
      for (let waited = 0; ; waited += CLAIM_POLL_MS) {
        const result = await inTab(tabId, async () => {
          if (claims && waited < CLAIM_WAIT_MS && (await claimPending(tabId, message.url))) return CLAIM_BUSY;
          const ready = await allowFramingInTab(tabId, message.peekId, message.url, direct);
          // Firefox: the peek page reports the frame (recordPeekPage).
          if (ready && claims) await storage.setItem(directPendingKey(tabId, message.peekId), message.url);
          if (message.restore) {
            const tiles = await savedTiles(tabId);
            const index = tiles.findIndex((tile) => tile.peekId === message.restore);
            if (index !== -1) {
              // A failed restore has no open owner to clear its snapshot on close.
              if (!ready) tiles.splice(index, 1);
              // The restored tile takes over the snapshot its last document's tile left.
              else tiles[index] = { ...tiles[index]!, peekId: message.peekId };
              await saveTiles(tabId, tiles);
            }
          }
          return ready;
        });
        if (result !== CLAIM_BUSY) return result;
        await new Promise((resolve) => setTimeout(resolve, CLAIM_POLL_MS));
      }
    }
    case 'peek:release':
      if (!fromTop) return false;
      return inTab(tabId, async () => {
        // Each peek removes its own rule and state, never another's.
        if (await isOpen(tabId, message.peekId)) {
          const tiles = await savedTiles(tabId);
          const rest = tiles.filter((tile) => tile.peekId !== message.peekId);
          if (rest.length !== tiles.length) await saveTiles(tabId, rest);
          await releasePeek(tabId, message.peekId);
        }
        return true;
      });
    case 'peek:relay-open':
      if (!hasTab || !isWebUrl(message.url)) return false;
      // Frames inside a peek don't trigger (see the content script); a tile
      // that stays open while the host is used makes this worth enforcing.
      if (sender.frameId && (await inTab(tabId, () => frameDepth(tabId, sender.frameId!))) != null) return false;
      // No content script in the top frame (e.g. a restricted page): use a window.
      if (!(await sendToTab(tabId, { type: 'peek:open', url: message.url, instant: message.instant }))) {
        await openFallback(message.url, sender.tab);
      }
      return true;
    case 'peek:page':
      if (!hasTab || !sender.frameId || !isWebUrl(message.state.url)) return false;
      return inTab(tabId, async () => {
        // The peek whose page is the sender's frame, whichever peek is on top.
        const peekId = await claimPage(tabId, sender.frameId!);
        if (!peekId) return false;
        return sendToTab(tabId, { type: 'peek:page', peekId, state: message.state });
      });
    case 'peek:page-world':
      if (!hasTab || !sender.frameId) return false;
      return inTab(tabId, async () => {
        const frameId = sender.frameId!;
        // Only the page a peek shows, never a frame the user browses normally.
        if (!(await claimPage(tabId, frameId))) return false;
        await browser.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          world: 'MAIN',
          injectImmediately: true,
          func: patchPageHistory,
          args: [PUSH_EVENT, TRAVERSE_EVENT, REPLACE_EVENT, RESTATE_EVENT],
        });
        return true;
      }).catch(() => false);
    case 'peek:traverse':
      if (!hasTab || !sender.frameId || !Number.isInteger(message.delta)) return false;
      return inTab(tabId, async () => {
        const peekId = await pageOwner(tabId, sender.frameId!);
        return !!peekId && sendToTab(tabId, { type: 'peek:traverse', peekId, delta: message.delta });
      });
    case 'peek:control':
      if (!fromTop || ((message.action.type === 'replace' || message.action.type === 'restate') && !isWebUrl(message.action.url))) return false;
      return inTab(tabId, async () => {
        if (!(await isOpen(tabId, message.peekId))) return false;
        const frameId = await storage.getItem<number>(pageKey(tabId, message.peekId));
        if (!frameId || frameId < 0) return false;
        // Both directions must agree: the frame still shows this peek's page.
        if ((await pageOwner(tabId, frameId)) !== message.peekId) return false;
        // Back or Forward to a page the peek showed before. Not from the
        // page's content script: Firefox credits that navigation to no site,
        // and the header rule would miss it. From the peek page, which frames
        // the site: a navigation another origin starts is one the page can't
        // see coming (no navigate event) or stop, and the rule always covers
        // the peek page. A direct peek has no peek page: from the page's own
        // world, where its navigate event shows the address, and the page
        // can cancel it (a known limit of direct peeks: the host's own site).
        if (message.action.type === 'replace') {
          const request: ToPeekPage = { type: 'peek:replace-site', peekId: message.peekId, url: message.action.url };
          // The peek page is the page frame's parent (a direct peek's parent
          // is the host page). Firefox delivers to it only by frame, not by
          // runtime.sendMessage.
          const parent = (await browser.webNavigation.getFrame({ tabId, frameId }).catch(() => null))?.parentFrameId;
          if (parent && parent > 0 && (await browser.tabs.sendMessage(tabId, request, { frameId: parent }).catch(() => false)) === true) return true;
          const replaced = await browser.scripting.executeScript({
            target: { tabId, frameIds: [frameId] },
            world: 'MAIN',
            injectImmediately: true,
            func: (url: string) => location.replace(url),
            args: [message.action.url],
          }).then(() => true, () => false);
          if (replaced) return true;
        }
        // Never broadcast or fall back to the top frame.
        return browser.tabs.sendMessage(tabId, {
          type: 'peek:control', action: message.action,
        } satisfies ToContent, { frameId }).catch(() => false);
      });
    case 'peek:focus':
      if (!hasTab || !sender.frameId || !(await hasPeeks(tabId))) return false;
      return inTab(tabId, async () => {
        const peekId = (await framePeek(tabId, sender.frameId!))?.peekId;
        return !!peekId && sendToTab(tabId, { type: 'peek:front', peekId });
      });
    case 'peek:escape':
      if (!hasTab || !(await hasPeeks(tabId))) return false;
      return inTab(tabId, async () => {
        // The peek whose page has focus, which need not be the top one: with
        // several tiles open, Escape closes the tile the user is in.
        const peekId = sender.frameId ? (await framePeek(tabId, sender.frameId))?.peekId : undefined;
        return sendToTab(tabId, { type: 'peek:close-top', peekId });
      });
    case 'peek:verify': {
      // From the peek page, before it loads anything: true only in the frame
      // recorded for an open peek with this id and link. A copy some page
      // embeds with its own query string loads nothing.
      const frameId = sender.frameId;
      const peek = sender.url ? parsePeekPage(sender.url) : null;
      if (!hasTab || !frameId || !peek) return false;
      return inTab(tabId, async () => {
        const recorded = await storage.getItem<PeekFrame>((peek.direct ? directFrameKey : peekFrameKey)(tabId, frameId));
        return recorded?.id === peek.id && recorded.url === peek.url && (await isOpen(tabId, peek.id));
      });
    }
    case 'peek:upgrade-timeout': {
      // The peek page timed this itself: an http-only site can hang on the
      // https attempt instead of failing.
      const frameId = sender.frameId;
      const peek = sender.url ? parsePeekPage(sender.url) : null;
      if (!hasTab || frameId == null || !peek) return false;
      return inTab(tabId, async () => {
        if (!(await isOpen(tabId, peek.id))) return false;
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
      return inTab(tabId, () => frameDepth(tabId, start));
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

/**
 * inTab's queue for header rule ids, which every tab shares: tab ids can be
 * near 2^31 (so a rule id can't be derived from one), and two tabs must never
 * take the same free id.
 */
const RULES_QUEUE = -3;

/** The header rule ids recorded for open peeks, in every tab. */
function recordedRuleIds(session: Record<string, unknown>) {
  const ids = new Set<number>();
  for (const [key, peeks] of Object.entries(session)) {
    if (key.startsWith('peek-tab:') && peeks && typeof peeks === 'object') {
      for (const id of Object.values(peeks)) if (typeof id === 'number') ids.add(id);
    }
  }
  return ids;
}

/**
 * Installs a header rule in the tab for peek `peekId`, which shows `url`.
 * Another peek in the same tab (a floating tile under a sheet) keeps its own.
 * Resolves false if Chrome refused the rule: the peek then falls back instead
 * of showing a dead frame.
 */
async function allowFramingInTab(tabId: number, peekId: string, url: string, direct: boolean) {
  const peeks = await openPeeks(tabId);
  const ready = await inTab(RULES_QUEUE, async () => {
    let id = peeks[peekId];
    if (id == null) {
      const [rules, session] = await Promise.all([
        browser.declarativeNetRequest.getSessionRules(),
        browser.storage.session.get(null),
      ]);
      const taken = new Set([...rules.map((rule) => rule.id), ...recordedRuleIds(session), ...WORKER_RULE_ID_SET]);
      id = 1;
      while (taken.has(id)) id++;
    }
    // The owner goes in first, so dropOrphanRules (same queue) never sees the
    // rule without it.
    try {
      await storage.setItem<TabPeeks>(tabPeeksKey(tabId), { ...peeks, [peekId]: id });
    } catch (error) {
      console.error('[Arc Peek] could not record the peek', error);
      return false;
    }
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
            // Only frames the peek's own pages load (see allowInitiator):
            // the tab's other frames keep their protection. A direct peek's
            // first load is started by the content script, which the browser
            // credits to the host page: its site is covered from the start.
            condition: {
              tabIds: [tabId],
              resourceTypes: ['sub_frame'],
              initiatorDomains: direct ? [EXTENSION_HOST, new URL(url).hostname] : [EXTENSION_HOST],
            },
          },
        ],
      });
      return true;
    } catch (error) {
      console.error('[Arc Peek] could not install the header rule', error);
      const rest = { ...peeks };
      delete rest[peekId];
      if (Object.keys(rest).length > 0) await storage.setItem<TabPeeks>(tabPeeksKey(tabId), rest).catch(() => {});
      else await storage.removeItem(tabPeeksKey(tabId)).catch(() => {});
      return false;
    }
  });
  if (!ready) return false;
  await storage.setItem(hostKey(tabId, peekId), new URL(url).hostname);
  await updateWorkerRules();
  return true;
}

/**
 * The header rule of peek `peekId` covers frames that the peek page loads,
 * and those a page from `hostname` (and its subdomains) loads: the page the
 * peek shows now, whose clicked links are navigations it starts. Also the
 * site shown before it: Firefox credits a reload to the site that started the
 * load, the one a link came from. Frames other sites in the tab start (the
 * host page's own, or a frame of a second site it nests) keep their
 * protection, and so do a site's once the peek is two sites on from it.
 */
async function allowInitiator(tabId: number, peekId: string, hostname: string) {
  const id = (await openPeeks(tabId))[peekId];
  if (id == null) return;
  await inTab(RULES_QUEUE, async () => {
    const rule = (await browser.declarativeNetRequest.getSessionRules()).find((each) => each.id === id);
    const domains = rule?.condition.initiatorDomains;
    // Last in the list: the site shown now. Unchanged on a reload or a page
    // of the same site, so the one before stays.
    const shown = domains?.at(-1);
    if (!rule || !domains || shown === hostname) return;
    const before = shown && shown !== EXTENSION_HOST ? [shown] : [];
    const initiatorDomains = [...new Set([EXTENSION_HOST, ...before, hostname])];
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [id],
      addRules: [{ ...rule, condition: { ...rule.condition, initiatorDomains } }],
    });
  }).catch((error) => console.error('[Arc Peek] could not point the header rule at the page', error));
  // The service worker rules follow the site shown now.
  if ((await storage.getItem<string>(hostKey(tabId, peekId))) !== hostname) {
    await storage.setItem(hostKey(tabId, peekId), hostname);
    await updateWorkerRules();
  }
}

/**
 * Points the service worker rules (see WORKER_RULE_IDS) at the hosts of the
 * peeks open now, or removes them when none is. Runs one at a time.
 */
function updateWorkerRules() {
  return inTab(WORKER_QUEUE, async () => {
    const all = await browser.storage.session.get(null);
    const hosts = [
      ...new Set(
        Object.entries(all)
          // Only peeks still recorded as open (peek-host:<tab>:<peek>).
          .filter(([key, value]) => {
            const [, tab, peek] = key.match(/^peek-host:(\d+):(.+)$/) ?? [];
            const open = all[`peek-tab:${tab}`] as TabPeeks | undefined;
            return typeof value === 'string' && !!peek && typeof open?.[peek] === 'number';
          })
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
      // Firefox: a worker's navigation preload for a frame is a sub_frame request of no tab.
      resourceTypes: import.meta.env.FIREFOX
        ? ['sub_frame', 'xmlhttprequest', 'other']
        : ['xmlhttprequest', 'other'],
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
    const install = (...addRules: Rule[]) =>
      browser.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules });
    const installed = !import.meta.env.FIREFOX && (await install(frameOptions, csp).then(() => true, () => false));
    if (installed) return;
    await install(frameOptions)
      .catch((error) => console.error('[Arc Peek] could not install the worker rules', error));
  });
}

/** Removes every peek's rule and state in the tab (it navigated or closed). */
async function releaseTab(tabId: number) {
  if (!(await hasPeeks(tabId))) return; // most navigations have none
  try {
    const removeRuleIds = Object.values(await openPeeks(tabId));
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds });
  } catch (error) {
    // Forget the peeks anyway: with no owner left, dropOrphanRules removes the
    // rules, now in a moment or when the worker next starts. (A kept owner
    // would make it skip the rule for good.)
    console.error('[Arc Peek] could not remove the header rules', error);
    setTimeout(() => void dropOrphanRules(), 5000);
  }
  const all = await browser.storage.session.get(null);
  const prefixes = [
    `peek-committed:${tabId}:`,
    `peek-frame:${tabId}:`,
    `peek-started:${tabId}:`,
    `peek-direct:${tabId}:`,
    `peek-direct-pending:${tabId}:`,
    `peek-retried:${tabId}:`,
    `peek-host:${tabId}:`,
    `peek-page:${tabId}:`,
    `peek-page-owner:${tabId}:`,
  ];
  const keys = Object.keys(all).filter((key) => prefixes.some((p) => key.startsWith(p)));
  await browser.storage.session.remove([...keys, `peek-tab:${tabId}`]);
  await updateWorkerRules();
}

/** Removes one peek's rule and state; the tab's other peek keeps its own. */
async function releasePeek(tabId: number, peekId: string) {
  const peeks = await openPeeks(tabId);
  const ruleId = peeks[peekId];
  if (ruleId == null) return;
  try {
    await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleId] });
  } catch (error) {
    console.error('[Arc Peek] could not remove the header rule', error);
    setTimeout(() => void dropOrphanRules(), 5000);
  }
  const all = await browser.storage.session.get(null);
  const keys = [
    `peek-retried:${tabId}:${peekId}`, `peek-host:${tabId}:${peekId}`, `peek-page:${tabId}:${peekId}`,
    `peek-direct-pending:${tabId}:${peekId}`,
  ];
  for (const [key, value] of Object.entries(all)) {
    // The peek's frames, and what was recorded under them (see peekOfNavigation).
    const frame = key.match(new RegExp(`^peek-(?:frame|direct):${tabId}:(\\d+)$`))?.[1];
    if (frame && (value as PeekFrame | undefined)?.id === peekId) {
      keys.push(key, `peek-committed:${tabId}:${frame}`, `peek-started:${tabId}:${frame}`);
    }
    if (key.startsWith(`peek-page-owner:${tabId}:`) && value === peekId) keys.push(key);
  }
  delete peeks[peekId];
  await browser.storage.session.remove(keys);
  if (Object.keys(peeks).length > 0) await storage.setItem<TabPeeks>(tabPeeksKey(tabId), peeks);
  else await storage.removeItem(tabPeeksKey(tabId));
  await updateWorkerRules();
}

/** Drives a peek's loading bar, for the page it shows (not frames inside it). */
/** `failed`: the address of a navigation that ended without a new page. */
async function reportLoading(tabId: number, frameId: number, loading: boolean, failed?: string) {
  const peekId = await pageOwner(tabId, frameId);
  if (peekId) await sendToTab(tabId, { type: 'peek:loading', peekId, loading, ...(failed && { failed }) });
}

/** The peeks open in this tab, with their header rule ids. */
async function openPeeks(tabId: number): Promise<TabPeeks> {
  if (tabId < 0) return {};
  const peeks = await storage.getItem<TabPeeks>(tabPeeksKey(tabId));
  return peeks && typeof peeks === 'object' ? peeks : {};
}

async function hasPeeks(tabId: number) {
  return Object.keys(await openPeeks(tabId)).length > 0;
}

async function isOpen(tabId: number, peekId: string) {
  const peeks = await openPeeks(tabId);
  // Own keys only: a frame's id ("constructor") must not pass for a peek.
  return Object.hasOwn(peeks, peekId) && typeof peeks[peekId] === 'number';
}

/** The peek whose own page is in frame `frameId` (never the top frame). */
async function pageOwner(tabId: number, frameId: number) {
  if (tabId < 0 || frameId <= 0) return null;
  const peekId = await storage.getItem<string>(pageOwnerKey(tabId, frameId));
  return peekId && (await isOpen(tabId, peekId)) ? peekId : null;
}

/**
 * pageOwner, for the page's own messages: its script can start before
 * onCommitted has recorded the frame, so a frame that is a peek's page by
 * the frame tree is recorded here first.
 */
async function claimPage(tabId: number, frameId: number) {
  const owner = await pageOwner(tabId, frameId);
  if (owner || frameId <= 0) return owner;
  const peek = await framePeek(tabId, frameId);
  if (peek?.depth !== 0 || !(await isOpen(tabId, peek.peekId))) return null;
  await setPageFrame(tabId, peek.peekId, frameId);
  return peek.peekId;
}

/** Peek `peekId`'s page committed in frame `frameId`. */
async function setPageFrame(tabId: number, peekId: string, frameId: number) {
  const previous = await storage.getItem<number>(pageKey(tabId, peekId));
  if (previous != null && previous !== frameId) await storage.removeItem(pageOwnerKey(tabId, previous));
  await storage.setItem(pageKey(tabId, peekId), frameId);
  await storage.setItem(pageOwnerKey(tabId, frameId), peekId);
}

/**
 * The tab's saved tiles, back to front. Before several tiles, the key held
 * one tile as a bare object: that reads as a list of one.
 */
async function savedTiles(tabId: number): Promise<SavedTile[]> {
  const saved = await storage.getItem<unknown>(floatingKey(tabId));
  const list = Array.isArray(saved) ? saved : saved && typeof saved === 'object' ? [saved] : [];
  return list.filter((tile): tile is SavedTile =>
    !!tile && typeof tile.peekId === 'string' && typeof tile.url === 'string' && isWebUrl(tile.url)
    && !!tile.box && !!tile.corner && !!tile.history);
}

async function saveTiles(tabId: number, tiles: SavedTile[]) {
  if (tiles.length === 0) await storage.removeItem(floatingKey(tabId));
  // The page closes the tile used least recently past MAX_TILES; this only
  // keeps a stray save from growing the list.
  else await storage.setItem<SavedTile[]>(floatingKey(tabId), tiles.slice(-MAX_TILES));
}

/**
 * How deep inside a peek frame `start` is: 0 for the page a peek shows, 1 for
 * a frame in that page, and so on; null outside peeks.
 */
async function frameDepth(tabId: number, start: number) {
  if (!(await hasPeeks(tabId))) return null; // most frames: no peek open
  return (await framePeek(tabId, start))?.depth ?? null;
}

/** The peek frame `start` is inside, and how deep (as frameDepth); null outside peeks. */
async function framePeek(tabId: number, start: number) {
  let frameId = start;
  for (let depth = 0; frameId > 0 && depth < 32; depth++) {
    const direct = await storage.getItem<PeekFrame>(directFrameKey(tabId, frameId));
    if (direct) return { depth, peekId: direct.id };
    const frame = await browser.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
    if (!frame || frame.parentFrameId < 0) return null;
    const wrapped = await peekOwningFrame(tabId, frame.parentFrameId);
    if (wrapped) return { depth, peekId: wrapped.id };
    frameId = frame.parentFrameId;
  }
  return null;
}

/**
 * If `url` is the peek page of one of the tab's open peeks, remember which
 * frame it is in. A peek page that some other page embeds is not recorded. A
 * direct peek's frame (Firefox) moves on to the site, so it is recorded as that.
 */
async function recordPeekPage(tabId: number, frameId: number, url: string) {
  const wrapper = parsePeekPage(url);
  if (!wrapper || !(await isOpen(tabId, wrapper.id))) return false;
  const { id, url: link, direct } = wrapper;
  // One frame per peek: the first. A page that learns the peek's address
  // (resource timing lists its frames' loads) can't load a second copy of it.
  // A direct peek's new frame in place of its last (PeekView.reframe) only
  // while the claim the background made for it lasts.
  const owner = await peekPageFrame(tabId, id);
  if (owner != null && owner !== frameId) {
    if (!direct || !(await takeDirectClaim(tabId, id, link))) return false;
    await forgetFrame(tabId, owner);
  }
  await storage.setItem<PeekFrame>((direct ? directFrameKey : peekFrameKey)(tabId, frameId), { id, url: link });
  return true;
}

/**
 * A direct peek (see PeekView.direct) has no peek page to tell us its frame:
 * the content script points the frame at the site itself. The frame is the
 * first child of the top page to start loading the address the peek
 * announced (in peek:prepare, or for a new frame, see PeekView.reframe); the
 * claim is used up then, and the frame it replaces is forgotten. Not the
 * peek page's way: a page that navigates its own frame is held to the host
 * page's frame-src, which GitHub, for one, sets without 'self'.
 */
async function recordDirectFrame(tabId: number, frameId: number, parentFrameId: number, url: string) {
  if (parentFrameId !== 0 || !isWebUrl(url)) return;
  if (await storage.getItem(directFrameKey(tabId, frameId))) return;
  const all = await browser.storage.session.get(null);
  for (const [key, link] of Object.entries(all)) {
    const peekId = key.match(new RegExp(`^peek-direct-pending:${tabId}:(.+)$`))?.[1];
    if (!peekId || typeof link !== 'string' || !(await takeDirectClaim(tabId, peekId, url))) continue;
    if (!(await isOpen(tabId, peekId))) return;
    // Only direct peeks make claims: a frame recorded for this one is the
    // frame the new one replaces.
    const old = await peekPageFrame(tabId, peekId);
    if (old != null) await forgetFrame(tabId, old);
    await storage.setItem<PeekFrame>(directFrameKey(tabId, frameId), { id: peekId, url: link });
    return;
  }
}

/** Uses up direct peek `peekId`'s claim on a new frame, if it is for `url` (see directPendingKey). */
/** Whether some peek of the tab has a claim on the page `url` (see recordDirectFrame). */
async function claimPending(tabId: number, url: string) {
  const all = await browser.storage.session.get(null);
  return Object.entries(all).some(([key, link]) =>
    key.startsWith(`peek-direct-pending:${tabId}:`) && typeof link === 'string' && sameDocument(link, url));
}
async function takeDirectClaim(tabId: number, peekId: string, url: string) {
  const link = await storage.getItem<string>(directPendingKey(tabId, peekId));
  if (!link || !sameDocument(link, url)) return false;
  await storage.removeItem(directPendingKey(tabId, peekId));
  return true;
}

/** A direct peek's frame that a new one has replaced. */
async function forgetFrame(tabId: number, frameId: number) {
  await browser.storage.session.remove([
    `peek-direct:${tabId}:${frameId}`, `peek-committed:${tabId}:${frameId}`, `peek-started:${tabId}:${frameId}`,
  ]);
}

/** Whether two addresses differ at most in their #fragment. */
function sameDocument(a: string, b: string) {
  const [x, y] = [new URL(a), new URL(b)];
  x.hash = y.hash = '';
  return x.href === y.href;
}

/** The frame recorded as peek `peekId`'s peek page (or direct frame), if any. */
async function peekPageFrame(tabId: number, peekId: string) {
  const all = await browser.storage.session.get(null);
  for (const [key, value] of Object.entries(all)) {
    const frame = key.match(new RegExp(`^peek-(?:frame|direct):${tabId}:(\\d+)$`))?.[1];
    if (frame && (value as PeekFrame | undefined)?.id === peekId) return Number(frame);
  }
  return null;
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
    if (!(await isOpen(tabId, peekId))) return;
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

/** Removes header rules with no open peek recorded for them (see releasePeek). */
async function dropOrphanRules() {
  // Hosts of peeks that are gone go too.
  void updateWorkerRules();
  // In the rules queue: a rule being installed already has its owner recorded.
  await inTab(RULES_QUEUE, async () => {
    const rules = await browser.declarativeNetRequest.getSessionRules().catch(() => []);
    const owned = recordedRuleIds(await browser.storage.session.get(null));
    const removeRuleIds = rules.map((rule) => rule.id).filter((id) => !WORKER_RULE_ID_SET.has(id) && !owned.has(id));
    if (removeRuleIds.length > 0) {
      await browser.declarativeNetRequest.updateSessionRules({ removeRuleIds }).catch(() => {});
    }
  });
}

/**
 * The peek's frame aborted before showing anything (see onErrorOccurred). If
 * it still hasn't, close the peek without a window, and keep the http upgrade
 * timer from opening one later.
 */
async function dismissIfEmpty(tabId: number, peekFrameId: number, peekId: string, abortedAt: number) {
  if (!(await isOpen(tabId, peekId))) return;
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
