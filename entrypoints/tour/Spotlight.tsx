import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { currentPeek, useFrame, type PeekState, type Rect } from './peek-state';
import type { Card, Side } from './steps';
import css from './style.css?inline';

/** Between the card and what it points at; the arrow sits in it. */
const GAP = 14;
/** Kept between the card and the window's edge. */
const EDGE = 12;
const GLIDE_MS = 320;
/** The menu's own, so none of the page shows at its corners. */
const RADIUS = 10;
const easeOut = (t: number) => 1 - (1 - t) ** 4;
const mix = (from: number, to: number, t: number) => from + (to - from) * t;
const mixRect = (from: Rect, to: Rect, t: number): Rect => ({
  left: mix(from.left, to.left, t),
  top: mix(from.top, to.top, t),
  width: mix(from.width, to.width, t),
  height: mix(from.height, to.height, t),
});
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));

/** The window minus a rounded hole. */
function dimPath({ left, top, width, height }: Rect) {
  const r = Math.min(RADIUS, width / 2, height / 2);
  return `M0 0H${innerWidth}V${innerHeight}H0Z`
    + `M${left + r} ${top}h${width - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${height - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}`
    + `h${2 * r - width}a${r} ${r} 0 0 1 ${-r} ${-r}v${2 * r - height}a${r} ${r} 0 0 1 ${r} ${-r}Z`;
}

/** Beside the lit part, on the first side with room, `preferred` first; over it when it fills the window. */
function place(lit: Rect, width: number, height: number, preferred: Side) {
  const right = lit.left + lit.width;
  const bottom = lit.top + lit.height;
  const fits: Record<Side, boolean> = {
    bottom: bottom + GAP + height <= innerHeight - EDGE,
    top: lit.top - GAP - height >= EDGE,
    right: right + GAP + width <= innerWidth - EDGE,
    left: lit.left - GAP - width >= EDGE,
  };
  const side = ([preferred, 'bottom', 'top', 'right', 'left'] as const).find((each) => fits[each]) ?? 'over';
  const middle = { x: lit.left + lit.width / 2, y: lit.top + lit.height / 2 };
  const x = side === 'right' ? right + GAP : side === 'left' ? lit.left - GAP - width : middle.x - width / 2;
  const y = side === 'bottom' ? bottom + GAP : side === 'top' ? lit.top - GAP - height
    : side === 'over' ? bottom - 32 - height : middle.y - height / 2;
  return { side, left: clamp(x, EDGE, innerWidth - EDGE - width), top: clamp(y, EDGE, innerHeight - EDGE - height), middle };
}

/**
 * Holds the spotlight. An open sheet makes everything outside it inert, so
 * the card's buttons only work from inside the peek: the host moves into the
 * peek in front, and has a shadow root to bring the tour's styles along.
 */
const host = document.createElement('div');
const shadow = host.attachShadow({ mode: 'open' });
const style = document.createElement('style');
style.textContent = css;
const mount = document.createElement('div');
shadow.append(style, mount);
// The peek's own root is closed: dev/e2e reads the tour through this.
Object.assign(window, { arcPeekTour: { host, currentPeek } });

/** So Enter goes on to the next step, wherever the peek put the focus. */
export const focusNext = () => mount.querySelector<HTMLElement>('[data-next]')?.focus({ preventScroll: true });

/**
 * Dims the window except what the card talks about. The look of driver.js,
 * which can't do this: it draws in the page, and an open peek is in the top
 * layer above that. This is a popover, so it goes over the peek, and only the
 * card takes clicks.
 */
export function Spotlight({ card: step, detail, task, peek, count, next, onNext, onBack, onSkip }: {
  card: Card;
  detail: string;
  /** The user is to do something: the target asks for it, and the button only helps out. */
  task: boolean;
  peek: PeekState;
  count: string;
  next: string;
  onNext: () => void;
  onBack?: () => void;
  onSkip?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dim = useRef<SVGPathElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  /** What is drawn now, and what it glides from since the step changed. */
  const drawn = useRef<{ lit: Rect; left: number; top: number } | null>(null);
  const glide = useRef<{ from: typeof drawn.current; since: number }>({ from: null, since: 0 });

  // Shown again whenever the peek comes on top, which puts this over it.
  useLayoutEffect(() => {
    const parent = currentPeek() ?? document.body;
    if (host.parentNode !== parent) parent.append(host);
    const popover = root.current!;
    if (popover.matches(':popover-open')) popover.hidePopover();
    popover.showPopover();
    if (peek.mode !== 'none') focusNext();
  }, [peek.mode, peek.shown]);
  useEffect(() => () => host.remove(), []);

  useEffect(() => {
    glide.current = { from: drawn.current, since: performance.now() };
  }, [step.title, detail]);

  // The peek moves on its own (it grows, floats, is dragged), so this is drawn
  // from where things are in each frame, straight to the DOM.
  useFrame(() => {
    const lit = step.target();
    root.current!.toggleAttribute('data-lost', !lit);
    if (!lit) return;
    const { offsetWidth: width, offsetHeight: height } = card.current!;
    const spot = place(lit, width, height, step.side);
    const { from, since } = glide.current;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = !from || still ? 1 : easeOut(Math.min(1, (performance.now() - since) / GLIDE_MS));
    const now = from
      ? { lit: mixRect(from.lit, lit, t), left: mix(from.left, spot.left, t), top: mix(from.top, spot.top, t) }
      : { lit, left: spot.left, top: spot.top };
    drawn.current = now;

    dim.current!.setAttribute('d', dimPath(now.lit));
    for (const side of ['left', 'top', 'width', 'height'] as const) ring.current!.style[side] = `${now.lit[side]}px`;
    card.current!.style.transform = `translate(${Math.round(now.left)}px, ${Math.round(now.top)}px)`;
    card.current!.dataset.side = spot.side;
    const along = spot.side === 'bottom' || spot.side === 'top'
      ? clamp(spot.middle.x - spot.left, 22, width - 22)
      : clamp(spot.middle.y - spot.top, 22, height - 22);
    arrow.current!.style.setProperty('--along', `${along}px`);
  });

  const dark = document.documentElement.classList.contains('dark');
  return createPortal(
    <div ref={root} popover="manual" className={cn('spotlight font-sans text-foreground', dark && 'dark')} data-lost="">
      <svg className="dim" aria-hidden="true"><path ref={dim} fillRule="evenodd" /></svg>
      <div ref={ring} className="target" data-task={task || undefined} />
      <div ref={card} className="card w-[340px] rounded-2xl border border-border bg-popover text-popover-foreground">
        <div ref={arrow} className="arrow border-border bg-popover" />
        <div key={step.title} role="status" className="step flex flex-col gap-1 px-5 pt-4">
          <p className="text-[16px] font-semibold tracking-[-0.01em]">{step.title}</p>
          <p className="text-[14px] leading-[1.5] text-pretty text-muted-foreground">{detail}</p>
        </div>
        <div className="flex items-center gap-1.5 px-5 pt-4 pb-4">
          <span className="text-[13px] text-muted-foreground tabular-nums">{count}</span>
          {onSkip && <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onSkip}>Skip</Button>}
          <span className="flex-1" />
          {onBack && <Button variant="ghost" size="sm" onClick={onBack}>Back</Button>}
          <Button data-next={task ? undefined : ''} variant={task ? 'outline' : 'default'} size="sm" onClick={onNext}>{next}</Button>
        </div>
      </div>
    </div>,
    mount,
  );
}
