import type { ContentScriptContext } from '#imports';
import { imageFromEvent, linkFromEvent, toPeekableUrl } from '@/utils/links';
import { DIRECT_PEEK_ATTR, MAX_TILES, sendToBackground, type PageState, type SavedTile, type ToContent } from '@/utils/messages';
import { getSettings, watchSettings, type Settings } from '@/utils/settings';
import { watchHolds } from './hold';
import { controlPage, watchPageHistory } from './page-history';
import { modernScrollbars } from './scrollbars';
import { deepActiveElement, escapeClosesPeek } from './escape-layers';
import { TileLayout } from './floating-tile';
import { PeekView } from './peek-view';
import { reportPageSurface } from './theme';

/** For a page of ours that runs the peeks itself (the tour), where no content script does. */
export interface PeekHooks {
  /** The peek's stylesheet: only the content script's build can load it by itself. */
  css?: string;
  /**
   * A peek is on top, in `dialog`: it just opened, or came in front of the
   * others. Its attributes say how it shows (data-tile, data-compact).
   */
  onShown?: (dialog: HTMLDialogElement, peek: PeekRemote) => void;
  /** Hands over a way to open a peek without a gesture. */
  onReady?: (open: (url: string, from: DOMRect | null) => void) => void;
  /** A page that can't load leaves its peek open with a message, whatever the user's setting. */
  keepBlocked?: boolean;
}

/** How a peek shows. What is left out stays as it is. */
export interface PeekPose {
  mode?: 'sheet' | 'floating' | 'mini';
  compact?: boolean;
  menu?: boolean;
}

/** Works a peek from code: its own controls only take the user's clicks. */
export interface PeekRemote {
  /** Shows the peek this way, with its usual motion. Saves no setting. */
  pose(pose: PeekPose): void;
  close(): Promise<void>;
}

/** Everything Arc Peek does in one frame: the triggers, and in the top frame the peeks. */
export async function runPeeks(ctx: ContentScriptContext, hooks: PeekHooks = {}) {
  const isTop = window === window.top;
  /** This frame is (inside) a page shown in a peek. Known shortly after start. */
  let insidePeek = false;
  let previewPage = false;
  void peekDepth(isTop).then((depth) => {
    if (depth == null || !ctx.isValid) return;
    insidePeek = true;
    if (depth === 0) {
      previewPage = true;
      watchPeekedPage(ctx);
    }
  });
  let settings: Settings | null = null;
  const ready = getSettings().then((value) => (settings = value));

  const peeks = isTop ? createPeekStack(ctx, () => settings, hooks) : null;
  if (peeks) hooks.onReady?.((url, from) => void peeks.open(url, from));
  if (peeks && /^https?:$/.test(location.protocol)) {
    const restore = async () => {
      const [tiles] = await Promise.all([
        sendToBackground<SavedTile[] | null>({ type: 'peek:restore' }).catch(() => null), ready,
      ]);
      if (Array.isArray(tiles) && ctx.isValid) await peeks.restore(tiles);
    };
    // Once the page has its styles (the tiles take their scheme from it) and
    // the background has seen this document commit, which drops the last
    // document's rules: before that, a restored tile's new rule could go too.
    // One frame later: a stylesheet still loading at DOMContentLoaded has
    // applied by the first frame it would have blocked.
    const restoreSoon = () => ctx.requestAnimationFrame(() => void restore());
    if (document.readyState !== 'loading') restoreSoon();
    else ctx.addEventListener(document, 'DOMContentLoaded', restoreSoon, { once: true });
    ctx.addEventListener(window, 'pageshow', (e) => {
      if (e.isTrusted && e.persisted) void restore();
    });
  }
  ctx.onInvalidated(
    watchSettings((value) => {
      settings = value;
      peeks?.applySettings(value);
    }),
  );

  /**
   * Open from this frame: directly in the top frame, relayed from sub-frames.
   * `instant` for keyboard triggers: something you call up with a key shows
   * up at once, like a command palette, with no animation to wait through.
   */
  const peek = (url: string, originEl: Element | null, { instant = false } = {}) => {
    if (peeks) void peeks.open(url, originEl?.getBoundingClientRect() ?? null, { instant });
    else void sendToBackground({ type: 'peek:relay-open', url, instant });
  };

  // No peeks from inside a peek: links there behave like ordinary links
  // (a click navigates within the peek), so none of the triggers below apply.
  const triggersOn = () => !insidePeek;

  // ---- Trigger: modifier + click --------------------------------------
  const modifierHeld = (e: MouseEvent) => {
    if (!triggersOn() || !settings?.modifierClick || e.ctrlKey || e.metaKey) return false;
    return settings.clickModifier === 'alt' ? e.altKey && !e.shiftKey : e.shiftKey && !e.altKey;
  };
  // Capture phase on window: we run before the site's own handlers, so sites
  // that stop propagation (Facebook, Gmail, ...) can't swallow the click.
  // `isTrusted` everywhere: a page must not be able to open a peek (and so
  // switch on the header rule for its tab) by dispatching fake events.
  ctx.addEventListener(window, 'click', (event) => {
    if (!event.isTrusted || event.button !== 0 || !modifierHeld(event)) return;
    const url = linkFromEvent(event);
    if (!url) return;
    event.preventDefault(); // Shift opens a window, Alt downloads
    event.stopImmediatePropagation();
    peek(url, originElement(event));
  }, { capture: true });
  // Shift+mousedown would otherwise extend the text selection.
  ctx.addEventListener(window, 'mousedown', (event) => {
    if (event.isTrusted && event.button === 0 && modifierHeld(event) && linkFromEvent(event)) {
      event.preventDefault();
    }
  }, { capture: true });

  // ---- Trigger: click and hold a link or an image ----------------------
  watchHolds(ctx, {
    duration: () => (triggersOn() && settings?.holdToPeek ? settings.holdDuration : null),
    style: () => settings?.holdStyle ?? 'fill',
    resolve: (event) => {
      const image = imageFromEvent(event);
      // A linked image peeks its link; a bare image peeks the image itself.
      const url = linkFromEvent(event) ?? (image ? toPeekableUrl(image.currentSrc || image.src) : null);
      const el = url ? originElement(event) : null;
      return url && el ? { url, el } : null;
    },
    onComplete: ({ url, el }) => peek(url, el),
  });

  // ---- Trigger: keyboard shortcut on the hovered link -----------------
  let hovered: { url: string; el: Element } | null = null;
  ctx.addEventListener(window, 'pointerover', (event) => {
    const url = triggersOn() ? linkFromEvent(event) : null;
    const el = url ? originElement(event) : null;
    hovered = url && el ? { url, el } : null;
  }, { capture: true, passive: true });
  ctx.addEventListener(window, 'pointerout', (event) => {
    if (!event.relatedTarget) hovered = null; // pointer left this frame
  });

  // ---- Escape ---------------------------------------------------------
  // Escape in a peek closes it, unless the page has something open that
  // Escape would close (see escape-layers.ts); twice quickly always closes.
  // Not preventDefault: many sites call it on every Escape.
  /** Cleared once the background says this tab isn't a fallback peek window. */
  let mayBePeekWindow = isTop;
  let escapeUpAfterClose = 0;
  ctx.addEventListener(window, 'keydown', (event) => {
    if (!event.isTrusted || event.key !== 'Escape' || event.isComposing) return;
    if (insidePeek) {
      if (escapeClosesPeek()) void sendToBackground({ type: 'peek:escape' });
    } else if (peeks?.handlesEscape()) {
      // Ours, not the page's: the page behind shouldn't also close a menu.
      event.preventDefault();
      event.stopImmediatePropagation();
      void peeks.escape();
      escapeUpAfterClose = Date.now();
    } else if (mayBePeekWindow) {
      // The background closes this window if it is a fallback peek. Asked
      // once per page: a "no" holds for the page's lifetime.
      void sendToBackground<boolean>({ type: 'peek:window-escape' }).then(
        (closed) => (mayBePeekWindow = closed),
        () => {},
      );
    }
  }, { capture: true });

  // Focus moving into a tile's page brings the tile to the front. Only this
  // frame sees it: the top document gets no event when focus goes from one
  // tile's frame to another's. Raising the tile takes focus out of the page
  // for a moment, so what the user clicked into gets it back afterwards.
  /** What has focus in this page while the tile comes forward; undefined otherwise. */
  let focusing: Element | null | undefined;
  ctx.addEventListener(window, 'focusin', (event) => {
    // The field itself, also inside a shadow root.
    if (event.isTrusted && focusing !== undefined) focusing = event.composedPath()[0] as Element;
  }, { capture: true });
  ctx.addEventListener(window, 'focus', (event) => {
    if (!event.isTrusted || event.target !== window || !insidePeek || focusing !== undefined) return;
    const active = deepActiveElement();
    focusing = active && active !== document.body ? active : null;
    void sendToBackground({ type: 'peek:focus' }).catch(() => {}).then(() => {
      const element = focusing;
      focusing = undefined;
      if (!(element instanceof HTMLElement || element instanceof SVGElement)) return;
      const restore = () => {
        if (element.isConnected && deepActiveElement() !== element) element.focus({ preventScroll: true });
      };
      // Only once focus is back in this page (through the peek page, a
      // moment later): if it doesn't come, the user has moved on.
      if (document.hasFocus()) restore();
      else {
        window.addEventListener('focus', restore, { once: true });
        setTimeout(() => window.removeEventListener('focus', restore), FOCUS_BACK_MS);
      }
    });
  });

  ctx.addEventListener(window, 'keyup', (event) => {
    if (event.key !== 'Escape' || Date.now() - escapeUpAfterClose > 1000) return;
    escapeUpAfterClose = 0;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });

  // ---- Messages from the background -----------------------------------
  const onMessage = (message: ToContent) => {
    if (!ctx.isValid) return;
    switch (message.type) {
      case 'peek:control':
        if (!isTop && previewPage) controlPage(message.action);
        break;
      case 'peek:page':
        peeks?.updatePage(message.peekId, message.state);
        break;
      case 'peek:loading':
        peeks?.find(message.peekId)?.setLoading(message.loading, message.failed);
        break;
      case 'peek:hovered':
        if (hovered?.el.isConnected) peek(hovered.url, hovered.el, { instant: true });
        break;
      case 'peek:open':
        if (peeks && /^https?:\/\//i.test(message.url)) void peeks.open(message.url, null, { instant: message.instant });
        break;
      case 'peek:close-top':
        // Only Esc sends this. The peek is gone before the key comes back up,
        // so that keyup lands on the page: swallow it, in case the page acts
        // on Escape's keyup.
        void peeks?.escape(message.peekId);
        escapeUpAfterClose = Date.now();
        break;
      case 'peek:blocked':
        void peeks?.handleBlocked(message.peekId, message.url);
        break;
      case 'peek:traverse':
        peeks?.find(message.peekId)?.traverse(message.delta);
        break;
      case 'peek:front':
        peeks?.find(message.peekId)?.bringToFront();
        break;
      case 'peek:dismiss':
        void peeks?.find(message.peekId)?.close();
        break;
      case 'peek:retry':
        peeks?.find(message.peekId)?.reload();
        break;
      case 'peek:reframe':
        peeks?.find(message.peekId)?.reframe(message.url);
        break;
    }
  };
  browser.runtime.onMessage.addListener(onMessage);
  ctx.onInvalidated(() => browser.runtime.onMessage.removeListener(onMessage));
}

/**
 * How deep inside a peek this frame is: 0 for the page a peek shows, 1 for a
 * frame in that page, and so on; null outside peeks. A direct peek (no peek
 * page, see PeekView.direct) marks its iframe. Otherwise Chrome lists the
 * frame's ancestors in location.ancestorOrigins. In Firefox the peek page
 * hides itself there (see peek/main.ts), so the background works it out from
 * the tab's frame tree.
 */
async function peekDepth(isTop: boolean): Promise<number | null> {
  if (isTop) return null;
  const direct = directPeekDepth();
  if (direct != null) return direct;
  const ancestors = location.ancestorOrigins;
  // A direct frame can navigate across origins. It then loses access to
  // frameElement and has no extension ancestor to identify it.
  if (import.meta.env.FIREFOX || !ancestors || (window.parent === window.top && !window.frameElement)) {
    return sendToBackground<number | null>({ type: 'peek:depth' }).catch(() => null);
  }
  const peekOrigin = new URL(browser.runtime.getURL('/')).origin;
  const depth = Array.from(ancestors).indexOf(peekOrigin);
  return depth === -1 ? null : depth;
}

/**
 * Walks up through same-origin parents to the iframe of a direct peek. A
 * cross-origin frame inside the peeked page stops the walk: it can't see its
 * parent's frameElement (Firefox's background check still finds it).
 */
function directPeekDepth(): number | null {
  let win: Window = window;
  for (let depth = 0; depth < 32 && win !== win.top; depth++) {
    let element: Element | null;
    try {
      element = win.frameElement;
    } catch {
      return null;
    }
    if (!element) return null;
    if (element.hasAttribute(DIRECT_PEEK_ATTR)) return depth;
    win = win.parent;
  }
  return null;
}

/** For the page a peek shows (not the frames inside it). */
function watchPeekedPage(ctx: ContentScriptContext) {
  watchPageHistory(ctx);
  modernScrollbars(ctx);
  // ---- Frame-busting pages ----------------------------------------------
  // Some sites keep <body> hidden unless they are the top window, so the
  // header rule lets them load but they show nothing. Report it so the
  // background can move the peek into a window.
  const checkLater = () => ctx.setTimeout(() => {
    if (looksHidden()) void sendToBackground({ type: 'peek:frame-blank' });
  }, 2500);
  if (document.readyState === 'complete') checkLater();
  else ctx.addEventListener(window, 'load', checkLater);

  // The page shown in a peek tells the next peek of its site what to start on.
  reportPageSurface(ctx);
}

function looksHidden() {
  return [document.documentElement, document.body].some((el) => {
    if (!el) return false;
    const style = getComputedStyle(el);
    return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
  });
}

/** The link or image the gesture started on, used to animate from it. */
function originElement(event: Event): Element | null {
  for (const node of event.composedPath()) {
    if (node instanceof Element && ['a', 'area', 'img'].includes(node.localName)) return node;
  }
  return null;
}

/** How long a tile's page waits for focus to come back after its tile came forward. */
const FOCUS_BACK_MS = 500;

/**
 * Peeks live in the top frame: up to MAX_TILES floating tiles, and one modal
 * sheet over them. While a sheet is open no other peek opens.
 */
function createPeekStack(ctx: ContentScriptContext, getSettings: () => Settings | null, hooks: PeekHooks) {
  /** Back to front, as they stack on screen: the last one is on top. */
  const stack: PeekView[] = [];
  const layout = new TileLayout();
  /** Bumped by each restore, so one cut short by pagehide doesn't carry on. */
  let restoring = 0;
  /** The peeks showing as a modal sheet (or about to), not as a tile. */
  const sheets = new Set<PeekView>();
  let leaving = false;
  let scrollLock: (() => void) | null = null;

  /** Saved tiles waiting for the sheet to go (see restore). */
  let pendingRestore: SavedTile[] | null = null;
  /** The saved tiles (by their last peek's id) this page has already brought back. */
  const restored = new Set<string>();
  const syncScrollLock = () => {
    if (sheets.size === 0 && pendingRestore) {
      const tiles = pendingRestore;
      pendingRestore = null;
      queueMicrotask(() => void stackApi.restore(tiles));
    }
    if (sheets.size > 0) scrollLock ??= lockScroll();
    else {
      scrollLock?.();
      scrollLock = null;
    }
  };

  const onModal = (view: PeekView, modal: boolean) => {
    if (modal) sheets.add(view);
    else {
      sheets.delete(view);
      // A sheet that floats joins the other tiles. Past MAX_TILES, the one
      // used least recently (the furthest back) closes, and its saved state
      // with it.
      const tiles = stack.filter((other) => !sheets.has(other));
      for (const old of tiles.slice(0, -MAX_TILES)) void old.close();
    }
    syncScrollLock();
  };

  /**
   * Moves a tile to the top of the stack; false if it was there already, or
   * if a sheet is open: the tiles stay behind it (and a sheet closing can
   * hand focus back to a tile, which is not the user reaching for it).
   */
  const toFront = (view: PeekView) => {
    const index = stack.indexOf(view);
    if (sheets.size > 0 || index === -1 || index === stack.length - 1) return false;
    stack.splice(index, 1);
    stack.push(view);
    return true;
  };

  /** The peek Escape on the host side is for: the sheet, or the tile that has focus. */
  const escapeTarget = () => stack.findLast((view) => view.handlesEscape);

  const onClosed = (view: PeekView) => {
    const index = stack.indexOf(view);
    if (index !== -1) stack.splice(index, 1);
    sheets.delete(view);
    // The background drops this peek's own header rule, not the other peek's.
    if (!leaving) void sendToBackground({ type: 'peek:release', peekId: view.id }).catch(() => {});
    if (stack.length === 0) observer.disconnect();
    syncScrollLock();
  };

  const closeAll = () => {
    for (const view of [...stack]) void view.close();
  };
  ctx.onInvalidated(closeAll);
  // The top-frame commit releases this document's rule. Detach the UI even
  // for bfcache so pageshow can pick up the tab's latest tile, or its closure.
  ctx.addEventListener(window, 'pagehide', (event) => {
    if (!event.isTrusted) return;
    leaving = true;
    restoring++;
    restored.clear(); // a page back from the cache restores them all again
    closeAll();
  });
  ctx.addEventListener(window, 'pageshow', () => { leaving = false; });
  // Some apps wipe foreign elements from <html>. A peek removed that way must
  // still be closed, or the scroll lock and header rule would stay behind.
  const observer = new MutationObserver(() => {
    // A copy: close() takes the view out of the stack as it goes.
    for (const view of [...stack]) if (!view.isAttached) void view.close();
  });
  ctx.onInvalidated(() => observer.disconnect());

  // A peeked page on the host's own origin can run a frame-buster
  // (`top.location = self.location`) and take over the tab: Chrome blocks that
  // only for cross-origin frames. The event can't say which frame started the
  // navigation, so while a sheet is open (the page behind it is inert) the tab
  // navigates only when the user asked for it. Tiles stay open while the user
  // works on the page, whose own scripts navigate too (a button's handler, a
  // login redirect): then only a navigation to the very page a tile shows,
  // which is what a frame-buster does, is held back.
  const navigation = (window as Window & { navigation?: EventTarget }).navigation;
  navigation?.addEventListener('currententrychange', (event) => {
    if ((event as Event & { navigationType: string }).navigationType !== 'replace') {
      for (const view of stack) view.hostEntryChanged();
    }
  }, { signal: ctx.signal });
  navigation?.addEventListener('navigate', (event) => {
    const nav = event as Event & {
      userInitiated: boolean;
      hashChange: boolean;
      navigationType: string;
      destination: { url: string; sameDocument: boolean };
    };
    if (stack.length === 0 || !nav.cancelable || nav.userInitiated) return;
    // pushState / replaceState (SPA routers) don't leave the page.
    if (nav.hashChange || nav.destination.sameDocument) return;
    if (nav.navigationType === 'traverse' || nav.navigationType === 'reload') return;
    if (sheets.size === 0 && !stack.some((view) => view.shows(nav.destination.url))) return;
    nav.preventDefault();
  }, { signal: ctx.signal });

  const stackApi = {
    find: (id: string) => stack.find((view) => view.id === id),

    updatePage(id: string, state: PageState) {
      const view = stackApi.find(id);
      // The peeks' frames share the tab's history: a traversal in the other
      // peek across this new entry would rewind this one too.
      if (view?.updatePage(state)) for (const other of stack) if (other !== view) other.hostEntryChanged();
    },
    handlesEscape: () => !!escapeTarget(),

    async open(url: string, originRect: DOMRect | null, options: { instant?: boolean; restore?: SavedTile } = {}) {
      const { instant, restore } = options;
      const settings = getSettings();
      // A new peek opens over the floating tiles, never over a sheet: that
      // also covers the context menu and the shortcut used inside a sheet,
      // which reach the top frame through the background.
      if (leaving || !settings || sheets.size > 0) return;
      if (stack.length === 0) observer.observe(document.documentElement, { childList: true });
      const onRefused = (view: PeekView) => void stackApi.handleBlocked(view.id, view.url);
      const view = new PeekView({
        ctx, url, originRect, instant, restore, settings, layout, hooks, onModal, onClosed, onRefused, toFront,
      });
      stack.push(view); // before mounting, so a quick second trigger is ignored
      // The tile below stays as it is: live, inert while the sheet is modal.
      if (!restore) onModal(view, true);
      try {
        await view.mount();
      } catch (error) {
        console.error('[Arc Peek] could not open peek', error);
        await view.close();
        await sendToBackground({ type: 'peek:open-window', url });
      }
    },

    /**
     * The tab's saved tiles, back to front. Tiles the user floated meanwhile
     * stay: only as many come back as there is room for, and behind them.
     */
    async restore(tiles: SavedTile[]) {
      // A sheet the user opened before the page was ready: the tiles come
      // back once it closes or floats.
      if (sheets.size > 0) {
        pendingRestore = tiles;
        return;
      }
      const own = stack.filter((view) => !sheets.has(view));
      // A tile floated before the page was ready is saved already, and open.
      const missing = tiles.filter((tile) => !restored.has(tile.peekId) && !stack.some((view) => view.id === tile.peekId));
      const room = Math.max(0, MAX_TILES - own.length);
      const run = ++restoring;
      // One after another, so they enter the top layer in their saved order.
      for (const tile of missing.slice(Math.max(0, missing.length - room))) {
        if (run !== restoring || leaving) return;
        // A sheet opened meanwhile: the rest come back once it's gone.
        if (sheets.size > 0) {
          pendingRestore = tiles;
          return;
        }
        restored.add(tile.peekId);
        await stackApi.open(tile.url, null, { instant: true, restore: tile });
      }
      for (const view of own) view.bringToFront();
    },

    /**
     * Escape: in the page of peek `peekId` when the background names one (and
     * only that peek, even if it has just closed), otherwise on the host side.
     */
    escape(peekId?: string) {
      const view = peekId ? stackApi.find(peekId) : escapeTarget() ?? stack.at(-1);
      return view?.escape();
    },

    /** `url` is the page that failed, which may differ from the link that was peeked. */
    async handleBlocked(peekId: string, url: string) {
      const view = stackApi.find(peekId);
      const settings = getSettings();
      if (!view || !settings) return;
      if (hooks.keepBlocked || settings.blockedFallback === 'message') {
        view.showBlocked(url);
        return;
      }
      await view.close();
      await sendToBackground({ type: 'peek:open-window', url });
    },

    applySettings(settings: Settings) {
      for (const view of stack) view.applySettings(settings);
    },
  };
  return stackApi;
}

/**
 * Stop the page behind the peek from scrolling; returns the undo function.
 * Where the page shows a classic scrollbar (Windows, Linux), hiding the
 * overflow takes that scrollbar away and the page re-lays out 15px wider
 * just as the sheet starts to move. A stable gutter keeps its width.
 */
function lockScroll() {
  const root = document.documentElement;
  // <html> holds the page's scroll. Hiding <body>'s overflow as well made it
  // clip to the viewport, which threw pages like Wikipedia and GitHub back to
  // the top. Only lock <body> where it is the page's own scroller.
  const body = document.body as HTMLElement | null;
  const bodyScrolls = !!body && /auto|scroll/.test(getComputedStyle(body).overflowY);
  const targets = bodyScrolls ? [root, body] : [root];
  // Save the longhands with their priority: a page that set overflow-x alone,
  // or with !important, gets exactly that back.
  const props = ['overflow-x', 'overflow-y'];
  const saved = targets.map((el) =>
    props.map((prop) => [prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)] as const),
  );
  const gutter = [root.style.getPropertyValue('scrollbar-gutter'), root.style.getPropertyPriority('scrollbar-gutter')] as const;
  const hasScrollbar = innerWidth - root.clientWidth > 0;
  if (hasScrollbar) root.style.setProperty('scrollbar-gutter', 'stable', 'important');
  for (const el of targets) el.style.setProperty('overflow', 'hidden', 'important');
  return () => {
    targets.forEach((el, i) => {
      for (const [prop, value, priority] of saved[i]!) el.style.setProperty(prop, value, priority);
    });
    if (hasScrollbar) root.style.setProperty('scrollbar-gutter', gutter[0], gutter[1]);
  };
}
