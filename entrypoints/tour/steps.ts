import type { Settings } from '@/utils/settings';
import { currentPeek, type PeekState, type Rect } from './peek-state';

export type StepId = 'open' | 'thin' | 'menu' | 'full' | 'thumbnail' | 'restore' | 'close';
export type Side = 'bottom' | 'top' | 'right' | 'left';

export interface Step {
  title: string;
  detail: string;
  /** Where on screen to do it: ringed, and what the card points at. */
  target: () => Rect | undefined;
  /** What stays lit, where that is more than the target. */
  lit?: () => Rect | undefined;
  /** Where the card goes, if there is room. */
  side: Side;
}

/** Starting from a compact bar, the two title bar steps swap, so the bar ends as the user had it. */
export const stepOrder = (compact: boolean): StepId[] =>
  ['open', ...(compact ? (['menu', 'full', 'thin'] as const) : (['thin', 'menu', 'full'] as const)), 'thumbnail', 'restore', 'close'];

/** The user has done it. */
export const DONE: Record<StepId, (peek: PeekState) => boolean> = {
  open: (peek) => peek.mode !== 'none',
  thin: (peek) => peek.mode !== 'none' && peek.compact,
  menu: (peek) => peek.compact && peek.menu,
  full: (peek) => peek.mode !== 'none' && !peek.compact,
  thumbnail: (peek) => peek.mode === 'mini',
  restore: (peek) => peek.mode === 'floating',
  close: (peek) => peek.mode === 'none',
};

/** The step to show for `id`: the user may have closed the peek, or changed it early, so what's missing comes first. */
export function stepNow(id: StepId, peek: PeekState): StepId {
  if (peek.mode === 'none') return id === 'close' ? id : 'open';
  if (id === 'restore' && peek.mode !== 'mini') return 'thumbnail';
  if (id !== 'restore' && peek.mode === 'mini') return 'restore';
  if (id === 'menu' && !peek.compact) return 'thin';
  return id;
}

export function grow({ left, top, width, height }: Rect, by: number): Rect {
  return { left: left - by, top: top - by, width: width + by * 2, height: height + by * 2 };
}

const inPeek = (selector: string) => {
  const rect = currentPeek()?.querySelector(selector)?.getBoundingClientRect();
  return rect && rect.width > 0 ? rect : undefined;
};
const around = (selector: string, by: number) => {
  const rect = inPeek(selector);
  return rect && grow(rect, by);
};

/** The title bar's widest empty stretch: a double-click on a button or the address is theirs. */
function emptyBar(): Rect | undefined {
  const [bar, forward, address, float, reload, more] =
    ['.actions', '[data-action="forward"]', '.address', '[data-action="minimize"]', '.reload', '.more'].map(inPeek);
  if (!bar) return undefined;
  const gap = (from?: DOMRect, to?: DOMRect) =>
    from && to ? { left: from.right + 4, top: bar.top + 3, width: to.left - from.right - 8, height: bar.height - 6 } : undefined;
  // A narrow peek has no address, only one stretch in the middle.
  const gaps = address ? [gap(forward, address), gap(address, float)] : [gap(reload, more)];
  return gaps.filter((rect) => rect != null && rect.width > 16).sort((a, b) => b!.width - a!.width)[0];
}

/** The strip's dots, with room around them: a click anywhere on the strip will do. */
function stripDots(): Rect | undefined {
  const strip = inPeek('.dots');
  if (!strip) return undefined;
  const width = Math.min(strip.width, 120);
  return grow({ left: strip.left + (strip.width - width) / 2, top: strip.top, width, height: strip.height }, 2);
}

const MENU = '.menu:not([hidden])';

const STEPS: Record<Exclude<StepId, 'open'>, Step> = {
  thin: {
    title: 'Double-click the title bar',
    detail: 'On an empty part. It shrinks to a thin strip.',
    target: emptyBar,
    side: 'bottom',
  },
  menu: {
    title: 'Click the strip',
    detail: 'Just once. It opens a menu with everything from the title bar.',
    target: stripDots,
    side: 'bottom',
  },
  full: {
    title: 'Double-click the strip',
    detail: 'The full title bar comes back.',
    target: () => around('.dots', 2),
    side: 'bottom',
  },
  thumbnail: {
    title: 'Double-click the border',
    detail: 'Any side works. The peek shrinks to a thumbnail.',
    target: () => around('.handle-left', 2),
    side: 'right',
  },
  restore: {
    title: 'Click the thumbnail',
    detail: 'The peek floats, and you can use the page behind it.',
    target: () => around('.stage', 6),
    side: 'right',
  },
  close: {
    title: 'Close the peek',
    detail: 'Click the X, or press Esc.',
    target: () => around('[data-action="close"]:not(.menu-item)', 2) ?? stripDots(),
    side: 'bottom',
  },
};

export function stepFor(id: Exclude<StepId, 'open'>, peek: PeekState): Step {
  if (peek.compact && peek.menu && (id === 'full' || id === 'close')) {
    const inMenu = { lit: () => inPeek(MENU), side: 'right' } as const;
    return id === 'full'
      ? { ...inMenu, title: 'Choose “Show title bar”', detail: 'A double-click on the strip does the same.', target: () => inPeek(`${MENU} [data-item="compact"]`) }
      : { ...inMenu, title: 'Choose “Close peek”', detail: 'Esc closes the menu first, then the peek.', target: () => inPeek(`${MENU} [data-item="close"]`) };
  }
  if (id === 'close' && peek.compact) return { ...STEPS.close, detail: 'Press Esc, or click the strip and choose “Close peek”.' };
  return STEPS[id];
}

/** The first step follows the user's own settings: any of the triggers may be off. */
export function openStep(settings: Settings, again: boolean, link: () => Element | null): Step {
  const why = again ? 'The peek closed. Open it once more to carry on.' : null;
  const at = {
    side: 'bottom',
    target: () => {
      const rect = link()?.getBoundingClientRect();
      return rect && grow(rect, 5);
    },
  } as const;
  if (settings.holdToPeek) {
    return { ...at, title: 'Press and hold the link', detail: why ?? 'Keep the mouse button down until the page opens.' };
  }
  if (settings.modifierClick) {
    const key = settings.clickModifier === 'alt' ? 'Alt' : 'Shift';
    return { ...at, title: `${key}+click the link`, detail: why ?? 'The page opens over this one.' };
  }
  return { ...at, title: 'Right-click the link', detail: why ?? 'Then choose “Peek link”.' };
}
