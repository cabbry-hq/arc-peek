import type { ContentScriptContext } from '#imports';
import type { HoldStyle } from '@/utils/settings';

/** Movement (px) that turns a hold into a drag or a text selection. */
const MOVE_TOLERANCE = 6;
/**
 * The indicator stays hidden for the first part of the hold, so clicks, slow
 * clicks and the start of a drag never flash it. It then fills over the rest:
 * the hold itself is no longer. A share of the hold, kept between 120ms and
 * 300ms so a long hold still answers within a third of a second.
 */
const SHOW_AT = 0.4;
const SHOW_DELAY = { min: 120, max: 300 };

const RING_SIZE = 24;
/** Width of the arc and of the faint groove under it. */
const RING_STROKE = 2;
/** The dark see-through band behind the arc: what keeps it readable on any page. */
const RING_BAND = 6;
/** Band, groove and arc share one radius: 9px. */
const RADIUS = RING_SIZE / 2 - RING_BAND / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** The arc starts as a round-capped dot, not a browser-dependent nub. */
const RING_START = CIRCUMFERENCE - 0.1;
/** The completion beat: the last stretch of the fill, at most this long. */
const RING_POP_MS = 90;
/** The one accent blue: the ring once full, the fill style, the peek's loading bar. */
const ACCENT = '#3d9bff';
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';

export interface HoldTarget {
  url: string;
  el: Element;
}

export interface HoldOptions {
  /** How long to hold, in ms, or null while the trigger is switched off. */
  duration(): number | null;
  /** Which indicator shows the hold's progress. */
  style(): HoldStyle;
  /** What a press on this spot would peek, or null to ignore the press. */
  resolve(event: PointerEvent): HoldTarget | null;
  onComplete(target: HoldTarget): void;
}

/**
 * Click and hold a link: an indicator fills (see HoldStyle), and the peek
 * opens once it is full. Moving, releasing early, scrolling or a key press cancels,
 * so dragging a link (to the bookmarks bar, another tab, ...) still works.
 */
export function watchHolds(ctx: ContentScriptContext, options: HoldOptions) {
  let pending: {
    pointerId: number;
    x: number;
    y: number;
    timer: number;
    ring: Indicator;
    el: Element;
  } | null = null;
  // After a completed hold, the release would "click" the link: swallow it.
  let swallowNextClick = false;
  let swallowTimer = 0;
  /**
   * Set when a hold opens a peek, until the next press or release reaches the
   * page. The release lands on the peek, so in Firefox the page never hears it:
   * the link stays pressed, and the next mouse move would start dragging it.
   */
  let staleDrag = false;

  const cancel = () => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.ring.cancel();
    pending = null;
  };

  ctx.addEventListener(window, 'pointerdown', (event) => {
    cancel();
    staleDrag = false;
    swallowNextClick = false;
    clearTimeout(swallowTimer); // a new press: the last hold's timer is stale
    if (!event.isTrusted || event.button !== 0 || event.pointerType === 'touch') return;
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return; // modifier clicks
    const duration = options.duration();
    if (duration == null) return;
    const target = options.resolve(event);
    if (!target) return;

    const ring = showIndicator(options.style(), target.el, event.clientX, event.clientY, duration);
    const timer = window.setTimeout(() => {
      pending = null;
      swallowNextClick = true;
      staleDrag = true;
      ring.complete();
      options.onComplete(target);
    }, duration);
    pending = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, timer, ring, el: target.el };
  }, { capture: true, passive: true });

  ctx.addEventListener(window, 'pointermove', (event) => {
    if (!pending || event.pointerId !== pending.pointerId) return;
    if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) > MOVE_TOLERANCE) cancel();
  }, { capture: true, passive: true });

  for (const type of ['pointerup', 'pointercancel'] as const) {
    ctx.addEventListener(window, type, () => (staleDrag = false), { capture: true, passive: true });
  }
  // Not passive: it cancels the drag of the link a completed hold left pressed.
  ctx.addEventListener(window, 'dragstart', (event) => {
    if (!staleDrag) return;
    staleDrag = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
  for (const type of ['pointerup', 'pointercancel', 'dragstart', 'contextmenu', 'keydown'] as const) {
    ctx.addEventListener(window, type, cancel, { capture: true, passive: true });
  }
  // The click that follows a completed hold comes right after its pointerup.
  // If none does (released outside the window, over the peek), don't let the
  // flag eat a later, unrelated click.
  ctx.addEventListener(window, 'pointerup', () => {
    if (!swallowNextClick) return;
    clearTimeout(swallowTimer);
    swallowTimer = ctx.setTimeout(() => (swallowNextClick = false), 300);
  }, { capture: true, passive: true });
  // Only the window losing focus: a capture listener also hears every element's
  // blur, and pressing a link blurs whatever had focus (Facebook's email field).
  ctx.addEventListener(window, 'blur', (event) => {
    if (event.target === window) cancel();
  });
  // Only scrolling that moves the held link, not a carousel or chat elsewhere.
  ctx.addEventListener(document, 'scroll', (event) => {
    const scrolled = event.target;
    if (!pending) return;
    if (scrolled === document || (scrolled instanceof Node && scrolled.contains(pending.el))) cancel();
  }, { capture: true, passive: true });
  ctx.addEventListener(document, 'visibilitychange', cancel);
  ctx.onInvalidated(cancel);

  ctx.addEventListener(window, 'click', (event) => {
    // Only the pointer's own click (detail: its click count). When the release
    // lands on the peek the flag outlives the hold: Enter on a link or a
    // script's link.click() (detail 0) must still reach the page.
    if (!swallowNextClick || !event.isTrusted || event.detail === 0) return;
    swallowNextClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}

interface Indicator {
  cancel(): void;
  complete(): void;
}

/**
 * Shows the hold's progress. Nothing is drawn until showDelay(), so an ordinary
 * click never builds or flashes anything. Then each style fills over
 * the rest of the hold with `linear` easing (it's progress, and progress
 * shouldn't ease), and leaves with a short fade: the peek opening is the
 * confirmation.
 */
function showIndicator(style: HoldStyle, el: Element, x: number, y: number, duration: number): Indicator {
  let host: HTMLElement | null = null;
  const delay = showDelay(duration);
  const timer = window.setTimeout(() => {
    host = buildIndicator(style, el, x, y, Math.max(duration - delay, 1));
  }, delay);

  const leave = (ms: number) => {
    clearTimeout(timer);
    const shown = host;
    if (!shown) return;
    const out = shown.animate([{ opacity: getComputedStyle(shown).opacity }, { opacity: 0 }], {
      duration: ms,
      easing: EASE_OUT,
      fill: 'forwards',
    });
    out.finished.then(() => shown.remove(), () => shown.remove());
  };
  return {
    cancel: () => leave(120),
    // The spotlight's dim hands over to the peek's backdrop: let it overlap.
    // 300ms: long enough to reach the peek's blur, which starts at ~250ms.
    complete: () => leave(style === 'spotlight' ? 300 : 120),
  };
}

function showDelay(duration: number): number {
  return Math.min(Math.max(duration * SHOW_AT, SHOW_DELAY.min), SHOW_DELAY.max);
}

function buildIndicator(style: HoldStyle, el: Element, x: number, y: number, duration: number) {
  const host = document.createElement('arc-peek-hold');
  const root = host.attachShadow({ mode: 'closed' });
  // A constructed sheet, not a <style>: the page's CSP can't block it.
  const sheet = new CSSStyleSheet();
  // !important: the host is a popover, and the page's own [popover] rules
  // (margins, borders, a backdrop) would otherwise beat :host. Opacity and
  // transform stay normal, so the animations can drive them.
  sheet.replaceSync(`
    :host {
      all: initial;
      display: block !important;
      position: fixed !important;
      inset: 0 !important;
      width: auto !important;
      height: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      border: 0 !important;
      background: transparent !important;
      overflow: visible !important;
      z-index: 2147483647 !important;
      pointer-events: none !important;
    }
    :host::backdrop { display: none !important; }
  `);
  root.adoptedStyleSheets = [sheet];
  host.style.opacity = '0';

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const filling: KeyframeAnimationOptions = { duration, easing: 'linear', fill: 'forwards' };
  const appear = (keyframes: Keyframe[]) =>
    host.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : keyframes, {
      duration: 140,
      easing: EASE_OUT,
      fill: 'forwards',
    });

  if (style === 'ring') drawRing(root, sheet, host, x, y, filling, appear);
  else if (style === 'fill') drawFill(root, sheet, el, filling, appear);
  else drawSpotlight(root, sheet, host, el, filling);
  // The top layer, so no z-index or open <dialog> on the page can cover it.
  host.popover = 'manual';
  document.documentElement.append(host);
  try {
    host.showPopover();
  } catch {
    // No popover support: the fixed, max z-index host still shows.
  }
  return host;
}

type Appear = (keyframes: Keyframe[]) => Animation;

/**
 * A dial at the pointer: a dark see-through band, a faint groove and a white
 * arc that fills clockwise from 12 o'clock. The band replaces the old blurred
 * shadow as the contrast on light pages; the centre stays clear so the link
 * text shows through. In the last ~90ms the dial pops and the arc turns
 * blue, landing as the peek opens.
 */
function drawRing(
  root: ShadowRoot,
  sheet: CSSStyleSheet,
  host: HTMLElement,
  x: number,
  y: number,
  filling: KeyframeAnimationOptions,
  appear: Appear,
) {
  const c = RING_SIZE / 2;
  addRules(sheet, `
    svg {
      position: absolute;
      /* Whole pixels, so the circles stay crisp. */
      left: ${Math.round(x - c)}px;
      top: ${Math.round(y - c)}px;
      overflow: visible;
      transform-origin: center;
    }
    circle { fill: none; }
    .band { stroke: rgb(14 14 18 / 0.6); stroke-width: ${RING_BAND}px; }
    /* Defines the band's edge on dark pages, where the band itself vanishes. */
    .edge { stroke: rgb(255 255 255 / 0.22); stroke-width: 1px; }
    .track { stroke: rgb(255 255 255 / 0.22); stroke-width: ${RING_STROKE}px; }
    .fill {
      stroke: #fff;
      stroke-width: ${RING_STROKE}px;
      stroke-linecap: round;
      stroke-dasharray: ${CIRCUMFERENCE};
      stroke-dashoffset: ${RING_START};
    }
  `);
  const svgNs = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('width', String(RING_SIZE));
  svg.setAttribute('height', String(RING_SIZE));
  const circle = (cls: string, r = RADIUS) => {
    const el = document.createElementNS(svgNs, 'circle');
    el.setAttribute('class', cls);
    el.setAttribute('cx', String(c));
    el.setAttribute('cy', String(c));
    el.setAttribute('r', String(r));
    return el;
  };
  const fill = circle('fill');
  // Start at 12 o'clock. An SVG transform on the arc alone, not a CSS
  // rotation of the whole svg, which resampled and softened every edge.
  fill.setAttribute('transform', `rotate(-90 ${c} ${c})`);
  svg.append(circle('band'), circle('edge', c - 0.5), circle('track'), fill);
  root.append(svg);

  // Grows from the pointer, not from nothing.
  host.style.transformOrigin = `${x}px ${y}px`;
  appear([{ opacity: 0, transform: 'scale(0.7)' }, { opacity: 1, transform: 'none' }]);

  // Linear: it's progress. The beat sits in the fill's last stretch.
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    fill.animate([{ strokeDashoffset: RING_START }, { strokeDashoffset: 0 }], filling);
    return;
  }
  const total = Number(filling.duration);
  const popAt = 1 - Math.min(RING_POP_MS, total * 0.4) / total;
  fill.animate(
    [
      { offset: 0, strokeDashoffset: RING_START, stroke: '#fff' },
      { offset: popAt, stroke: '#fff' },
      { offset: 1, strokeDashoffset: 0, stroke: ACCENT },
    ],
    filling,
  );
  svg.animate(
    [
      { offset: 0, transform: 'scale(1)' },
      { offset: popAt, transform: 'scale(1)', easing: EASE_OUT },
      { offset: 1, transform: 'scale(1.12)' },
    ],
    filling,
  );
}

/**
 * The link itself fills: a tint sweeps across it with an accent underline,
 * one strip per line for a link that wraps, all filling together. Only
 * transforms animate.
 */
function drawFill(root: ShadowRoot, sheet: CSSStyleSheet, el: Element, filling: KeyframeAnimationOptions, appear: Appear) {
  addRules(sheet, `
    .line { position: absolute; border-radius: 4px; overflow: hidden; }
    .tint, .bar { position: absolute; inset: 0; transform-origin: left; transform: scaleX(0); }
    .tint { background: rgb(61 155 255 / 0.16); }
    .bar { inset: auto 0 0; height: 2px; background: ${ACCENT}; }
  `);
  for (const rect of rectsOf(el)) {
    const line = document.createElement('div');
    line.className = 'line';
    Object.assign(line.style, {
      left: `${rect.left - 3}px`,
      top: `${rect.top - 1}px`,
      width: `${rect.width + 6}px`,
      height: `${rect.height + 2}px`,
    });
    const tint = document.createElement('div');
    tint.className = 'tint';
    const bar = document.createElement('div');
    bar.className = 'bar';
    line.append(tint, bar);
    root.append(line);
    for (const part of [tint, bar]) part.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], filling);
  }
  appear([{ opacity: 0 }, { opacity: 1 }]);
}

/**
 * The page dims around the held link, as in iOS's Peek, and the peek's own
 * backdrop takes over from it. Only opacity animates; the dim is a shadow
 * painted once.
 */
function drawSpotlight(
  root: ShadowRoot,
  sheet: CSSStyleSheet,
  host: HTMLElement,
  el: Element,
  filling: KeyframeAnimationOptions,
) {
  const box = el.getBoundingClientRect();
  addRules(sheet, `
    .spot {
      position: absolute;
      left: ${box.left - 4}px;
      top: ${box.top - 3}px;
      width: ${box.width + 8}px;
      height: ${box.height + 6}px;
      border-radius: 6px;
      box-shadow: 0 0 0 200vmax rgb(0 0 0 / 0.3);
    }
  `);
  const spot = document.createElement('div');
  spot.className = 'spot';
  root.append(spot);
  // The dim itself is the progress (it deepens over the whole hold), so the
  // host shows at once and only the dim animates.
  host.style.opacity = '1';
  spot.style.opacity = '0';
  spot.animate([{ opacity: 0 }, { opacity: 1 }], filling);
}

/** The boxes a link takes up: one per line when it wraps, or its whole box. */
function rectsOf(el: Element): DOMRect[] {
  const lines = Array.from(el.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  return lines.length > 0 && lines.length <= 6 ? lines : [el.getBoundingClientRect()];
}

function addRules(sheet: CSSStyleSheet, css: string) {
  sheet.replaceSync(`${Array.from(sheet.cssRules, (rule) => rule.cssText).join('\n')}\n${css}`);
}
