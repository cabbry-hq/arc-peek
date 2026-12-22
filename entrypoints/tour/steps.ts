import type { Settings } from '@/utils/settings';
import { currentPeek, type PeekState, type Rect } from './peek-state';

export type StepId = 'open' | 'thin' | 'full' | 'thumbnail' | 'restore' | 'close';

interface Step {
  title: string;
  detail: string;
  /** Instead of `detail`, while the title bar is a strip. */
  compactDetail?: string;
  /** The user has done it. */
  done: (peek: PeekState) => boolean;
  /** Where on screen to do it. */
  targets: () => Rect[];
}

/** Starting from a compact bar, the two title bar steps swap, so the bar ends as the user had it. */
export const stepOrder = (compact: boolean): StepId[] =>
  ['open', ...(compact ? (['full', 'thin'] as const) : (['thin', 'full'] as const)), 'thumbnail', 'restore', 'close'];

const inPeek = (selector: string) => currentPeek()?.querySelector(selector)?.getBoundingClientRect();
const rects = (...selectors: string[]) => selectors.map(inPeek).filter((rect) => rect != null && rect.width > 0) as Rect[];

/** The title bar's empty stretches: a double-click on a button or the address is theirs. */
function emptyBar(): Rect[] {
  const [bar, forward, address, float, reload, more] =
    ['.actions', '[data-action="forward"]', '.address', '[data-action="minimize"]', '.reload', '.more'].map(inPeek);
  if (!bar || !forward || !address || !float || !reload || !more) return [];
  const gap = (from: number, to: number) => ({ left: from + 4, top: bar.top + 3, width: to - from - 8, height: bar.height - 6 });
  // A narrow peek has no address, only one stretch in the middle.
  if (address.width === 0) return [gap(reload.right, more.left)].filter((rect) => rect.width > 16);
  return [gap(forward.right, address.left), gap(address.right, float.left)].filter((rect) => rect.width > 16);
}

export const STEPS: Record<Exclude<StepId, 'open'>, Step> = {
  thin: {
    title: 'Double-click the title bar',
    detail: 'On an empty part. It shrinks to a thin strip.',
    done: (peek) => peek.mode !== 'none' && peek.compact,
    targets: emptyBar,
  },
  full: {
    title: 'Double-click the strip',
    detail: 'The full title bar comes back.',
    done: (peek) => peek.mode !== 'none' && !peek.compact,
    targets: () => rects('.dots'),
  },
  thumbnail: {
    title: 'Double-click the border',
    detail: 'The peek shrinks to a thumbnail.',
    done: (peek) => peek.mode === 'mini',
    targets: () => rects('.handle-left', '.handle-right', '.handle-bottom'),
  },
  restore: {
    title: 'Click the thumbnail',
    detail: 'The peek floats, and you can use the page behind it.',
    done: (peek) => peek.mode === 'floating',
    targets: () => rects('.stage'),
  },
  close: {
    title: 'Close the peek',
    detail: 'Press Esc, or click the X in its title bar.',
    compactDetail: 'Press Esc, or click the strip and choose “Close peek”.',
    done: (peek) => peek.mode === 'none',
    targets: () => rects('[data-action="close"]', '.dots'),
  },
};

/** The first step follows the user's own settings: any of the triggers may be off. */
export function openStep(settings: Settings, again: boolean): Pick<Step, 'title' | 'detail' | 'compactDetail'> {
  const why = again ? 'The peek closed. Open it once more to carry on.' : null;
  if (settings.holdToPeek) {
    return { title: 'Press and hold the link', detail: why ?? 'Keep the mouse button down until the page opens.' };
  }
  if (settings.modifierClick) {
    const key = settings.clickModifier === 'alt' ? 'Alt' : 'Shift';
    return { title: `${key}+click the link`, detail: why ?? 'The page opens over this one.' };
  }
  return { title: 'Right-click the link', detail: why ?? 'Then choose “Peek link”.' };
}
