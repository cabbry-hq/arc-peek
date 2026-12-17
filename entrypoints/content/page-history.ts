import type { ContentScriptContext } from '#imports';
import { sendToBackground, type PageAction } from '@/utils/messages';

// Navigation isn't in this version of lib.dom yet. These keys belong to
// this frame and origin, unlike window.history's joint session history.
interface FrameNavigation extends EventTarget {
  currentEntry: { key: string; index: number } | null;
  entries(): { key: string }[];
  traverseTo(key: string): { finished: Promise<unknown> };
}
const navigation = (window as Window & { navigation?: FrameNavigation }).navigation;

export function watchPageHistory(ctx: ContentScriptContext) {
  const report = (event?: Event) => {
    const current = navigation?.currentEntry;
    const entries = navigation?.entries();
    const history = current && entries ? {
      key: current.key,
      replace: (event as { navigationType?: string } | undefined)?.navigationType === 'replace',
      back: entries[current.index - 1]?.key,
      forward: entries[current.index + 1]?.key,
    } : {};
    void sendToBackground({
      type: 'peek:page', state: { url: location.href, history },
    }).catch(() => {});
  };
  report();
  ctx.addEventListener(window, 'pageshow', report);
  // Also fires for pushState, replaceState, fragment changes and traversals.
  navigation?.addEventListener('currententrychange', report, { signal: ctx.signal });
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
