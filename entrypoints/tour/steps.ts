import type { Settings } from '@/utils/settings';
import type { PeekPose } from '../content/run';
import { currentPeek, type PeekState, type Rect } from './peek-state';

export type Side = 'bottom' | 'top' | 'right' | 'left';

/** What the card says, and where it points. */
export interface Card {
  title: string;
  detail: string;
  /** What stays lit, with the card beside it. */
  target: () => Rect | undefined;
  /** Where the card goes, if there is room. */
  side: Side;
}

/** A stop on the tour. Next puts the peek in its pose. */
export interface Step extends Card {
  pose: PeekPose;
}

const inPeek = (selector: string): Rect | undefined => {
  const rect = currentPeek()?.querySelector(selector)?.getBoundingClientRect();
  return rect && rect.width > 0 ? rect : undefined;
};

export function grow({ left, top, width, height }: Rect, by: number): Rect {
  return { left: left - by, top: top - by, width: width + by * 2, height: height + by * 2 };
}

const around = (by: number, ...selectors: string[]) => () => {
  const rects = selectors.map(inPeek).filter((rect) => rect != null);
  if (rects.length === 0) return undefined;
  const left = Math.min(...rects.map((rect) => rect.left));
  const top = Math.min(...rects.map((rect) => rect.top));
  const right = Math.max(...rects.map((rect) => rect.left + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.top + rect.height));
  return grow({ left, top, width: right - left, height: bottom - top }, by);
};
const either = (...targets: Step['target'][]) => () => {
  for (const target of targets) {
    const rect = target();
    if (rect) return rect;
  }
  return undefined;
};

/** The page with its bezel, and the title bar on top. */
const wholePeek = () => {
  const page = around(5, '.stage')();
  const top = inPeek('.actions')?.top;
  return page && top !== undefined ? { ...page, top, height: page.top + page.height - top } : page;
};
const titleBar = around(0, '.actions');

/** After the peek is open: the whole of it first, then what it can do. */
export const STEPS: Step[] = [
  {
    title: 'This is a peek',
    detail: 'The real page, open over the one you were reading. Scroll it and follow its links. Your page stays where it was.',
    pose: { mode: 'sheet', menu: false },
    target: wholePeek,
    side: 'right',
  },
  {
    title: 'Browse in it like in a tab',
    detail: 'Go back and forward, reload, or click the address to select it.',
    pose: { mode: 'sheet', compact: false, menu: false },
    target: around(3, '[data-action="back"]', '[data-action="forward"]', '.address'),
    side: 'bottom',
  },
  {
    title: 'Take the page with you',
    detail: 'The menu copies the link or opens the page in a tab of its own. Arc Peek’s settings are here too.',
    pose: { mode: 'sheet', compact: false, menu: true },
    target: either(around(0, '.menu:not([hidden])'), around(3, '.more')),
    side: 'right',
  },
  {
    title: 'Make it the size you like',
    detail: 'Drag a side, the bottom or a corner. Your next peeks open at that size.',
    pose: { mode: 'sheet', compact: false, menu: false },
    target: around(2, '.handle-right'),
    side: 'left',
  },
  {
    title: 'Give the page more room',
    detail: 'Double-click the title bar to fold it into this strip, and again to bring it back. One click on the strip opens the menu.',
    pose: { mode: 'sheet', compact: true, menu: false },
    target: titleBar,
    side: 'bottom',
  },
  {
    title: 'Keep it open while you read',
    detail: '“Float in a corner”, in the title bar and the menu, makes the peek a small window. Drag it anywhere and use the page behind it.',
    pose: { mode: 'floating', compact: false, menu: false },
    target: wholePeek,
    side: 'left',
  },
  {
    title: 'Set it aside for later',
    detail: 'Double-click a border and the peek shrinks into a corner. Click the thumbnail to get it back.',
    pose: { mode: 'mini', menu: false },
    target: around(6, '.stage'),
    side: 'bottom',
  },
  {
    title: 'Open a few at once',
    detail: 'With one floating, you can peek the next link. Up to four stay open on a page.',
    pose: { mode: 'mini', menu: false },
    // Someone did: the new peek covers the link.
    target: () => (currentPeek()?.dataset.tile ? linkRect(1) : wholePeek()),
    side: 'bottom',
  },
  {
    title: 'Close it and carry on',
    detail: 'Click the X or press Esc. You’re back where you were, with no extra tabs.',
    pose: { mode: 'floating', compact: false, menu: false },
    target: either(around(2, '.actions [data-action="close"]'), wholePeek),
    side: 'bottom',
  },
];

/** What the peek must show to be in `pose`. */
export const inPose = (peek: PeekState, pose: PeekPose) =>
  peek.mode !== 'none' && (['mode', 'compact', 'menu'] as const).every((key) => pose[key] === undefined || pose[key] === peek[key]);

/** A link in the tour's text. */
export const practiceLink = (index = 0) => document.querySelectorAll<HTMLAnchorElement>('article a')[index];
function linkRect(index: number) {
  const rect = practiceLink(index)?.getBoundingClientRect();
  return rect && grow(rect, 5);
}

/** With no peek open. Follows the user's own settings: any of the triggers may be off. */
export function openCard(settings: Settings, again: boolean): Card {
  const at = { side: 'bottom', target: () => linkRect(0) } as const;
  const key = settings.clickModifier === 'alt' ? 'Alt' : 'Shift';
  const how = settings.holdToPeek ? 'Press this link and hold'
    : settings.modifierClick ? `${key}+click this link`
      : 'Right-click this link and choose “Peek link”';
  if (again) return { ...at, title: 'The peek is closed', detail: `${how} to open it again and carry on.` };
  const until = settings.holdToPeek ? `${how} until the ring fills.` : `${how}.`;
  return { ...at, title: 'Look inside a link', detail: `You don’t have to leave the page. ${settings.holdToPeek && settings.holdStyle !== 'ring' ? `${how} until it opens.` : until}` };
}
