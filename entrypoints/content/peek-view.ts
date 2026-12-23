import { createShadowRootUi, type ContentScriptContext } from '#imports';
import { DIRECT_PEEK_ATTR, peekPageUrl, sendToBackground, type PageAction, type PageState, type SavedTile } from '@/utils/messages';
import { SIZE_LIMITS, updateSettings, type Settings } from '@/utils/settings';
import { surfaceFor } from '@/utils/surfaces';
import { PeekHistory } from './peek-history';
import { FloatingTile, type TileLayout } from './floating-tile';
import { MENU_ICONS, PeekMenu } from './peek-menu';
import type { PeekHooks, PeekPose, PeekRemote } from './run';
import { schemeBehindSheet } from './theme';

const ICONS = {
  back: 'M15 4.5 7.5 12l7.5 7.5',
  forward: 'M9 4.5 16.5 12 9 19.5',
  /** Material Symbols refresh, Apache 2.0 (public/material-symbols.txt). */
  reload: 'M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z',
  stop: 'M6 6l12 12M18 6 6 18',
  /** Sheet: a small window lifting into the top-right corner. */
  float: 'M10 19H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3M21 14v2a3 3 0 0 1-3 3h-4M15 4h4a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z',
  /** Sheet: a box with an arrow leaving it, as for any link that opens a tab. */
  tab: 'M10 5H7a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3v-3M14 4h6v6M20 4l-9 9',
  /** Tile: arrows pointing in. */
  shrink: 'M4 4l6 6M10 5v5H5M20 20l-6-6M14 19v-5h5',
  /** Tile: a scan frame, corners only, open in the middle of each side. */
  expand: 'M9 4H6a2 2 0 0 0-2 2v3M20 9V6a2 2 0 0 0-2-2h-3M4 15v3a2 2 0 0 0 2 2h3M15 20h3a2 2 0 0 0 2-2v-3',
  close: 'M6 6l12 12M18 6 6 18',
};
type Icon = keyof typeof ICONS;

/** The two buttons that change with the mode: what they do, and how they look. */
const MODE_ACTIONS = {
  minimize: {
    sheet: { icon: 'float', label: 'Float in a corner' },
    tile: { icon: 'shrink', label: 'Shrink to thumbnail' },
  },
  maximize: {
    sheet: { icon: 'tab', label: 'Open in new tab' },
    tile: { icon: 'expand', label: 'Back to full size' },
  },
} satisfies Record<string, Record<'sheet' | 'tile', { icon: Icon; label: string }>>;

function control(action: string, label: string, icon = action as Icon) {
  return `<button type="button" class="icon" data-action="${action}" title="${label}" aria-label="${label}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[icon]}"/></svg>
  </button>`;
}

/** iOS drawer curve: fast start, long soft landing. For the sheet coming in. */
const EASE_DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)';
/** Strong ease-out, for fades and for leaving: responsive from the first frame. */
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const OPEN_MS = 460;
/** Longest the loading bar runs without word that the page finished. */
const LOADING_CAP_MS = 20_000;
/** Fraction of the open after which the backdrop starts to blur. */
const BLUR_AT = 0.55;
/** "Grow" starts about as wide as the link, within these bounds of the sheet's size. */
const GROW_SCALE_MIN = 0.06;
const GROW_SCALE_MAX = 0.25;
/** "Slide up" rises from slightly smaller than full size. */
const SLIDE_FROM_SCALE = 0.94;
const MIN_PX = { width: 320, height: 240 };

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

interface PeekViewOptions {
  ctx: ContentScriptContext;
  url: string;
  /** Where the link sat on screen, for the "grow from link" animation. */
  originRect: DOMRect | null;
  /** Opened from the keyboard: appear at once, no animation. */
  instant?: boolean;
  /** A tile saved by the tab's last document, to reopen as it was. */
  restore?: SavedTile;
  settings: Settings;
  /** Shared by the tab's tiles, to keep out of each other's way. */
  layout: TileLayout;
  hooks: PeekHooks;
  /** The peek became a modal sheet (true) or a floating tile (false). */
  onModal: (view: PeekView, modal: boolean) => void;
  onClosed: (view: PeekView) => void;
  /** The user reached for this tile: move it to the front. False if it already was. */
  toFront: (view: PeekView) => boolean;
  /** The header rule couldn't be installed: the page would refuse to show. */
  onRefused: (view: PeekView) => void;
}

export class PeekView implements PeekRemote {
  readonly id = crypto.randomUUID();
  readonly url: string;
  /**
   * A link to this page's own origin is shown in the peek's frame directly.
   * Through the peek page, the extension in between makes the frame a
   * cross-site context, so the site's SameSite cookies stay behind and
   * logged-in apps (x.com) fail.
   *
   * Chromium: this script points the frame at the site itself. A load it
   * starts skips the page's own frame-src, which GitHub sets without 'self';
   * one the peek page started was refused there. Firefox: the peek page
   * loads first and moves the frame on, as Firefox lets an extension page's
   * load past the page's frame-src, but runs no header rule and reports no
   * navigation start for a load this script starts.
   */
  readonly direct: boolean;

  private ui?: Awaited<ReturnType<typeof createShadowRootUi<void>>>;
  private dialog!: HTMLDialogElement;
  private tile!: FloatingTile;
  private menu!: PeekMenu;
  private stage!: HTMLElement;
  private frame!: HTMLIFrameElement;
  private address!: HTMLInputElement;
  private currentUrl: string;
  private readonly history: PeekHistory;
  private saved = false;
  private closing: Promise<void> | null = null;
  private settings: Settings;
  /** Set when the site refused; the buttons then open that page, not the original link. */
  private blockedUrl: string | null = null;
  /** Ends the resize in progress, if any. */
  private resizing: AbortController | null = null;
  private loadingCap?: ReturnType<typeof setTimeout>;
  /** What this site painted last time, read while the shadow root is built. */
  private readonly surface: Promise<string | null>;

  constructor(private readonly options: PeekViewOptions) {
    this.currentUrl = this.url = options.url;
    this.history = new PeekHistory(options.restore?.history);
    this.saved = !!options.restore;
    this.direct = URL.canParse(options.url) && new URL(options.url).origin === location.origin;
    this.settings = options.settings;
    this.surface = surfaceFor(options.url).catch(() => null);
  }

  async mount() {
    const { ctx } = this.options;
    const ui = await createShadowRootUi(ctx, {
      name: 'arc-peek-view',
      css: this.options.hooks.css,
      position: 'inline',
      // Closed: the page's scripts can't reach in to click our buttons or read
      // which URL is being previewed.
      mode: 'closed',
      // <html> rather than <body>: some apps re-render <body> and would drop us.
      anchor: () => document.documentElement,
      append: 'last',
      // Keep keystrokes in the peek from reaching the page's own shortcuts.
      isolateEvents: true,
      onMount: (container) => {
        container.innerHTML = `
          <dialog class="peek" aria-label="Peek">
            <button type="button" class="thumbnail" aria-label="Restore floating peek" title="Restore peek or drag to another corner"></button>
            <div class="stage">
              <div class="panel">
                <div class="loading" aria-hidden="true"></div>
                <iframe class="frame" ${this.direct ? DIRECT_PEEK_ATTR : ''}
                  allow="fullscreen; autoplay; clipboard-write; encrypted-media; picture-in-picture"></iframe>
                <div class="blocked" role="alert" hidden>
                  <p class="blocked-title">This site can't be shown in a peek.</p>
                  <p class="blocked-host"></p>
                  <div class="blocked-actions">
                    <button type="button" class="pill" data-action="window">Open in a window</button>
                    <button type="button" class="pill" data-action="tab">Open in a new tab</button>
                  </div>
                </div>
              </div>
              <div class="handle handle-left" data-edge="left"></div>
              <div class="handle handle-right" data-edge="right"></div>
              <div class="handle handle-bottom" data-edge="bottom"></div>
              <div class="handle handle-corner" data-edge="corner"></div>
              <div class="handle handle-bottom-left" data-edge="bottom-left"></div>
              <div class="actions" role="group" aria-label="Peek controls">
                <button type="button" class="grip" title="Drag to move" aria-label="Move peek with arrows, resize with Alt and arrows, minimize with Enter"></button>
                ${control('back', 'Back')}
                ${control('forward', 'Forward')}
                <div class="address">
                  <button type="button" class="icon reload" data-action="reload" title="Reload" aria-label="Reload">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <g class="to-reload"><path transform="translate(0 24) scale(0.025)" d="${ICONS.reload}"/></g>
                      <g class="to-stop"><path d="${ICONS.stop}"/></g>
                    </svg>
                  </button>
                  <input type="text" readonly aria-label="Page address" dir="ltr" spellcheck="false">
                  <button type="button" class="icon more" title="More" aria-label="More" aria-haspopup="menu" aria-expanded="false">
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${MENU_ICONS.more}"/></svg>
                  </button>
                </div>
                ${control('minimize', MODE_ACTIONS.minimize.sheet.label, MODE_ACTIONS.minimize.sheet.icon)}
                ${control('maximize', MODE_ACTIONS.maximize.sheet.label, MODE_ACTIONS.maximize.sheet.icon)}
                ${control('close', 'Close peek (Esc)')}
                <button type="button" class="dots" title="Menu, or drag to move" aria-label="Peek menu" aria-haspopup="menu" aria-expanded="false">
                  <svg viewBox="0 8 24 8" aria-hidden="true"><path d="${MENU_ICONS.dots}"/></svg>
                </button>
              </div>
            </div>
          </dialog>`;
      },
    });
    const surface = await this.surface;
    if (this.closing) return; // closed before it even appeared
    this.ui = ui;
    ui.mount();

    const root = this.ui.uiContainer;
    this.dialog = root.querySelector('dialog')!;
    this.stage = root.querySelector('.stage')!;
    this.frame = root.querySelector('.frame')!;
    this.address = root.querySelector('.address input')!;
    this.updatePage({ url: this.url });
    this.address.addEventListener('focus', () => {
      this.address.value = this.currentUrl;
      this.address.select();
    });
    this.address.addEventListener('click', () => this.address.select());
    this.address.addEventListener('blur', () => this.showHost());
    this.menu = new PeekMenu({
      dialog: this.dialog,
      stage: this.stage,
      icons: ICONS,
      isSheet: () => !this.tile || this.tile.modal,
      drag: (event) => this.tile?.drag(event, 'move'),
      url: () => this.currentUrl,
      onBar: (height, strip) => this.tile?.setBar(height, strip),
    });
    this.applySettings(this.settings);
    this.menu.setCompact(this.settings.compactBar);
    this.tile = new FloatingTile(this.dialog, this.stage, (modal) => {
      this.options.onModal(this, modal);
      this.menu.dismiss();
      for (const action of ['minimize', 'maximize'] as const) {
        const { icon, label } = MODE_ACTIONS[action][modal ? 'sheet' : 'tile'];
        const button = this.button(action);
        button.title = button.ariaLabel = label;
        button.querySelector('path')!.setAttribute('d', ICONS[icon]);
      }
    }, () => {
      if (this.dialog.dataset.tile === 'mini') this.menu.dismiss();
      this.save();
    }, this.options.layout);
    this.tile.setBar(this.menu.barHeight, this.menu.strip);
    this.bindEvents();
    // The frame and buttons match the page they sit on, whatever the OS theme.
    // Sampled before showModal(): a modal dialog makes the page inert, and
    // inert elements drop out of hit testing.
    this.dialog.dataset.scheme = schemeBehindSheet(this.settings);
    if (surface) this.frame.parentElement!.style.setProperty('--page-surface', surface);

    if (this.options.restore) this.tile.restore(this.options.restore);
    else this.dialog.showModal();
    this.options.hooks.onShown?.(this.dialog, this);
    const firstFocus = ui.shadow.activeElement;
    // The page starts loading once the sheet has landed, not during the
    // slide: a same-site page loads in this tab's own renderer, and its
    // parsing and scripts dropped the slide to 10-20 fps. The header rule
    // for the tab is installed meanwhile, before the first request goes out.
    // The blur starts while the sheet is still settling: by BLUR_AT of the
    // open, the drawer curve has covered most of the distance, so the
    // expensive frames land where the motion is too small to see.
    const settle = () => {
      if (!this.closing) this.dialog.dataset.settled = ''; // now the backdrop may blur
    };
    const moving = !this.options.instant && !reducedMotion();
    setTimeout(settle, moving ? Math.round(OPEN_MS * BLUR_AT) : 0);
    const [, ready] = await Promise.all([
      this.animateIn().then(settle),
      sendToBackground<boolean>({
        type: 'peek:prepare', peekId: this.id, url: this.url, restore: this.options.restore?.peekId,
      }).catch(() => false),
    ]);
    this.stage.style.willChange = 'auto'; // landed: free the compositor layer
    if (this.closing) return;
    if (!ready) {
      this.options.onRefused(this);
      return;
    }
    // A direct peek in Chromium loads the site as the frame's first page: a
    // later one would be a step in the tab's history. The background knows
    // the frame by that load (peek:prepare announced it). Any other peek
    // loads the peek page, which reports its own frame (and for a direct
    // peek in Firefox, moves it on to the site).
    this.setLoading(true);
    this.frame.src = this.direct && !import.meta.env.FIREFOX ? this.url : peekPageUrl(this.url, this.id, surface, this.direct);
    // Hand focus to the page unless the user has already moved it (Tab).
    const focused = ui.shadow.activeElement;
    if (this.tile.modal && (!focused || focused === firstFocus)) this.frame.focus();
  }

  applySettings(settings: Settings) {
    const barChanged = settings.compactBar !== this.settings.compactBar;
    this.settings = settings;
    if (!this.ui) return; // still mounting; mount() applies this.settings
    this.dialog.dataset.backdrop = settings.backdrop;
    this.dialog.style.setProperty('--peek-w', String(settings.width));
    this.dialog.style.setProperty('--peek-h', String(settings.height));
    // Only its own change: another setting's must not undo a pose (see pose).
    if (barChanged) this.menu.setCompact(settings.compactBar);
  }

  pose({ mode, compact, menu }: PeekPose) {
    if (this.closing || !this.tile) return;
    if (!menu) this.menu.dismiss();
    if (mode) this.tile.to(mode);
    if (compact !== undefined) this.menu.setCompact(compact, true);
    if (menu) this.menu.present();
  }

  /** Escape in the peek: closes its menu if one is open, otherwise the peek. */
  escape(): Promise<void> {
    return this.menu?.escape() ? Promise.resolve() : this.close();
  }

  /** Leave Escape to the host page while the user is working there. */
  get handlesEscape() {
    return !this.tile || this.tile.modal || !!this.ui?.shadow.activeElement;
  }

  private button(action: string) {
    return this.dialog.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  }

  private showHost() {
    this.address.value = hostOf(this.currentUrl).replace(/^www\./i, '');
  }

  /** `front`: the tile came to the front, and should restore there too. */
  private save(front = false) {
    if (this.closing || !this.tile) return;
    const tile = this.tile.snapshot();
    if (!tile && !this.saved) return;
    this.saved = !!tile;
    const state = tile && { ...tile, url: this.currentUrl, history: this.history.snapshot() };
    void sendToBackground({ type: 'peek:save', peekId: this.id, state, front }).catch(() => {});
  }

  /** The user reached for this tile: in front of the other tiles, now and after a reload. */
  bringToFront() {
    if (this.closing || !this.tile || this.tile.modal || !this.options.toFront(this)) return;
    this.tile.raise();
    this.options.hooks.onShown?.(this.dialog, this);
    this.save(true);
  }

  /** The page called history.go(delta), or back() or forward(). */
  traverse(delta: number) {
    if (!this.closing && this.ui) this.control(this.history.go(delta));
  }

  private control(command: PageAction | undefined) {
    if (!command) return;
    void sendToBackground({ type: 'peek:control', peekId: this.id, action: command })
      .then((ok) => { if (ok === false) this.history.cancel(); })
      .catch(() => this.history.cancel());
  }

  /**
   * Whether the peek shows `url` now, whatever the #fragment. A page on the
   * host's own origin is read live: its scripts run before the background
   * reports the commit.
   */
  shows(url: string) {
    const page = (address: string | undefined) => (address && URL.canParse(address) ? new URL(address) : null);
    const target = page(url);
    if (!target) return false;
    target.hash = '';
    const outer = this.frame?.contentWindow;
    // A wrapped peek's site is the peek page's one frame; a direct peek's
    // frame is the site, and its frames are the site's own.
    const live = [outer, this.direct ? undefined : outer?.frames[0]].map((win) => {
      try {
        return win?.location.href; // throws across origins
      } catch {
        return undefined;
      }
    });
    return [this.currentUrl, ...live].some((address) => {
      const shown = page(address);
      if (!shown) return false;
      shown.hash = '';
      return shown.href === target.href;
    });
  }

  hostEntryChanged() {
    this.history.hostEntryChanged();
  }

  /** True when the page added an entry to the tab's history (see PeekHistory.update). */
  updatePage(state: PageState) {
    // A late message from a hidden document can't replace the refused URL.
    this.currentUrl = this.blockedUrl ?? state.url;
    this.address.title = this.currentUrl;
    this.frame.title = `Peek: ${hostOf(this.currentUrl)}`;
    if (this.ui?.shadow.activeElement === this.address) this.address.value = this.currentUrl;
    else this.showHost();
    const added = this.history.update(this.blockedUrl ? { url: this.blockedUrl } : state);
    this.button('back').disabled = !this.history.canGo('back');
    this.button('forward').disabled = !this.history.canGo('forward');
    this.button('reload').disabled = !!this.blockedUrl || !state.history;
    if (state.history || this.blockedUrl) this.save();
    return added;
  }

  /**
   * The bar along the top of the page. The background reports each document
   * the page starts and finishes; a lost "finished" can't leave it running.
   */
  setLoading(loading: boolean, failed?: string) {
    clearTimeout(this.loadingCap);
    if (failed) this.history.failed(failed);
    if (!this.dialog) return;
    const on = loading && !this.blockedUrl;
    this.dialog.toggleAttribute('data-loading', on);
    const button = this.button('reload');
    button.title = button.ariaLabel = on ? 'Stop loading' : 'Reload';
    if (loading) this.loadingCap = setTimeout(() => this.setLoading(false), LOADING_CAP_MS);
  }

  /** Loads the peek again from the start (see the background's retry). */
  reload() {
    if (!this.closing && this.frame?.src) this.frame.src = this.frame.src;
  }

  /**
   * Loads `url` in a new frame in this one's place. A direct peek's host may
   * forbid its own site in frames (GitHub's frame-src leaves out 'self'),
   * and the browser holds every load a frame starts for itself, a link or
   * the peek's own Back, to the host's rule. A new frame loaded the way the
   * first one was (see direct) gets past it, and its first page is no step
   * in the tab's history.
   */
  reframe(url: string) {
    if (this.closing || !this.direct || !/^https?:\/\//i.test(url)) return;
    const old = this.frame;
    const focused = this.ui?.shadow.activeElement === old;
    const next = old.cloneNode(false) as HTMLIFrameElement;
    next.src = import.meta.env.FIREFOX ? peekPageUrl(url, this.id, null, true) : url;
    old.replaceWith(next);
    this.frame = next;
    this.setLoading(true);
    if (focused) next.focus();
  }

  /** False once the page has thrown our element out of the DOM. */
  get isAttached() {
    return !this.ui || this.ui.shadowHost.isConnected;
  }

  /** The site refused to be embedded and the user prefers a message over a window. */
  showBlocked(url: string) {
    this.blockedUrl = url;
    this.setLoading(false);
    this.updatePage({ url });
    const blocked = this.dialog.querySelector<HTMLElement>('.blocked')!;
    blocked.querySelector('.blocked-host')!.textContent = hostOf(url);
    // Take focus only from the page being hidden, not from a button the
    // user is already on.
    const focused = this.ui?.shadow.activeElement;
    blocked.hidden = false;
    this.frame.hidden = true;
    if ((this.tile?.modal && !focused) || focused === this.frame) blocked.querySelector('button')?.focus();
  }

  /**
   * Every close is instant (Esc, a click outside, the close button): the user
   * is going back to the page, so the page shows right away.
   */
  close(): Promise<void> {
    this.closing ??= this.runClose();
    return this.closing;
  }

  private async runClose() {
    clearTimeout(this.loadingCap);
    this.resizing?.abort();
    this.menu?.destroy();
    this.tile?.destroy();
    if (this.ui && this.dialog.open) this.dialog.close();
    this.ui?.remove();
    this.options.onClosed(this);
  }

  private bindEvents() {
    const { dialog } = this;

    // isTrusted: only the user's own clicks act (the page can't reach into a
    // closed shadow root, but it can still dispatch events on our host).
    dialog.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      const action = (event.target as Element).closest<HTMLElement>('[data-action]')?.dataset.action;
      if (action === 'back' || action === 'forward') {
        this.control(this.history.go(action));
        return;
      }
      if (action === 'reload') {
        const command = { type: dialog.hasAttribute('data-loading') ? 'stop' : 'reload' } as const;
        if (command.type === 'stop') this.setLoading(false);
        this.history.cancel();
        this.control(command);
        return;
      }
      if (action === 'minimize') {
        if (this.tile.modal) this.tile.toggle();
        else this.tile.minimize();
        return;
      }
      if (action === 'maximize' && !this.tile.modal) {
        this.tile.toggle();
        return;
      }
      if (action === 'close') void this.close();
      const target = this.currentUrl;
      if (action === 'tab' || action === 'maximize') {
        if (/^https?:/i.test(target)) window.open(target, '_blank', 'noopener');
        void this.close();
      }
      if (action === 'window') {
        void sendToBackground({ type: 'peek:open-window', url: target });
        void this.close();
      }
    });

    // The tile the user reaches for comes to the front. Focus moving into its
    // page fires nothing out here: the page reports it (peek:front).
    const toFront = (event: Event) => {
      if (event.isTrusted) this.bringToFront();
    };
    dialog.addEventListener('pointerdown', toFront, { capture: true });
    dialog.addEventListener('focusin', toFront);

    // Click on the backdrop (outside the panel) closes. Require the press to
    // start there too, so ending a resize drag outside the panel doesn't.
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (event) => {
      pressedOutside = event.isTrusted && this.tile.modal && event.target === dialog;
    });
    dialog.addEventListener('click', (event) => {
      if (event.isTrusted && event.target === dialog && pressedOutside) void this.close();
    });

    // Escape while focus is on the host page side. (When focus is inside the
    // previewed page, its content script relays Escape through the background.)
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      void this.close();
    });
    // The browser can force-close a dialog (e.g. Escape spammed); clean up anyway.
    dialog.addEventListener('close', () => {
      // Switching to a popover also queues a close event.
      if (!dialog.open && this.tile.modal) void this.close();
    });

    for (const handle of dialog.querySelectorAll<HTMLElement>('.handle')) {
      handle.addEventListener('pointerdown', (event) => {
        if (this.tile.modal) this.startResize(event, handle.dataset.edge!);
        else this.tile.drag(event, handle.dataset.edge!);
      });
      // Double-clicking a resize border shrinks the peek to its thumbnail.
      handle.addEventListener('dblclick', (event) => {
        if (event.isTrusted) this.tile.toThumbnail();
      });
    }
  }

  /**
   * The panel stays centred, so dragging one edge grows both sides: the size
   * changes by twice the pointer movement.
   */
  private startResize(event: PointerEvent, edge: string) {
    if (!event.isTrusted || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    this.dialog.classList.add('resizing');
    this.resizing?.abort();
    const resizing = (this.resizing = new AbortController());
    const { signal } = resizing;

    const start = { x: event.clientX, y: event.clientY, rect: this.stage.getBoundingClientRect() };
    const vw = innerWidth;
    const vh = innerHeight;
    let width = this.settings.width;
    let height = this.settings.height;
    const corner = edge === 'corner' || edge === 'bottom-left';
    const sizesWidth = edge !== 'bottom';
    const sizesHeight = edge === 'bottom' || corner;

    const onMove = (move: PointerEvent) => {
      const dx = move.clientX - start.x;
      const dy = move.clientY - start.y;
      if (sizesWidth) {
        const leftSide = edge === 'left' || edge === 'bottom-left';
        const px = start.rect.width + (leftSide ? -dx : dx) * 2;
        width = toPercent(Math.max(px, MIN_PX.width), vw);
      }
      if (sizesHeight) {
        const px = start.rect.height + this.menu.barHeight + 5 + dy * 2; // include the bar and bottom rim
        height = toPercent(Math.max(px, MIN_PX.height), vh);
      }
      this.dialog.style.setProperty('--peek-w', String(width));
      this.dialog.style.setProperty('--peek-h', String(height));
    };

    const onUp = () => {
      resizing.abort(); // removes all three listeners
      this.dialog.classList.remove('resizing');
      // Only what this drag changed: a side edge must not write back a height
      // that the settings page changed meanwhile.
      const patch: Partial<Settings> = {};
      if (sizesWidth && Math.round(width) !== this.settings.width) patch.width = Math.round(width);
      if (sizesHeight && Math.round(height) !== this.settings.height) patch.height = Math.round(height);
      // Remember the size for every future peek (and other open ones).
      if (Object.keys(patch).length > 0) void updateSettings(patch).catch(() => {});
    };

    handle.addEventListener('pointermove', onMove, { signal });
    handle.addEventListener('pointerup', onUp, { signal });
    handle.addEventListener('pointercancel', onUp, { signal });
  }

  /** Resolves when the sheet has landed (or at once, when there's nothing to wait for). */
  private animateIn(): Promise<void> {
    if (this.options.instant) return Promise.resolve();
    const landed = (animation: Animation) => animation.finished.then(
      () => {},
      () => {}, // cancelled by an early close
    );

    try {
      this.dialog.animate(
        { opacity: [0, 1] },
        { pseudoElement: '::backdrop', duration: 220, easing: EASE_OUT },
      );
    } catch {
      // Decoration only: older Firefox can't animate ::backdrop and throws.
    }
    if (reducedMotion()) {
      return landed(this.stage.animate({ opacity: [0, 1] }, { duration: 150, easing: EASE_OUT }));
    }

    const grow = this.settings.animation === 'growIn' ? this.growTransform() : null;
    if (grow) {
      // Out of the link: a small sheet centred on the link that moves into
      // place as it scales up. Uniform scale, so the sheet keeps its shape.
      const actions = this.dialog.querySelector('.actions')!;
      actions.animate({ opacity: [0, 1] }, { duration: 200, delay: 260, easing: EASE_OUT, fill: 'backwards' });
      return landed(
        this.stage.animate(
          [
            { transform: grow, opacity: 0 },
            { opacity: 1, offset: 0.15 },
            { transform: 'none', opacity: 1 },
          ],
          { duration: OPEN_MS, easing: EASE_DRAWER },
        ),
      );
    }

    // Start just below the fold (plus room for the shadow), not a whole
    // viewport away: less distance per frame for the same duration.
    const below = Math.round(innerHeight - this.stage.getBoundingClientRect().top + 60);
    return landed(
      this.stage.animate(
        { transform: [`translateY(${below}px) scale(${SLIDE_FROM_SCALE})`, 'none'] },
        { duration: OPEN_MS, easing: EASE_DRAWER },
      ),
    );
  }

  /**
   * The sheet shrunk onto the link that opened it, as a transform about the
   * sheet's centre; null when there's no link (context menu, shortcut on an
   * offscreen link) or the stage has no size yet.
   */
  private growTransform(): string | null {
    const link = this.options.originRect;
    if (!link || link.width <= 0) return null;
    const to = this.stage.getBoundingClientRect();
    if (to.width <= 0 || to.height <= 0) return null;
    const scale = clamp(Math.max(link.width / to.width, link.height / to.height), GROW_SCALE_MIN, GROW_SCALE_MAX);
    const dx = Math.round(link.left + link.width / 2 - (to.left + to.width / 2));
    const dy = Math.round(link.top + link.height / 2 - (to.top + to.height / 2));
    return `translate(${dx}px, ${dy}px) scale(${scale.toFixed(3)})`;
  }

}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function toPercent(px: number, total: number) {
  return Math.min(SIZE_LIMITS.max, Math.max(SIZE_LIMITS.min, (px / total) * 100));
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
