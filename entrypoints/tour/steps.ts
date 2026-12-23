import type { Settings } from '@/utils/settings';
import type { PeekPose } from '../content/run';
import { closePeek, currentPeek, openPeek, type PeekState, type Rect } from './peek-state';

export type Side = 'bottom' | 'top' | 'right' | 'left';

/** What the card says, and where it points. */
export interface Card {
  title: string;
  detail: string | ((settings: Settings) => string);
  /** What stays lit, with the card beside it. */
  target: () => Rect | undefined;
  /** Where the card goes, if there is room. */
  side: Side;
}

/**
 * A stop on the tour: something to read (`card`), something for the user to
 * do (`task`), or both, the card then saying what they got.
 */
export interface Step {
  /** How the peek shows when the step comes up. Going forward, it already does. */
  start: PeekPose;
  task?: Card & {
    /** The user has done it: the peek shows this way, or was dragged to a new size or place. */
    done: PeekPose | 'dragged';
    /** The menu does it too: while that is open, its item is what to click. */
    item?: { id: string; label: string };
    /** Does it for them, where putting the peek in `done` isn't enough. */
    show?: () => void;
  };
  card?: Card;
  /** How many steps Back goes. */
  back?: number;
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
const either = (...targets: Card['target'][]) => () => {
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
const button = (action: string) => around(3, `.actions [data-action="${action}"]`);
/** The first border with enough of it on screen. */
function border(): Rect | undefined {
  for (const selector of ['.handle-left', '.handle-right', '.handle-bottom']) {
    const rect = inPeek(selector);
    if (!rect) continue;
    const left = Math.max(rect.left - 2, 0);
    const top = Math.max(rect.top, 0);
    const width = Math.min(rect.left + rect.width + 2, innerWidth) - left;
    const height = Math.min(rect.top + rect.height, innerHeight) - top;
    if (Math.min(width, height) >= 6 && Math.max(width, height) >= 80) return { left, top, width, height };
  }
  return undefined;
}
/** The card for a task while the peek's menu is open. */
export const menuCard = ({ id, label }: { id: string; label: string }) => ({
  detail: `Now choose “${label}”.`,
  target: () => inPeek(`.menu:not([hidden]) [data-item="${id}"]`),
  side: 'right',
} as const);
const strip = around(2, '.dots');
const thumbnail = around(6, '.stage');

/** The title bar's widest empty stretch: a double-click on a button or the address is theirs. */
function emptyBar(): Rect | undefined {
  const [bar, forward, address, float, reload, more] =
    ['.actions', '[data-action="forward"]', '.address', '[data-action="minimize"]', '.reload', '.more'].map(inPeek);
  if (!bar) return undefined;
  const gap = (from?: Rect, to?: Rect) => {
    if (!from || !to) return undefined;
    const left = from.left + from.width + 4;
    return { left, top: bar.top + 3, width: to.left - left - 4, height: bar.height - 6 };
  };
  // A narrow peek has no address, only one stretch in the middle.
  const gaps = address ? [gap(forward, address), gap(address, float)] : [gap(reload, more)];
  return gaps.filter((rect) => rect != null && rect.width > 16).sort((a, b) => b!.width - a!.width)[0];
}

const SHEET: PeekPose = { mode: 'sheet', compact: false, menu: false };
const STRIP: PeekPose = { mode: 'sheet', compact: true };
const FLOATING: PeekPose = { mode: 'floating', compact: false, menu: false };

/** After the peek is open: the whole of it first, then what it can do. */
export const STEPS: Step[] = [
  {
    start: { mode: 'sheet', menu: false },
    card: {
      title: 'This is a peek',
      detail: 'The real page, open over the one you were reading. Scroll it and follow its links. Your page stays where it was.',
      target: wholePeek,
      side: 'right',
    },
  },
  {
    start: SHEET,
    card: {
      title: 'Browse in it like in a tab',
      detail: 'Go back and forward, reload, or click the address to select it.',
      target: around(3, '[data-action="back"]', '[data-action="forward"]', '.address'),
      side: 'bottom',
    },
  },
  {
    start: SHEET,
    task: {
      title: 'Open the menu',
      detail: 'Click the three dots.',
      done: { ...SHEET, menu: true },
      target: around(3, '.more'),
      side: 'bottom',
    },
    card: {
      title: 'Take the page with you',
      detail: 'Copy the link, or open the page in a tab of its own. Arc Peek’s settings are here too.',
      target: either(around(0, '.menu:not([hidden])'), around(3, '.more')),
      side: 'right',
    },
  },
  {
    start: SHEET,
    task: {
      title: 'Make it the size you like',
      detail: 'Drag this side. The other side, the bottom and the corners work too, and your next peeks open at that size.',
      done: 'dragged',
      target: around(2, '.handle-right'),
      side: 'left',
    },
  },
  {
    start: SHEET,
    task: {
      title: 'Give the page more room',
      detail: 'Double-click the title bar here to fold it away.',
      done: STRIP,
      item: { id: 'compact', label: 'Compact title bar' },
      target: either(emptyBar, around(0, '.actions')),
      side: 'bottom',
    },
  },
  {
    start: { ...STRIP, menu: false },
    task: {
      title: 'Bring the title bar back',
      detail: 'Double-click the strip. A single click opens the menu.',
      done: { mode: 'sheet', compact: false },
      item: { id: 'compact', label: 'Show title bar' },
      target: strip,
      side: 'bottom',
    },
  },
  {
    start: SHEET,
    task: {
      title: 'Float the peek',
      detail: 'Click this button to turn it into a small window. The three-dot menu has it too.',
      done: { mode: 'floating' },
      item: { id: 'mode', label: 'Float in a corner' },
      target: button('minimize'),
      side: 'bottom',
    },
  },
  {
    start: FLOATING,
    task: {
      title: 'Keep it open while you read',
      detail: 'Drag it by its title bar, out of your way. The page behind it works again.',
      done: 'dragged',
      target: either(emptyBar, around(0, '.actions')),
      side: 'bottom',
    },
  },
  {
    start: FLOATING,
    task: {
      title: 'Set it aside for later',
      detail: 'Double-click this border, or any other, to shrink the peek into the corner.',
      done: { mode: 'mini' },
      target: border,
      side: 'left',
    },
  },
  {
    start: { mode: 'mini' },
    task: {
      title: 'Open another one',
      detail: (settings) => `${howToOpen(settings)}. Up to four peeks can stay open on a page.`,
      done: { mode: 'sheet' },
      show: () => openLink(1),
      target: () => linkRect(1),
      side: 'bottom',
    },
  },
  {
    start: { mode: 'sheet', menu: false },
    task: {
      title: 'Close it',
      detail: 'Click the X or press Esc. You’re back on your page, with no extra tab.',
      done: { mode: 'mini' },
      item: { id: 'close', label: 'Close peek' },
      show: closePeek,
      target: either(button('close'), strip),
      side: 'bottom',
    },
  },
  {
    start: { mode: 'mini' },
    task: {
      title: 'The first one is still here',
      detail: 'Click it to get it back.',
      done: { mode: 'floating' },
      target: thumbnail,
      side: 'bottom',
    },
    card: {
      title: 'Pick up where you left off',
      detail: 'It’s the same page, as you left it. It stays open after the tour, so play around.',
      target: wholePeek,
      side: 'left',
    },
    // The peek the step before closes is gone.
    back: 2,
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

export function openLink(index: number) {
  const link = practiceLink(index)!;
  openPeek(link.href, link.getBoundingClientRect());
}

/** Follows the user's own settings: any of the triggers may be off. */
function howToOpen(settings: Settings) {
  if (settings.holdToPeek) return 'Press this link and hold';
  if (settings.modifierClick) return `${settings.clickModifier === 'alt' ? 'Alt' : 'Shift'}+click this link`;
  return 'Right-click this link and choose “Peek link”';
}

/** With no peek open. */
export function openCard(settings: Settings, again: boolean): Card {
  const at = { side: 'bottom', target: () => linkRect(0) } as const;
  const how = howToOpen(settings);
  if (again) return { ...at, title: 'The peek is closed', detail: `${how} to open it again and carry on.` };
  const until = settings.holdToPeek ? `${how} until the ring fills.` : `${how}.`;
  return { ...at, title: 'Look inside a link', detail: `You don’t have to leave the page. ${settings.holdToPeek && settings.holdStyle !== 'ring' ? `${how} until it opens.` : until}` };
}
