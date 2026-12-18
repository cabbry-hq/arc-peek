import type { ContentScriptContext } from '#imports';
import { sendToBackground, type PageAction } from '@/utils/messages';
import { PUSH_EVENT, REPLACE_EVENT, RESTATE_EVENT, TRAVERSE_EVENT } from '@/utils/tab-history';

// Navigation isn't in this version of lib.dom yet. These keys belong to
// this frame and origin, unlike window.history's joint session history.
interface FrameNavigation extends EventTarget {
  currentEntry: { key: string; index: number } | null;
  entries(): { key: string; url: string | null }[];
  traverseTo(key: string): { finished: Promise<unknown> };
}
const navigation = (window as Window & { navigation?: FrameNavigation }).navigation;

interface NavigateEvent extends Event {
  navigationType: 'push' | 'replace' | 'reload' | 'traverse';
  hashChange: boolean;
  formData: FormData | null;
  downloadRequest: string | null;
  destination: { url: string; sameDocument: boolean };
  sourceElement?: Element | null;
}

export function watchPageHistory(ctx: ContentScriptContext) {
  /** `push`: true before a replacement that stands for a new step, false when it then failed. */
  const report = (event?: Event, push?: boolean) => {
    const current = navigation?.currentEntry;
    const entries = navigation?.entries();
    const history = current && entries ? {
      key: current.key,
      replace: (event as { navigationType?: string } | undefined)?.navigationType === 'replace',
      back: entries[current.index - 1]?.key,
      forward: entries[current.index + 1]?.key,
      ...(push !== undefined && { push }),
      ...((event as { navigationType?: string } | undefined)?.navigationType === 'push' && { pushed: true }),
    } : {};
    void sendToBackground({
      type: 'peek:page', state: { url: location.href, history },
    }).catch(() => {});
  };
  report();
  ctx.addEventListener(window, 'pageshow', (event) => report(event));
  // Also fires for pushState, replaceState, fragment changes and traversals.
  navigation?.addEventListener('currententrychange', (event) => {
    const current = navigation.currentEntry;
    if ((event as { navigationType?: string }).navigationType === 'push' && current) ownSteps.set(current.key, history.length);
    report(event);
  }, { signal: ctx.signal });
  keepOutOfTabHistory(ctx, (url) => {
    // Same address: a reload in effect, not a new step. Null: it failed.
    if (url === null) report(undefined, false);
    else if (url !== location.href) report(undefined, true);
  });
}

/**
 * The page a peek shows lives in a frame of the host's tab, so each page it
 * visits would be another step of the tab's own Back button, long after the
 * peek is gone. Every new entry becomes a replacement instead; the peek keeps
 * its own back and forward (see PeekHistory), told by `pushing` first.
 *
 * - Links, location.assign, GET forms and #fragment jumps: the Navigation
 *   API's navigate event, cancelled and redone as location.replace.
 * - history.pushState (single-page apps): a page-world script turns it into
 *   replaceState, and sends the page's own history.back() and the like to
 *   the peek's history (see patchPageHistory).
 *
 * POST forms and downloads are left alone: they can't be redone safely. So
 * are links that withhold the referrer, which location.replace would send.
 *
 * Known limit: a page's own navigate listener sees a link click as a
 * cancelled push, then a replace that no user started. A router that only
 * intercepts pushes loads the next page in full instead.
 */
function keepOutOfTabHistory(ctx: ContentScriptContext, pushing: (url: string | null) => void) {
  void sendToBackground({ type: 'peek:page-world' }).catch(() => {});
  ctx.addEventListener(window, PUSH_EVENT as keyof WindowEventMap, (event) => {
    const url = (event as CustomEvent<unknown>).detail;
    // Where the reader was, before the page moves on.
    if (typeof url === 'string') remember();
    if (typeof url === 'string' || url === null) pushing(url);
  });
  ctx.addEventListener(window, TRAVERSE_EVENT as keyof WindowEventMap, (event) => {
    const delta = (event as CustomEvent<unknown>).detail;
    if (typeof delta === 'number') void sendToBackground({ type: 'peek:traverse', delta }).catch(() => {});
  });
  navigation?.addEventListener('navigate', (event) => {
    const nav = event as NavigateEvent;
    if (!nav.cancelable || nav.navigationType !== 'push' || nav.formData || nav.downloadRequest != null) return;
    const { url, sameDocument } = nav.destination;
    // pushState and intercepted navigations: the page-world script's part.
    if (sameDocument && !nav.hashChange) return;
    if (!/^https?:/i.test(url) || withholdsReferrer(nav.sourceElement)) return;
    nav.preventDefault();
    pushing(url);
    // A fragment jump is redone at once, so the page reads the new hash
    // straight after setting it, as it would have.
    if (nav.hashChange) {
      remember();
      replace(url);
    }
    // Once this event's dispatch, and with it the cancelled navigation, is over.
    else setTimeout(() => replace(url), 0);
  }, { signal: ctx.signal });
}

/** By the page-world script if it's there, so the page's own navigate listener sees it (see patchPageHistory). */
function replace(url: string) {
  const event = new CustomEvent(REPLACE_EVENT, { detail: url, cancelable: true });
  if (window.dispatchEvent(event)) location.replace(url);
}

function withholdsReferrer(source: Element | null | undefined) {
  if (!source || !/^(a|area|form)$/.test(source.localName)) return false;
  return /\bnoreferrer\b/i.test(source.getAttribute('rel') ?? '')
    || (source.getAttribute('referrerpolicy') ?? '') !== '';
}

/** Entries this page pushed natively, with the tab's history length right after. */
const ownSteps = new Map<string, number>();
/** Browsers keep this many entries per tab; past it a push no longer adds to history.length. */
const HISTORY_CAP = 50;

/**
 * Whether the tab's steps from entry `from` of this page to the newest are
 * all this page's own pushes, back to back: then a step through the tab's
 * history moves this page and nothing else. A frame of the host page adds
 * entries we never hear of; one in between shows in the lengths. (One that
 * only walks its own history meanwhile can't be seen from here.)
 */
function ownRun(entries: { key: string }[], from: number) {
  if (history.length >= HISTORY_CAP) return false;
  let next: number | undefined;
  for (const entry of entries.slice(from)) {
    const length = ownSteps.get(entry.key);
    if (length === undefined || (next !== undefined && length !== next)) return false;
    next = length + 1;
  }
  return next !== undefined && next - 1 === history.length;
}

/**
 * Where the page was scrolled at each address it left for another of its own
 * (a #fragment, a pushState turned into a replacement), for Back to bring
 * back (see restate). By address: the step itself is gone. Its state is the
 * page-world script's to keep: read here, Chromium's per-world cache of
 * history.state would go stale for the page.
 */
const left = new Map<string, { x: number; y: number }>();
function remember() {
  left.set(location.href, { x: scrollX, y: scrollY });
}

/**
 * A step to the document showing now. The same address (a modal's entry):
 * loaded again, with the step's state left behind, so a page drawing a modal
 * from history.state shows it closed. Another #fragment: the document stays,
 * as a native step would keep it (scroll position, what the user typed).
 */
function restate(url: string) {
  if (url === location.href) {
    history.replaceState(null, '', url);
    location.reload();
    return;
  }
  const here = { x: scrollX, y: scrollY };
  const saved = left.get(url);
  remember();
  const hash = new URL(url).hash !== '';
  // The page-world script brings the page's state back with it. Without
  // that script: a real fragment navigation, without the state.
  if (window.dispatchEvent(new CustomEvent(RESTATE_EVENT, { detail: url, cancelable: true }))) {
    location.replace(hash ? url : `${url}#`);
    if (!hash) history.replaceState(null, '', url);
  }
  // Where the reader was at that address; an anchor with none saved stays
  // in view; otherwise the page doesn't move.
  const to = saved ?? (hash ? undefined : here);
  if (to) window.scrollTo(to.x, to.y);
}

function withoutHash(url: string) {
  const hash = url.indexOf('#');
  return hash === -1 ? url : url.slice(0, hash);
}

export function controlPage(action: PageAction) {
  if (action.type === 'reload') {
    location.reload();
    return;
  }
  if (action.type === 'stop') {
    // Also cancels a navigation of this frame that hasn't committed yet.
    window.stop();
    return;
  }
  if (action.type === 'restate') {
    if (/^https?:/i.test(action.url) && withoutHash(action.url) === withoutHash(location.href)) restate(action.url);
    return;
  }
  if (action.type === 'replace') {
    // Only ever a page the peek showed before: never javascript: or the like.
    // The background runs it in the page's world first (see peek:control);
    // this is the fallback, which Firefox credits to no site.
    if (/^https?:/i.test(action.url)) location.replace(action.url);
    return;
  }
  // The adjacent entry, if it is still the one meant. (This world's history
  // is the browser's own, not the one the page patched.)
  const current = navigation?.currentEntry;
  const entries = navigation?.entries() ?? [];
  const target = current && entries[current.index + action.delta];
  if (current && target?.key === action.key) {
    // Back undoes the step that made the current entry; Forward redoes the
    // target's.
    if (Math.abs(action.delta) === 1 && ownRun(entries, action.delta < 0 ? current.index : current.index + action.delta)) {
      history.go(action.delta);
    } else if (target.url && /^https?:/i.test(target.url)) {
      // Load it again: the page's own entry, so its address is no news to it.
      if (withoutHash(target.url) === withoutHash(location.href)) restate(target.url);
      else replace(target.url);
    }
    return;
  }
  // A stale key fails safely if the page changed while the command was in flight.
  void navigation?.traverseTo(action.key).finished.catch(() => {});
}
