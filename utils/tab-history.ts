/** Fired on window by the page-world script before it turns a pushState into a replaceState (null: it failed). */
export const PUSH_EVENT = 'arc-peek:push';
/** Fired on window by the page-world script for the page's own history.back(), forward() and go(n). */
export const TRAVERSE_EVENT = 'arc-peek:traverse';
/** Fired on window by the content script: the page-world script redoes a navigation as location.replace. */
export const REPLACE_EVENT = 'arc-peek:replace';

/**
 * Runs in the page's own world (scripting.executeScript, world MAIN), in the
 * page a peek shows. Serialized, so self-contained: the event names are
 * passed in.
 *
 * - pushState to a new address becomes replaceState, so a single-page app
 *   adds nothing to the tab's history. The content script hears of it first,
 *   with the new address (and again, with null, if replaceState refused).
 * - history.back(), forward() and go(n) walk the peek's own history instead:
 *   with the page's steps kept out of the tab's history, the native call
 *   would walk the tab's, and take the host page back.
 * - The content script cancels link navigations to redo them as replacements
 *   (see keepOutOfTabHistory). A page's own navigate listener that calls
 *   intercept() on that cancelled event would throw; it gets the replacement
 *   to intercept instead. The replacement starts here, in the page's world:
 *   Firefox shows the page no navigate event for one the extension starts.
 */
export function patchPageHistory(pushEvent: string, traverseEvent: string, replaceEvent: string) {
  const proto = History.prototype;
  const mark = Symbol.for('arc-peek.page-history');
  if ((proto as unknown as Record<symbol, boolean>)[mark]) return;
  Object.defineProperty(proto, mark, { value: true });
  const { replaceState } = proto;
  const define = (target: object, name: string, value: (...args: never[]) => unknown) =>
    Object.defineProperty(target, name, { configurable: true, writable: true, value });

  const { pushState } = proto;
  define(proto, 'pushState', function (this: History, data: unknown, unused: string, url?: string | URL | null) {
    let next: string | undefined;
    try {
      // Resolved as pushState resolves it; an empty URL is the current one.
      const raw = url == null ? '' : String(url);
      next = raw === '' ? location.href : new URL(raw, document.baseURI).href;
    } catch {} // replaceState throws the same error pushState would have
    // An entry for state alone (a modal the page closes on popstate) stays
    // native: the page's Back must find it and fire popstate. It is one more
    // step in the tab's history, a lesser harm than a modal that won't close.
    if (next === location.href) return pushState.call(this, data, unused, next);
    if (next) window.dispatchEvent(new CustomEvent(pushEvent, { detail: next }));
    try {
      return replaceState.call(this, data, unused, next ?? url);
    } catch (error) {
      // Not a step after all (another origin, state that can't be cloned).
      if (next) window.dispatchEvent(new CustomEvent(pushEvent, { detail: null }));
      throw error;
    }
  });

  const traverse = (delta: number) => window.dispatchEvent(new CustomEvent(traverseEvent, { detail: delta }));
  const { go } = proto;
  define(proto, 'back', function back() {
    traverse(-1);
  });
  define(proto, 'forward', function forward() {
    traverse(1);
  });
  define(proto, 'go', function (this: History, delta?: number) {
    const steps = Math.trunc(Number(delta) || 0);
    // go() and go(0) reload, which stays in this frame.
    if (steps === 0) return go.call(this, 0);
    traverse(steps);
  });

  window.addEventListener(replaceEvent, (event) => {
    const url = (event as CustomEvent<unknown>).detail;
    if (typeof url !== 'string' || !/^https?:/i.test(url)) return;
    event.preventDefault(); // tells the content script it's done
    location.replace(url);
  });

  const NavigateEvent = (window as Window & { NavigateEvent?: { prototype: object } }).NavigateEvent;
  const intercept = NavigateEvent?.prototype && Reflect.get(NavigateEvent.prototype, 'intercept') as
    ((this: Event, options?: unknown) => void) | undefined;
  if (NavigateEvent && intercept) {
    define(NavigateEvent.prototype, 'intercept', function (this: Event, options?: unknown) {
      if (this.defaultPrevented) return;
      return intercept.call(this, options);
    });
  }
}
