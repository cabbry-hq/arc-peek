import type { ContentScriptContext } from '#imports';
import { sendToBackground, type PageAction } from '@/utils/messages';
import { PUSH_EVENT } from '@/utils/tab-history';

// Navigation isn't in this version of lib.dom yet. These keys belong to
// this frame and origin, unlike window.history's joint session history.
interface FrameNavigation extends EventTarget {
  currentEntry: { key: string; index: number } | null;
  entries(): { key: string }[];
  traverseTo(key: string): { finished: Promise<unknown> };
}
const navigation = (window as Window & { navigation?: FrameNavigation }).navigation;

interface NavigateEvent extends Event {
  navigationType: 'push' | 'replace' | 'reload' | 'traverse';
  hashChange: boolean;
  formData: FormData | null;
  downloadRequest: string | null;
  destination: { url: string; sameDocument: boolean };
}

export function watchPageHistory(ctx: ContentScriptContext) {
  const report = (event?: Event, push = false) => {
    const current = navigation?.currentEntry;
    const entries = navigation?.entries();
    const history = current && entries ? {
      key: current.key,
      replace: (event as { navigationType?: string } | undefined)?.navigationType === 'replace',
      back: entries[current.index - 1]?.key,
      forward: entries[current.index + 1]?.key,
      ...(push && { push }),
    } : {};
    void sendToBackground({
      type: 'peek:page', state: { url: location.href, history },
    }).catch(() => {});
  };
  report();
  ctx.addEventListener(window, 'pageshow', (event) => report(event));
  // Also fires for pushState, replaceState, fragment changes and traversals.
  navigation?.addEventListener('currententrychange', (event) => report(event), { signal: ctx.signal });
  keepOutOfTabHistory(ctx, (url) => {
    // Same address: a reload in effect, not a new step.
    if (url !== location.href) report(undefined, true);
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
 *   replaceState (see replacePushState).
 *
 * POST forms and downloads are left alone: they can't be redone safely.
 */
function keepOutOfTabHistory(ctx: ContentScriptContext, pushing: (url: string) => void) {
  void sendToBackground({ type: 'peek:page-world' }).catch(() => {});
  ctx.addEventListener(window, PUSH_EVENT as keyof WindowEventMap, (event) => {
    const url = (event as CustomEvent<unknown>).detail;
    if (typeof url === 'string') pushing(url);
  });
  navigation?.addEventListener('navigate', (event) => {
    const nav = event as NavigateEvent;
    if (!nav.cancelable || nav.navigationType !== 'push' || nav.formData || nav.downloadRequest != null) return;
    const { url, sameDocument } = nav.destination;
    // pushState and intercepted navigations: the page-world script's part.
    if (sameDocument && !nav.hashChange) return;
    if (!/^https?:/i.test(url)) return;
    nav.preventDefault();
    pushing(url);
    // Once this event's dispatch, and with it the cancelled navigation, is over.
    setTimeout(() => location.replace(url), 0);
  }, { signal: ctx.signal });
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
  if (action.type === 'replace') {
    // Only ever a page the peek showed before: never javascript: or the like.
    if (!/^https?:/i.test(action.url)) return;
    location.replace(action.url);
    return;
  }
  // A stale key fails safely if the page changed while the command was in flight.
  void navigation?.traverseTo(action.key).finished.catch(() => {});
}
