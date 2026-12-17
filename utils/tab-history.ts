/** Fired on window by the page-world script before it turns a pushState into a replaceState. */
export const PUSH_EVENT = 'arc-peek:push';

/**
 * Runs in the page's own world (scripting.executeScript, world MAIN), in the
 * page a peek shows: its pushState becomes replaceState, so a single-page app
 * adds nothing to the tab's history. Serialized, so self-contained: the event
 * name is passed in. Tells the content script first, with the new address.
 */
export function replacePushState(event: string) {
  const proto = History.prototype;
  const mark = Symbol.for('arc-peek.push-state');
  if ((proto as unknown as Record<symbol, boolean>)[mark]) return;
  const replaceState = proto.replaceState;
  Object.defineProperty(proto, mark, { value: true });
  Object.defineProperty(proto, 'pushState', {
    configurable: true,
    writable: true,
    value: function pushState(this: History, data: unknown, unused: string, url?: string | URL | null) {
      let next: string | undefined;
      try {
        next = url == null ? location.href : new URL(String(url), location.href).href;
      } catch {} // replaceState throws the same error pushState would have
      if (next) window.dispatchEvent(new CustomEvent(event, { detail: next }));
      return replaceState.call(this, data, unused, url);
    },
  });
}
