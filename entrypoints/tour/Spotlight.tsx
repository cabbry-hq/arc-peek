import { useEffect, useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useFrame, type PeekState, type Rect } from './peek-state';
import type { Side, Step } from './steps';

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

/** Beside the lit part, on the first side with room, `preferred` first. */
function place(lit: Rect, target: Rect, width: number, height: number, preferred: Side) {
  const right = lit.left + lit.width;
  const bottom = lit.top + lit.height;
  const fits: Record<Side, boolean> = {
    bottom: bottom + GAP + height <= innerHeight - EDGE,
    top: lit.top - GAP - height >= EDGE,
    right: right + GAP + width <= innerWidth - EDGE,
    left: lit.left - GAP - width >= EDGE,
  };
  const side = ([preferred, 'bottom', 'top', 'right', 'left'] as const).find((each) => fits[each]) ?? 'bottom';
  const middle = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  const x = side === 'right' ? right + GAP : side === 'left' ? lit.left - GAP - width : middle.x - width / 2;
  const y = side === 'bottom' ? bottom + GAP : side === 'top' ? lit.top - GAP - height : middle.y - height / 2;
  const left = clamp(x, EDGE, innerWidth - EDGE - width);
  const top = clamp(y, EDGE, innerHeight - EDGE - height);
  return { side, left, top, middle };
}

/**
 * Dims the window except where the step happens, with the step's card beside
 * it. The look of driver.js, which can't do this: it draws in the page, and an
 * open peek is in the top layer above that, in a closed shadow root. This is
 * a popover, so it goes over the peek, and it lets every click through.
 */
export function Spotlight({ step, peek, index, total, onSkip }: {
  step: Step; peek: PeekState; index: number; total: number; onSkip: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const dim = useRef<SVGPathElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  /** What is drawn now, and what it glides from since the step changed. */
  const drawn = useRef<{ lit: Rect; target: Rect; left: number; top: number } | null>(null);
  const glide = useRef<{ from: typeof drawn.current; since: number }>({ from: null, since: 0 });

  // Shown again whenever the peek comes on top, which puts this over it.
  useLayoutEffect(() => {
    const popover = root.current!;
    if (popover.matches(':popover-open')) popover.hidePopover();
    popover.showPopover();
  }, [peek.mode, peek.shown]);

  useEffect(() => {
    glide.current = { from: drawn.current, since: performance.now() };
  }, [step.title]);

  // The peek moves on its own (it grows, floats, is dragged), so this is drawn
  // from where things are in each frame, straight to the DOM.
  useFrame(() => {
    const target = step.target();
    root.current!.toggleAttribute('data-lost', !target);
    if (!target) return;
    const lit = step.lit?.() ?? target;
    const { offsetWidth: width, offsetHeight: height } = card.current!;
    const spot = place(lit, target, width, height, step.side);
    const { from, since } = glide.current;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t = !from || still ? 1 : easeOut(Math.min(1, (performance.now() - since) / GLIDE_MS));
    const now = from
      ? { lit: mixRect(from.lit, lit, t), target: mixRect(from.target, target, t), left: mix(from.left, spot.left, t), top: mix(from.top, spot.top, t) }
      : { lit, target, left: spot.left, top: spot.top };
    drawn.current = now;

    dim.current!.setAttribute('d', dimPath(now.lit));
    for (const side of ['left', 'top', 'width', 'height'] as const) ring.current!.style[side] = `${now.target[side]}px`;
    card.current!.style.transform = `translate(${Math.round(now.left)}px, ${Math.round(now.top)}px)`;
    card.current!.dataset.side = spot.side;
    const along = spot.side === 'bottom' || spot.side === 'top'
      ? clamp(spot.middle.x - spot.left, 22, width - 22)
      : clamp(spot.middle.y - spot.top, 22, height - 22);
    arrow.current!.style.setProperty('--along', `${along}px`);
  });

  return (
    <div ref={root} popover="manual" className="spotlight" data-lost="">
      <svg className="dim" aria-hidden="true"><path ref={dim} fillRule="evenodd" /></svg>
      <div ref={ring} className="target" />
      <div ref={card} className="card w-[320px] rounded-2xl border border-border bg-popover text-popover-foreground">
        <div ref={arrow} className="arrow border-border bg-popover" />
        <div key={step.title} className="step px-5 pt-4 pb-4">
          <div role="status" className="flex flex-col gap-1">
            <p className="text-[16px] font-semibold tracking-[-0.01em]">{step.title}</p>
            <p className="text-[14px] leading-[1.5] text-pretty text-muted-foreground">{step.detail}</p>
          </div>
          <div className="flex min-h-7 items-center justify-between gap-4 pt-3">
            <div role="img" aria-label={`Step ${index + 1} of ${total}`} className="flex w-[120px] gap-1">
              {Array.from({ length: total }, (_, i) => (
                <span key={i} className={cn('h-1 flex-1 rounded-full', i <= index ? 'bg-primary' : 'bg-foreground/12')} />
              ))}
            </div>
            {/* Under the full sheet nothing outside it takes clicks; Esc closes that first. */}
            {peek.mode !== 'sheet' && (
              <Button variant="ghost" size="sm" className="pointer-events-auto -my-1 -mr-2" onClick={onSkip}>
                Skip the tour
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
