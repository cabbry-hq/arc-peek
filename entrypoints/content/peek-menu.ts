import { sendToBackground } from '@/utils/messages';
import { updateSettings } from '@/utils/settings';

/** The title bar's height in px (style.css: --bar), full and compact. */
export const BAR_HEIGHT = { full: 36, compact: 14 } as const;
/** The bezel round the page (style.css: --frame). */
const FRAME = 5;
/** Space kept between the menu and the peek's edge, and below its trigger. */
const EDGE = 4;
const OFFSET = 4;
/** How long a click on the compact strip waits for a second one. */
const DOUBLE_CLICK_MS = 220;
/** A press that moves this far on the compact strip is a drag, not a click. */
const DRAG_PX = 3;
const COPIED_MS = 900;
const BAR_MS = 200;
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

const dot = (cx: number, cy: number, r = 1.7) => `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;
const WINDOW = 'M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z';

export const MENU_ICONS = {
  /** The address pill's menu button: three dots stacked, filled. */
  more: [5.5, 12, 18.5].map((cy) => dot(12, cy)).join(''),
  /** The compact strip: three dots in a row, filled. */
  dots: [5.5, 12, 18.5].map((cx) => dot(cx, 12)).join(''),
  copy: 'M10 9h9a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM16 9V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  /** A window whose title bar folds up. */
  compact: `${WINDOW}M3 8.5h18M9 15.5l3-3 3 3`,
  /** A window whose title bar comes back down. */
  expandBar: `${WINDOW}M3 8.5h18M9 13l3 3 3-3`,
  /** Two sliders. */
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M17 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0zM11 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z',
};

/** Icons the menu shares with the title bar (peek-view's ICONS). */
type BarIcons = Record<'back' | 'forward' | 'reload' | 'stop' | 'float' | 'tab' | 'expand' | 'close', string>;

export interface PeekMenuHost {
  dialog: HTMLDialogElement;
  stage: HTMLElement;
  icons: BarIcons;
  /** True while the peek is the modal sheet (not a floating tile). */
  isSheet(): boolean;
  /** Start moving the floating tile from a press on the compact strip. */
  drag(event: PointerEvent): void;
  /** The page the peek shows now. */
  url(): string;
  /** The bar changed height; the floating tile's geometry follows. */
  onBar(height: number, strip: HTMLElement | null): void;
}

type ItemId = 'back' | 'forward' | 'reload' | 'copy' | 'tab' | 'mode' | 'compact' | 'settings' | 'close';
const ITEMS: (ItemId | '-')[] = ['back', 'forward', 'reload', '-', 'copy', 'tab', 'mode', '-', 'compact', '-', 'settings', 'close'];
/** Items that run the bar's own action through PeekView's click handler. */
const BAR_ACTIONS: Partial<Record<ItemId, string>> = {
  back: 'back', forward: 'forward', reload: 'reload', tab: 'tab', close: 'close',
};

function markup() {
  const items = ITEMS.map((id) => {
    if (id === '-') return '<div class="menu-sep" role="separator"></div>';
    const action = BAR_ACTIONS[id];
    return `<button type="button" class="menu-item" role="menuitem" tabindex="-1" data-item="${id}"${action ? ` data-action="${action}"` : ''}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path/></svg><span class="menu-label"></span>${id === 'close' ? '<kbd>Esc</kbd>' : ''}
    </button>`;
  });
  return `<div class="menu" role="menu" aria-label="Peek menu" tabindex="-1" hidden>${items.join('')}</div>`;
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The peek's menu, in the style of shadcn's DropdownMenu, and the compact
 * title bar whose only control opens it. The menu lives in the stage, so it
 * moves with a floating tile. Items that repeat a bar button carry the same
 * data-action and run through PeekView's click handler.
 */
export class PeekMenu {
  private readonly menu: HTMLElement;
  private readonly actions: HTMLElement;
  private readonly more: HTMLButtonElement;
  private readonly dots: HTMLButtonElement;
  private readonly root: ShadowRoot;
  private readonly events = new AbortController();
  private trigger: HTMLButtonElement | null = null;
  private compact = false;
  private clickTimer?: ReturnType<typeof setTimeout>;
  /** A press outside the open menu closes it; its click must not act as well. */
  private swallowClick = false;
  /** Shown from code (present), beside something that talks about it: a press or focus elsewhere leaves it open. */
  private pinned = false;
  private press: { x: number; y: number } | null = null;
  private dragged = false;
  private copiedTimer?: number;
  private barTimer?: number;

  constructor(private readonly host: PeekMenuHost) {
    const { dialog, stage } = host;
    stage.insertAdjacentHTML('beforeend', markup());
    this.menu = stage.querySelector('.menu')!;
    this.actions = dialog.querySelector('.actions')!;
    this.more = dialog.querySelector('.more')!;
    this.dots = dialog.querySelector('.dots')!;
    this.root = dialog.getRootNode() as ShadowRoot;
    const { signal } = this.events;

    this.more.addEventListener('click', (e) => {
      if (e.isTrusted) this.toggle(this.more, e.detail === 0);
    });
    this.more.addEventListener('keydown', (e) => this.onTriggerKey(e, this.more));

    // The strip: in a tile a press that moves drags it; a press that stays put
    // (or Enter) opens the menu. In the sheet it only opens the menu.
    this.dots.addEventListener('pointerdown', (e) => {
      if (!e.isTrusted || e.button !== 0) return;
      this.press = { x: e.clientX, y: e.clientY };
      this.dragged = false;
      if (!host.isSheet()) host.drag(e);
    });
    this.dots.addEventListener('pointerup', (e) => {
      if (this.press) this.dragged = Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) >= DRAG_PX;
      this.press = null;
    });
    this.dots.addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      const dragged = this.dragged && e.detail !== 0;
      this.dragged = false;
      clearTimeout(this.clickTimer);
      if (dragged) return;
      // Keyboard: at once.
      if (e.detail === 0) return this.toggle(this.dots, true);
      // A double-click brings the full title bar back.
      if (e.detail >= 2) return this.toggleCompact();
      // A single click waits out a possible second one, so a double-click
      // doesn't flash the menu first.
      this.clickTimer = setTimeout(() => this.toggle(this.dots, false), DOUBLE_CLICK_MS);
    });
    // The reverse: a double-click on the full bar's empty space or its grip
    // makes it compact. Not on its buttons or the address.
    this.actions.addEventListener('dblclick', (e) => {
      if (!e.isTrusted || this.compact) return;
      const target = e.target as Element;
      if (target === this.actions || target.closest('.grip')) this.toggleCompact();
    });
    this.dots.addEventListener('keydown', (e) => {
      // In a tile the arrows move it (FloatingTile); in the sheet they open the menu.
      if (host.isSheet()) this.onTriggerKey(e, this.dots);
    });

    this.menu.addEventListener('keydown', (e) => this.onMenuKey(e));
    this.menu.addEventListener('click', (e) => this.onItem(e));
    // The pointer highlights what it rests on, as the keyboard does.
    this.menu.addEventListener('pointermove', (e) => {
      const item = (e.target as Element).closest<HTMLButtonElement>('.menu-item');
      if (item && !item.disabled && this.root.activeElement !== item) item.focus({ preventScroll: true });
    });
    this.menu.addEventListener('pointerleave', () => {
      if (this.isOpen && this.menu.contains(this.root.activeElement)) this.menu.focus({ preventScroll: true });
    });
    // Focus that leaves for the page in the frame (a click there never reaches
    // this document) or anywhere else closes the menu.
    this.menu.addEventListener('focusout', () => {
      setTimeout(() => {
        if (this.pinned) return;
        const active = this.root.activeElement;
        if (this.isOpen && active && !this.menu.contains(active) && active !== this.trigger) this.close(false);
        else if (this.isOpen && !active && document.hasFocus()) this.close(false);
      }, 0);
    });

    // A press outside the menu closes it. Two listeners: seen from the window,
    // a closed shadow root hides its insides from composedPath().
    this.root.addEventListener('pointerdown', (e) => {
      this.swallowClick = false;
      if (!this.isOpen || this.pinned || !e.isTrusted) return;
      const path = e.composedPath();
      if (path.includes(this.menu) || (this.trigger && path.includes(this.trigger))) return;
      this.close(false);
      // The click that follows would act too (close the sheet from the
      // backdrop, press a bar button): the press only closes the menu.
      this.swallowClick = true;
    }, { capture: true, signal });
    window.addEventListener('pointerdown', (e) => {
      if (this.isOpen && !this.pinned && e.isTrusted && !e.composedPath().includes(this.root.host)) this.close(false);
    }, { capture: true, signal });
    this.root.addEventListener('click', (e) => {
      if (!this.swallowClick) return;
      this.swallowClick = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, { capture: true, signal });
    window.addEventListener('resize', () => this.close(false), { signal });
  }

  get isOpen() {
    return !this.menu.hidden;
  }

  get barHeight(): number {
    return this.compact ? BAR_HEIGHT.compact : BAR_HEIGHT.full;
  }

  /** The compact strip, which stands in for the tile's grip; null with the full bar. */
  get strip(): HTMLElement | null {
    return this.compact ? this.dots : null;
  }

  /** Opens the menu from code. */
  present() {
    if (!this.isOpen) this.open(this.compact ? this.dots : this.more, null);
    this.pinned = true;
  }

  /** Escape: closes the menu if it is open, and says whether it was. */
  escape() {
    return this.close(true);
  }

  /** Closes the menu and leaves focus to whatever closed it (a press elsewhere, a mode change). */
  dismiss() {
    this.close(false);
  }

  private toggleCompact() {
    this.close(false);
    this.setCompact(!this.compact, true);
    // Remembered for every later peek, like the size.
    void updateSettings({ compactBar: this.compact }).catch(() => {});
    (this.compact ? this.dots : this.more).focus({ preventScroll: true });
  }

  destroy() {
    clearTimeout(this.clickTimer);
    clearTimeout(this.copiedTimer);
    clearTimeout(this.barTimer);
    this.events.abort();
  }

  setCompact(on: boolean, animate = false) {
    if (on === this.compact) return;
    this.compact = on;
    this.dismiss();
    const { dialog } = this.host;
    if (animate && !reducedMotion()) {
      // Transitions on the bar's height only for this change, not for resizes.
      dialog.setAttribute('data-bar-moving', '');
      clearTimeout(this.barTimer);
      this.barTimer = window.setTimeout(() => dialog.removeAttribute('data-bar-moving'), BAR_MS + 80);
      this.actions.animate({ opacity: [0, 1] }, { duration: BAR_MS, easing: EASE_OUT });
    }
    dialog.toggleAttribute('data-compact', on);
    this.host.onBar(this.barHeight, this.strip);
  }

  private toggle(trigger: HTMLButtonElement, keyboard: boolean) {
    if (this.isOpen && this.trigger === trigger) this.close(true);
    else this.open(trigger, keyboard ? 'first' : null);
  }

  private open(trigger: HTMLButtonElement, focus: 'first' | 'last' | null) {
    this.close(false);
    this.trigger = trigger;
    this.refresh();
    this.menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    this.place();
    if (!reducedMotion()) {
      this.menu.animate(
        { opacity: [0, 1], transform: ['scale(0.96)', 'none'] },
        { duration: 150, easing: EASE_OUT },
      );
    }
    if (focus) this.focusItem(focus === 'first' ? 0 : -1);
    else this.menu.focus({ preventScroll: true });
  }

  private close(restoreFocus: boolean) {
    if (!this.isOpen) return false;
    clearTimeout(this.copiedTimer);
    for (const animation of this.menu.getAnimations()) animation.cancel();
    const trigger = this.trigger;
    this.menu.hidden = true;
    this.trigger = null;
    this.pinned = false;
    trigger?.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger?.focus({ preventScroll: true });
    return true;
  }

  /** Labels, icons and disabled states follow the bar at the moment the menu opens. */
  private refresh() {
    const { icons, dialog } = this.host;
    const loading = dialog.hasAttribute('data-loading');
    const sheet = this.host.isSheet();
    const bar = (action: string) => dialog.querySelector<HTMLButtonElement>(`.actions [data-action="${action}"]`);
    const content: Record<ItemId, [label: string, icon: string]> = {
      back: ['Back', icons.back],
      forward: ['Forward', icons.forward],
      reload: loading ? ['Stop', icons.stop] : ['Reload', icons.reload],
      copy: ['Copy link', MENU_ICONS.copy],
      tab: ['Open in new tab', icons.tab],
      mode: sheet ? ['Float in a corner', icons.float] : ['Back to full size', icons.expand],
      compact: this.compact ? ['Show title bar', MENU_ICONS.expandBar] : ['Compact title bar', MENU_ICONS.compact],
      settings: ['Arc Peek settings', MENU_ICONS.settings],
      close: ['Close peek', icons.close],
    };
    for (const item of this.menu.querySelectorAll<HTMLButtonElement>('.menu-item')) {
      const id = item.dataset.item as ItemId;
      const [label, icon] = content[id];
      item.querySelector('.menu-label')!.textContent = label;
      item.classList.remove('done');
      const path = item.querySelector('path')!;
      path.setAttribute('d', icon);
      // The Material refresh glyph is drawn on a 960 grid, filled (as in the bar).
      const material = id === 'reload' && !loading;
      item.querySelector('svg')!.classList.toggle('fill', material);
      if (material) path.setAttribute('transform', 'translate(0 24) scale(0.025)');
      else path.removeAttribute('transform');
    }
    const item = (id: ItemId) => this.menu.querySelector<HTMLButtonElement>(`[data-item="${id}"]`)!;
    for (const id of ['back', 'forward', 'reload'] as const) item(id).disabled = !!bar(id)?.disabled;
    // Float or restore: the same actions as the bar's minimize (sheet) and maximize (tile).
    item('mode').dataset.action = sheet ? 'minimize' : 'maximize';
  }

  /** Below its trigger, inside the peek: flipped above or clamped near the edges. */
  private place() {
    const { stage } = this.host;
    const { menu, trigger } = this;
    if (!trigger) return;
    menu.style.maxHeight = '';
    menu.style.left = menu.style.top = '0px';
    const box = stage.getBoundingClientRect();
    // A tile pulled below its minimum is scaled; place in the stage's own px.
    const scale = box.width / stage.offsetWidth || 1;
    const anchor = (trigger === this.dots ? trigger.querySelector('svg')! : trigger).getBoundingClientRect();
    const left = (anchor.left - box.left) / scale;
    const right = (anchor.right - box.left) / scale;
    const top = (anchor.top - box.top) / scale;
    const bottom = (anchor.bottom - box.top) / scale;
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;

    // Centred under the strip's dots; end-aligned under the ⋯ button.
    const centre = (left + right) / 2;
    const minX = EDGE - FRAME;
    const maxX = stage.offsetWidth + FRAME - EDGE - width;
    const x = Math.round(Math.max(minX, Math.min(trigger === this.dots ? centre - width / 2 : right - width, maxX)));
    const roomBelow = stage.offsetHeight + FRAME - EDGE - (bottom + OFFSET);
    const roomAbove = top - OFFSET - (EDGE - this.barHeight);
    const below = height <= roomBelow || roomBelow >= roomAbove;
    const room = Math.max(0, below ? roomBelow : roomAbove);
    const shown = Math.min(height, room);
    const y = Math.round(below ? bottom + OFFSET : top - OFFSET - shown);
    if (height > room) menu.style.maxHeight = `${room}px`;
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    menu.style.transformOrigin = `${Math.round(centre - x)}px ${below ? -OFFSET : shown + OFFSET}px`;
  }

  private get enabledItems() {
    return [...this.menu.querySelectorAll<HTMLButtonElement>('.menu-item:enabled')];
  }

  private focusItem(index: number) {
    const items = this.enabledItems;
    const item = items.at(index % Math.max(1, items.length));
    if (item) item.focus({ preventScroll: false });
    else this.menu.focus({ preventScroll: true });
  }

  private onTriggerKey(event: KeyboardEvent, trigger: HTMLButtonElement) {
    if (!event.isTrusted || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    this.open(trigger, event.key === 'ArrowDown' ? 'first' : 'last');
  }

  /** Escape never gets here: index.ts takes it first and calls PeekView.escape(). */
  private onMenuKey(event: KeyboardEvent) {
    if (!event.isTrusted) return;
    const items = this.enabledItems;
    const index = items.indexOf(this.root.activeElement as HTMLButtonElement);
    switch (event.key) {
      case 'ArrowDown':
        this.focusItem(index + 1);
        break;
      case 'ArrowUp':
        this.focusItem(index < 0 ? -1 : index - 1 + items.length);
        break;
      case 'Home':
        this.focusItem(0);
        break;
      case 'End':
        this.focusItem(-1);
        break;
      case 'Tab':
        this.close(true);
        break;
      default:
        return; // Enter and Space click the focused item
    }
    event.preventDefault();
  }

  private onItem(event: MouseEvent) {
    const item = (event.target as Element).closest<HTMLButtonElement>('.menu-item');
    if (!event.isTrusted || !item || item.disabled) return;
    switch (item.dataset.item as ItemId) {
      case 'copy':
        event.stopPropagation();
        void this.copy(item);
        return;
      case 'compact':
        event.stopPropagation();
        this.toggleCompact();
        return;
      case 'settings':
        event.stopPropagation();
        this.close(true);
        void sendToBackground({ type: 'peek:options' }).catch(() => {});
        return;
      default:
        // Focus goes back to the trigger first: an action that moves it (float,
        // close) runs after this, in PeekView's handler on the dialog.
        this.close(true);
    }
  }

  private async copy(item: HTMLButtonElement) {
    const url = this.host.url();
    let copied = false;
    try {
      await navigator.clipboard.writeText(url);
      copied = true;
    } catch {
      copied = this.copyByCommand(url, item);
    }
    if (!copied || !this.isOpen) return;
    item.classList.add('done');
    item.querySelector('.menu-label')!.textContent = 'Copied';
    item.querySelector('path')!.setAttribute('d', MENU_ICONS.check);
    clearTimeout(this.copiedTimer);
    this.copiedTimer = window.setTimeout(() => this.close(true), COPIED_MS);
  }

  /** Where the async clipboard is missing (http pages): a selection and the copy command. */
  private copyByCommand(text: string, item: HTMLButtonElement) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:absolute;opacity:0;pointer-events:none;width:1px;height:1px';
    this.menu.append(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {}
    area.remove();
    item.focus({ preventScroll: true });
    return copied;
  }
}
