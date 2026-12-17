import type { TileState } from '@/utils/messages';

type Box = TileState['box'];
type Mode = 'sheet' | 'floating' | 'mini' | 'hover';

const GAP = 16;
/** After shrinking to the thumbnail, how long hovering it does nothing. */
const HOVER_BLOCK_MS = 600;
const BAR = 36;
/** A tile may hang off the viewport's sides and bottom, keeping this much in view. */
const KEEP_X = 120;
const KEEP_Y = 8;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 220;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

// A fast pull, a small overshoot, then settle. Only the compositor transform
// moves during a snap, so the page keeps its layout (and its scroll position).
const SPRING = 'linear(0, .09 5%, .32 12%, .6 20%, .81 29%, .95 39%, 1.016 52%, 1.022 60%, 1.006 79%, 1)';

/** A box describes the live page. The toolbar sits just above it. */
export class FloatingTile {
  private mode: Mode = 'sheet';
  /** Last full-size viewport, retained while min-preview is showing. */
  private box!: Box;
  private corner = { right: true, bottom: false };
  private motion?: Animation;
  private readonly events = new AbortController();
  private gesture?: AbortController;
  private hoverTimer?: number;
  private waitingForExit = false;
  private hoverBlockTimer?: number;
  private draggedThumb = false;
  private readonly grip: HTMLButtonElement;
  private readonly thumb: HTMLButtonElement;
  /** The title bar's height: BAR, or less while the bar is compact. */
  private bar = BAR;
  /** The compact bar's strip, which stands in for the hidden grip. */
  private strip: HTMLElement | null = null;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly stage: HTMLElement,
    private readonly onModal: (modal: boolean) => void,
    private readonly onChange: () => void,
  ) {
    this.grip = dialog.querySelector('.grip')!;
    this.thumb = dialog.querySelector('.thumbnail')!;
    const { signal } = this.events;
    // A tab switch or layout change can synthesize a pointerleave, even
    // with stale coordinates. Require movement outside the snapped target.
    const checkExit = (e: PointerEvent) => {
      if (this.waitingForExit && e.isTrusted && e.pointerType !== 'touch' && !this.onThumb(e.clientX, e.clientY)) {
        this.waitingForExit = false;
      }
    };
    window.addEventListener('pointermove', checkExit, { capture: true, signal });
    this.grip.addEventListener('pointerdown', (e) => this.drag(e, 'move'));
    this.grip.addEventListener('keydown', (e) => this.onKey(e));
    // The compact strip moves the tile with the arrows too (Enter opens its menu).
    dialog.querySelector('.dots')?.addEventListener('keydown', (e) => {
      if (!this.modal) this.onKey(e as KeyboardEvent);
    });
    this.thumb.addEventListener('keydown', (e) => this.onKey(e));
    this.grip.addEventListener('click', (e) => {
      if (e.isTrusted && e.detail === 0) this.minimize(); // Enter or Space
    });

    // A stationary pointer after a resize mustn't immediately undo the snap.
    this.thumb.addEventListener('pointermove', (e) => {
      if (this.mode !== 'mini' || this.waitingForExit || this.hoverBlockTimer) return;
      if (e.buttons || e.pointerType === 'touch' || this.hoverTimer) return;
      this.hoverTimer = window.setTimeout(() => this.show('hover'), 100);
    });
    this.thumb.addEventListener('pointerleave', (e) => {
      if (this.mode === 'mini') this.clearHover();
      // Entering another frame sends pointermove to that document instead.
      if (e.relatedTarget instanceof HTMLIFrameElement) checkExit(e);
    });
    this.thumb.addEventListener('pointerdown', (e) => {
      this.clearHover();
      this.draggedThumb = false;
      if (this.mode === 'mini') this.drag(e, 'thumbnail');
    });
    this.thumb.addEventListener('click', (e) => {
      if (e.isTrusted && (!this.draggedThumb || e.detail === 0)) this.show('floating');
    });
    // The old thumbnail remains a hit target until the pointer can reach
    // the restored window, which may be some distance from its corner.
    dialog.addEventListener('pointerenter', () => this.clearHover());
    dialog.addEventListener('pointerleave', () => {
      this.clearHover();
      if (this.mode !== 'hover') return;
      // The host may already have been focused in another iframe, in
      // which case there was no top-level blur on the click.
      if (this.focused?.localName === 'iframe') this.pin();
      else this.hoverTimer = window.setTimeout(() => this.show('mini'), 300);
    });
    dialog.addEventListener('pointerdown', (e) => {
      if (e.isTrusted && this.mode === 'hover') this.pin();
    }, true);
    dialog.addEventListener('focusin', (e) => {
      if (e.target !== this.thumb) this.pin();
    });
    // A click in a child document doesn't bubble here. Firefox still reports
    // the previous element during blur, so check focus on the next task.
    window.addEventListener('blur', () => {
      if (this.mode !== 'hover') return;
      window.setTimeout(() => {
        if (this.focused?.localName === 'iframe') this.pin();
      }, 0);
    }, { signal });
    window.addEventListener('resize', () => {
      if (this.modal) return;
      this.endDrag();
      this.box = this.fit(this.box);
      this.render();
    }, { signal });
  }

  private get focused() {
    return (this.dialog.getRootNode() as ShadowRoot).activeElement;
  }

  get modal() {
    return this.mode === 'sheet';
  }

  /** The bar's height changed (compact title bar); `strip` takes the grip's place when set. */
  setBar(height: number, strip: HTMLElement | null) {
    this.bar = height;
    this.strip = strip;
    if (this.modal || !this.box) return;
    this.box = this.fit(this.box);
    this.render();
  }

  /** Where focus goes in the bar: the grip, or the strip that replaces it. */
  private get handle() {
    return this.strip ?? this.grip;
  }

  snapshot(): TileState | null {
    if (this.modal) return null;
    return { mode: this.mode === 'floating' ? 'floating' : 'mini', box: this.box, corner: this.corner };
  }

  /** Open directly as a popover, without a modal frame, animation or focus grab. */
  restore({ mode, box, corner }: TileState) {
    this.dialog.popover = 'manual';
    this.dialog.showPopover();
    this.onModal(false);
    this.mode = mode;
    this.box = this.fit(box);
    this.corner = corner;
    this.render();
  }

  destroy() {
    clearTimeout(this.hoverBlockTimer);
    this.clearHover();
    this.endDrag();
    this.events.abort();
    this.motion?.cancel();
  }

  toggle() {
    this.show(this.modal ? 'floating' : 'sheet');
  }

  /** Straight to the thumbnail, from the sheet too (a double-click on a resize border). */
  toThumbnail(pointer?: MouseEvent) {
    if (this.modal) this.show('mini', pointer);
    else this.minimize(pointer);
  }

  minimize(pointer?: MouseEvent) {
    if (!this.modal) {
      this.nearestCorner(this.box);
      this.show('mini', pointer);
    }
  }

  private blockHover(pointer?: MouseEvent) {
    // Measure after render, against the snapped hit target. :hover can be
    // false while the tab is hidden or the browser is between layouts.
    // A timer expiring is never evidence that the pointer left.
    this.waitingForExit = !!pointer && this.onThumb(pointer.clientX, pointer.clientY);
    this.hoverBlockTimer = window.setTimeout(() => {
      this.hoverBlockTimer = undefined;
      if (this.waitingForExit || this.gesture || !this.thumb.matches(':hover')) return;
      this.hoverTimer = window.setTimeout(() => this.show('hover'), 100);
    }, HOVER_BLOCK_MS);
  }

  private onThumb(x: number, y: number) {
    const { left, right, top, bottom } = this.thumb.getBoundingClientRect();
    return x >= left && x <= right && y >= top && y <= bottom;
  }

  private clearHover() {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
  }

  private pin() {
    if (this.mode !== 'hover') return;
    this.clearHover();
    this.mode = 'floating';
    this.dialog.dataset.tile = this.mode;
    this.onChange();
  }

  private show(mode: Mode, pointer?: MouseEvent) {
    this.clearHover();
    clearTimeout(this.hoverBlockTimer);
    this.hoverBlockTimer = undefined;
    this.waitingForExit = false;
    const shrinking = mode === 'mini' && this.mode !== 'hover';
    const { dialog, stage } = this;
    const from = stage.getBoundingClientRect();
    const focused = this.focused;
    this.endDrag();
    // close() queues a close event. PeekView ignores it when we've already
    // reopened. A manual popover keeps this very same dialog in the top layer
    // without making the host page inert or moving the iframe in the DOM.
    if (this.modal && mode !== 'sheet') {
      dialog.close();
      this.onModal(false);
      dialog.popover = 'manual';
      dialog.showPopover();
      // First float: the top-right corner, inside the viewport.
      const width = Math.round(Math.min(760, dialog.clientWidth * 0.55));
      this.box = this.fit(this.box ?? {
        x: dialog.clientWidth - GAP - width,
        y: GAP + this.bar,
        width,
        height: Math.round(Math.min(720, dialog.clientHeight * 0.68)),
      });
    } else if (mode === 'sheet') {
      dialog.hidePopover();
      dialog.popover = null;
      this.onModal(true);
    }
    // Out of min-preview, the tile grows from the corner it snapped to: only
    // its size is remembered, not where it was before.
    if (this.mode === 'mini' && (mode === 'hover' || mode === 'floating')) this.box = this.atCorner(this.box);
    this.mode = mode;
    this.render();
    if (shrinking) this.blockHover(pointer);
    if (mode === 'sheet') {
      dialog.showModal();
      (this.strip ?? dialog.querySelector<HTMLButtonElement>('[data-action="minimize"]')!).focus();
    } else if (mode === 'floating') {
      this.handle.focus({ preventScroll: true });
    } else if (mode === 'mini' && focused) {
      this.thumb.focus({ preventScroll: true });
    }
    this.animateFrom(from);
  }

  private fit(box: Box) {
    const w = this.dialog.clientWidth - GAP;
    const h = this.dialog.clientHeight - GAP;
    const width = Math.max(1, Math.min(Math.max(MIN_WIDTH, box.width), w - GAP));
    const height = Math.max(1, Math.min(Math.max(MIN_HEIGHT, box.height), h - GAP - this.bar));
    return { ...this.onScreen({ ...box, width, height }), width, height };
  }

  /**
   * Where a tile of this size may sit: partly past the left, right and bottom
   * edges, never above the top, so its bar can always be grabbed again.
   */
  private onScreen(box: Box) {
    const { clientWidth, clientHeight } = this.dialog;
    return {
      x: clamp(box.x, KEEP_X - box.width, clientWidth - KEEP_X),
      y: clamp(box.y, this.bar, clientHeight - KEEP_Y),
    };
  }

  private nearestCorner(box: Box) {
    this.corner = {
      right: box.x + box.width / 2 >= this.dialog.clientWidth / 2,
      bottom: box.y + box.height / 2 >= this.dialog.clientHeight / 2,
    };
  }

  /** The box at full size, pushed into the snapped corner. */
  private atCorner(box: Box) {
    const w = this.dialog.clientWidth;
    const h = this.dialog.clientHeight;
    return this.fit({
      ...box,
      x: this.corner.right ? w - GAP - box.width : GAP,
      y: this.corner.bottom ? h - GAP - box.height : GAP + this.bar,
    });
  }

  private thumbnail() {
    const { width, height } = this.box;
    const w = this.dialog.clientWidth;
    const h = this.dialog.clientHeight;
    // About a quarter of the viewport on a phone. Cap it on a desktop.
    const scale = Math.min(0.55, Math.min(264, w * 0.27) / width, Math.min(188, h * 0.24) / height);
    return {
      x: this.corner.right ? w - GAP - width * scale : GAP,
      y: this.corner.bottom ? h - GAP - height * scale : GAP,
      width: width * scale, height: height * scale,
    };
  }

  private render() {
    // Committed geometry only. Pointer moves during a drag bypass render().
    this.onChange();
    this.motion?.cancel();
    const { stage, mode, dialog } = this;
    stage.inert = mode === 'mini';
    if (this.modal) {
      delete dialog.dataset.tile;
      stage.style.width = stage.style.height = stage.style.transform = '';
      return;
    }
    dialog.dataset.tile = mode;
    const box = this.box;
    stage.style.width = box.width + 'px';
    stage.style.height = box.height + 'px';
    if (mode === 'mini' || mode === 'hover') this.placeThumb(this.thumbnail());
    if (mode !== 'mini') this.place(box);
  }

  private placeThumb(box: Box) {
    const { style } = this.thumb;
    style.width = box.width + 'px';
    style.height = box.height + 'px';
    style.transform = `translate(${box.x}px, ${box.y}px)`;
    if (this.mode === 'mini') this.place(box);
  }

  private place(box: Box) {
    this.stage.style.transform = this.transform(box);
  }

  private transform({ x, y, width, height }: Box) {
    const size = this.box;
    return `translate(${x}px, ${y}px) scale(${width / size.width}, ${height / size.height})`;
  }

  private animateFrom(from: Box) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const to = this.stage.getBoundingClientRect();
    if (!to.width || !to.height) return;
    // The sheet scales around its centre, floating boxes around the top left.
    const dx = from.x - to.x + (from.width - to.width) / 2;
    const dy = from.y - to.y + (from.height - to.height) / 2;
    const start = this.modal
      ? `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`
      : this.transform(from);
    this.motion = this.stage.animate(
      { transform: [start, this.stage.style.transform || 'none'] },
      { duration: 390, easing: SPRING },
    );
  }

  private onKey(event: KeyboardEvent) {
    if (!event.isTrusted || !event.key.startsWith('Arrow')) return;
    event.preventDefault();
    const step = event.shiftKey ? 40 : 12;
    const dx = event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0;
    const dy = event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0;
    if (this.mode === 'mini') {
      if (dx) this.corner.right = dx > 0;
      if (dy) this.corner.bottom = dy > 0;
      this.show('mini');
      return;
    }
    this.pin();
    const box = this.box;
    this.box = this.fit(event.altKey
      ? { ...box, width: box.width + dx, height: box.height + dy }
      : { ...box, x: box.x + dx, y: box.y + dy });
    this.render();
  }

  private endDrag() {
    this.gesture?.abort();
    this.gesture = undefined;
    this.dialog.classList.remove('resizing');
  }

  drag(event: PointerEvent, edge: string) {
    if (!event.isTrusted || event.button !== 0 || this.gesture) return;
    const handle = event.currentTarget as HTMLElement;
    handle.setPointerCapture(event.pointerId);
    this.motion?.cancel();
    this.dialog.classList.add('resizing');
    if (edge !== 'thumbnail' && edge !== 'move') {
      event.preventDefault();
      this.handle.focus({ preventScroll: true });
    }
    this.gesture = new AbortController();
    const { signal } = this.gesture;
    const start = edge === 'thumbnail' ? this.thumbnail() : this.box;
    const w = this.dialog.clientWidth - GAP;
    const h = this.dialog.clientHeight - GAP;
    let snap = false;
    let moved = false;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      const dx = e.clientX - event.clientX;
      const dy = e.clientY - event.clientY;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      if (edge === 'thumbnail') {
        this.draggedThumb = true;
        this.placeThumb({
          ...start,
          x: clamp(start.x + dx, GAP, w - start.width),
          y: clamp(start.y + dy, GAP, h - start.height),
        });
      } else if (edge === 'move') {
        this.box = { ...start, ...this.onScreen({ ...start, x: start.x + dx, y: start.y + dy }) };
        this.place(this.box);
      } else {
        const left = edge.includes('left');
        const right = edge === 'right' || edge === 'corner';
        const bottom = edge.includes('bottom') || edge === 'corner';
        const width = left ? Math.min(start.x + start.width - GAP, start.width - dx)
          : right ? Math.min(w - start.x, start.width + dx) : start.width;
        const height = bottom ? Math.min(h - start.y, start.height + dy) : start.height;
        snap = this.resize(start, width, height, left);
      }
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      this.endDrag();
      if (!moved) return;
      if (e.type !== 'pointerup') {
        if (edge !== 'thumbnail') this.box = start;
        this.render();
      } else if (edge === 'thumbnail' || snap) {
        this.nearestCorner(this.stage.getBoundingClientRect());
        if (snap) this.box = start; // restore the last usable size on hover
        this.show('mini', e);
      } else {
        this.render();
      }
    };
    handle.addEventListener('pointermove', move, { signal });
    handle.addEventListener('pointerup', end, { signal });
    handle.addEventListener('pointercancel', end, { signal });
    handle.addEventListener('lostpointercapture', end, { signal });
  }

  /** At the minimum the viewport stops reflowing. Pulling further scales the
   * whole page instead, with a little slack before release commits the snap. */
  private resize(start: Box, width: number, height: number, left: boolean) {
    const w = Math.max(width, Math.min(MIN_WIDTH, start.width));
    const h = Math.max(height, Math.min(MIN_HEIGHT, start.height));
    const x = left ? start.x + start.width - w : start.x;
    this.box = { x, y: start.y, width: w, height: h };
    this.stage.style.width = w + 'px';
    this.stage.style.height = h + 'px';
    const scale = Math.max(0.5, Math.min(width / w, height / h));
    this.place({
      x: left ? x + w * (1 - scale) : x,
      y: start.y,
      width: w * scale,
      height: h * scale,
    });
    return scale < 0.88;
  }
}
