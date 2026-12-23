import { MAX_TILES, type TileState } from '@/utils/messages';

type Box = TileState['box'];
type Mode = 'sheet' | 'floating' | 'mini';
type Corner = TileState['corner'];

const GAP = 16;
const BAR = 36;
/** A tile may hang off the viewport's sides and bottom, keeping this much in view. */
const KEEP_X = 120;
const KEEP_Y = 8;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 220;
/** How far down and left a new tile lands from one already in its spot. */
const CASCADE = 32;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

// A fast pull, a small overshoot, then settle. Only the compositor transform
// moves during a snap, so the page keeps its layout (and its scroll position).
const SPRING = 'linear(0, .09 5%, .32 12%, .6 20%, .81 29%, .95 39%, 1.016 52%, 1.022 60%, 1.006 79%, 1)';

/**
 * The tiles of one tab, so each can make room for the others:
 * - A tile that floats where a full-size tile already is lands CASCADE px
 *   down and to the left of it, again while that spot is taken too.
 * - Thumbnails in the same corner stack along the side edge, away from the
 *   corner (down from a top corner, up from a bottom one), GAP apart. The
 *   first to arrive in a corner sits in it; the others close up when one leaves.
 */
export class TileLayout {
  private readonly tiles = new Set<FloatingTile>();
  private arrivals = 0;

  add(tile: FloatingTile) {
    this.tiles.add(tile);
  }

  delete(tile: FloatingTile) {
    this.tiles.delete(tile);
    this.reflow(tile);
  }

  others(tile: FloatingTile) {
    return [...this.tiles].filter((other) => other !== tile);
  }

  /** Orders thumbnails within a corner; `at` keeps a restored thumbnail's place. */
  arrive(at?: number) {
    // A stale save can hand two tiles the same place: the later one queues.
    const free = at != null && ![...this.tiles].some((tile) => tile.slot?.arrival === at);
    const arrival = free ? at : this.arrivals + 1;
    this.arrivals = Math.max(this.arrivals, arrival);
    return arrival;
  }

  /** How far `tile`'s thumbnail sits from its corner, along the side edge. */
  offset(tile: FloatingTile) {
    const slot = tile.slot;
    let offset = 0;
    for (const other of this.others(tile)) {
      const at = other.slot;
      if (slot && at && at.arrival < slot.arrival && at.corner.right === slot.corner.right
        && at.corner.bottom === slot.corner.bottom) offset += other.thumbSize().height + GAP;
    }
    return offset;
  }

  /** Puts the other thumbnails where they now belong. */
  reflow(except: FloatingTile) {
    for (const other of this.others(except)) other.reflow();
  }
}

/** A box describes the live page. The toolbar sits just above it. */
export class FloatingTile {
  private mode: Mode = 'sheet';
  /** Last full-size viewport, retained while min-preview is showing. */
  private box!: Box;
  private corner: Corner = { right: true, bottom: false };
  /** The corner the thumbnail first took. Expanding there puts the tile back where it was. */
  private shrunkTo?: Corner;
  /** While a thumbnail: its corner, and when it arrived there (see TileLayout). */
  slot?: { corner: Corner; arrival: number };
  private motion?: Animation;
  private readonly events = new AbortController();
  private gesture?: AbortController;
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
    private readonly layout: TileLayout,
  ) {
    layout.add(this);
    this.grip = dialog.querySelector('.grip')!;
    this.thumb = dialog.querySelector('.thumbnail')!;
    const { signal } = this.events;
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

    // The thumbnail expands only on a click, and that click is its own: the
    // page under it stays inert until the tile is back at full size.
    this.thumb.addEventListener('pointerdown', (e) => {
      this.draggedThumb = false;
      if (this.mode === 'mini') this.drag(e, 'thumbnail');
    });
    this.thumb.addEventListener('click', (e) => {
      if (e.isTrusted && (!this.draggedThumb || e.detail === 0)) this.show('floating');
    });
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

  /** Where the thumbnail sits, while the tile is one. */
  get thumbBox(): Box | null {
    return this.mode === 'mini' ? this.thumbnail() : null;
  }

  /** The box of a tile showing at full size, for the others to stay clear of. */
  get fullBox(): Box | null {
    return this.mode === 'floating' ? this.box : null;
  }

  /**
   * Brings the tile in front of the other tiles. The top layer stacks in the
   * order elements entered it, whatever their z-index, so the popover is shown
   * again. Hidden and shown in one task, the page never lays it out hidden:
   * the frame keeps its document and scroll position.
   */
  raise() {
    if (this.modal || !this.dialog.matches(':popover-open')) return;
    // A popover hidden with focus inside hands focus back to what had it
    // before the popover showed, maybe another tile's page, which would then
    // come to the front in turn. Take focus out first, and put it back.
    const focused = this.focused;
    if (focused instanceof HTMLElement) focused.blur();
    this.dialog.hidePopover();
    this.dialog.showPopover();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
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
    const { box, corner, slot, shrunkTo } = this;
    return { mode: this.mode === 'floating' ? 'floating' : 'mini', box, corner, arrival: slot?.arrival, shrunkTo };
  }

  /** Open directly as a popover, without a modal frame, animation or focus grab. */
  restore({ mode, box, corner, arrival, shrunkTo }: TileState) {
    this.dialog.popover = 'manual';
    this.dialog.showPopover();
    this.onModal(false);
    this.mode = mode;
    // A tile floated before the page was ready may hold this spot already.
    this.box = mode === 'floating' ? this.clearOfOthers(this.fit(box)) : this.fit(box);
    this.corner = corner;
    this.shrunkTo = { ...(shrunkTo ?? corner) };
    if (mode === 'mini' && typeof arrival === 'number') {
      this.slot = { corner: { ...corner }, arrival: this.layout.arrive(arrival) };
    }
    this.render();
  }

  destroy() {
    this.endDrag();
    this.events.abort();
    this.motion?.cancel();
    this.slot = undefined;
    this.layout.delete(this);
  }

  toggle() {
    this.show(this.modal ? 'floating' : 'sheet');
  }

  to(mode: Mode) {
    if (mode === this.mode) return;
    if (mode === 'mini') this.toThumbnail();
    else this.show(mode);
  }

  /** Straight to the thumbnail, from the sheet too (a double-click on a resize border). */
  toThumbnail() {
    if (this.modal) this.show('mini');
    else this.minimize();
  }

  minimize() {
    if (!this.modal) {
      this.nearestCorner(this.box);
      this.show('mini');
    }
  }

  private show(mode: Mode) {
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
      // First float: the top-right corner, inside the viewport, clear of
      // the tiles already there.
      const width = Math.round(Math.min(760, dialog.clientWidth * 0.55));
      const first = this.fit({
        x: dialog.clientWidth - GAP - width,
        y: GAP + this.bar,
        width,
        height: Math.round(Math.min(720, dialog.clientHeight * 0.68)),
      });
      // A tile floating for the first time keeps the thumbnails in reach,
      // and then the other tiles; one floating again goes back where the user
      // had it.
      this.box = this.clearOfOthers(this.box ? this.fit(this.box) : mode === 'floating' ? this.clearOfThumbnails(first) : first);
      // Straight from the sheet to the thumbnail: the corner nearest the tile.
      if (mode === 'mini') this.nearestCorner(this.box);
    } else if (mode === 'sheet') {
      dialog.hidePopover();
      dialog.popover = null;
      this.onModal(true);
    }
    if (mode === 'mini' && this.mode !== 'mini') this.shrunkTo = { ...this.corner };
    // Out of the thumbnail, the tile goes back where it was. Moved to another
    // corner, it grows from there instead, at the size it had.
    if (this.mode === 'mini' && mode === 'floating' && !this.sameCorner()) this.box = this.atCorner(this.box);
    this.mode = mode;
    this.render();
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

  /** `box`, moved down and left until no other full-size tile has its spot. */
  private clearOfOthers(box: Box) {
    const taken = (at: Box) => this.layout.others(this).some((other) => {
      const box = other.fullBox;
      return !!box && Math.abs(box.x - at.x) < CASCADE / 2 && Math.abs(box.y - at.y) < CASCADE / 2;
    });
    for (let i = 0; i < MAX_TILES && taken(box); i++) {
      box = this.fit({ ...box, x: box.x - CASCADE, y: box.y + CASCADE });
    }
    return box;
  }

  /** `box`, moved left of any thumbnail it would cover (bar included), so each stays in reach. */
  private clearOfThumbnails(box: Box) {
    for (const other of this.layout.others(this)) {
      const thumb = other.thumbBox;
      const covers = thumb && thumb.x < box.x + box.width && box.x < thumb.x + thumb.width
        && thumb.y < box.y + box.height && box.y - this.bar < thumb.y + thumb.height;
      // Never past the left edge: a thumbnail there stays covered instead.
      if (covers && thumb.x - GAP - box.width >= GAP) box = this.fit({ ...box, x: thumb.x - GAP - box.width });
    }
    return box;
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

  private sameCorner() {
    const { corner, shrunkTo } = this;
    return !!shrunkTo && shrunkTo.right === corner.right && shrunkTo.bottom === corner.bottom;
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

  /** The thumbnail's size: the tile scaled down. */
  thumbSize() {
    const { width, height } = this.box;
    const w = this.dialog.clientWidth;
    const h = this.dialog.clientHeight;
    // About a quarter of the viewport on a phone. Cap it on a desktop.
    const scale = Math.min(0.55, Math.min(264, w * 0.27) / width, Math.min(188, h * 0.24) / height);
    return { width: width * scale, height: height * scale };
  }

  private thumbnail() {
    const { width, height } = this.thumbSize();
    const w = this.dialog.clientWidth;
    const h = this.dialog.clientHeight;
    const offset = this.layout.offset(this);
    return {
      x: this.corner.right ? w - GAP - width : GAP,
      y: this.corner.bottom ? h - GAP - height - offset : GAP + offset,
      width, height,
    };
  }

  /** Another thumbnail came or went: move along the edge to this one's place. */
  reflow() {
    if (this.mode !== 'mini' || this.gesture) return;
    const box = this.thumbnail();
    // Still in place: leave a running animation alone.
    if (this.thumb.style.transform === `translate(${box.x}px, ${box.y}px)`) return;
    const from = this.stage.getBoundingClientRect();
    this.motion?.cancel();
    this.placeThumb(box);
    this.animateFrom(from);
  }

  private render() {
    // Committed geometry only. Pointer moves during a drag bypass render().
    this.motion?.cancel();
    const { stage, mode, dialog, corner } = this;
    stage.inert = mode === 'mini';
    const slot = this.slot;
    if (mode !== 'mini') this.slot = undefined;
    // A thumbnail new to its corner joins the end of the corner's stack.
    else if (!slot || slot.corner.right !== corner.right || slot.corner.bottom !== corner.bottom) {
      this.slot = { corner: { ...corner }, arrival: this.layout.arrive() };
    }
    this.layout.reflow(this);
    if (this.modal) {
      delete dialog.dataset.tile;
      stage.style.width = stage.style.height = stage.style.transform = '';
    } else {
      dialog.dataset.tile = mode;
      const box = this.box;
      stage.style.width = box.width + 'px';
      stage.style.height = box.height + 'px';
      if (mode === 'mini') this.placeThumb(this.thumbnail());
      else this.place(box);
    }
    // Last: the snapshot it saves reads the new slot and mode.
    this.onChange();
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
        if (snap) this.box = start; // the last usable size, for expanding again
        this.show('mini');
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
