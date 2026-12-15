import type { Settings } from './settings';

/** Messages sent from content scripts and extension pages to the background. */
export type ToBackground =
  /**
   * Peek `peekId` is about to load: let frames in this tab ignore anti-framing
   * headers. Resolves false if that failed.
   */
  | { type: 'peek:prepare'; peekId: string }
  /** Peek `peekId` has closed. */
  | { type: 'peek:release'; peekId: string }
  /** A link was triggered in a sub-frame; open it from the tab's top frame. */
  /** `instant`: opened from the keyboard, so it appears without animating. */
  | { type: 'peek:relay-open'; url: string; instant?: boolean }
  /** Escape was pressed inside a peek (focus was inside the previewed page). */
  | { type: 'peek:escape' }
  /** From the peek page: an http:// link upgraded to https:// still hasn't shown anything. */
  | { type: 'peek:upgrade-timeout' }
  /** Sent by a previewed page that hid itself because it is framed. */
  | { type: 'peek:frame-blank' }
  /** Open the URL in a small popup window instead of an in-page peek. */
  | { type: 'peek:open-window'; url: string }
  /**
   * Escape in a top frame with no peek open: if this is a fallback peek
   * window, close it. Resolves false when it isn't one.
   */
  | { type: 'peek:window-escape' }
  /**
   * How deep inside a peek the sender's frame is (0: the page the peek shows),
   * or null. Firefox only: Chrome reads it from location.ancestorOrigins.
   */
  | { type: 'peek:depth' }
  /** From a page shown in a peek: the colour it paints, for the next peek of its site to start on. */
  | { type: 'peek:surface'; color: string }
  /** Save a settings change. The background is the only writer. */
  | { type: 'settings:update'; patch: Partial<Settings> };

/** Messages the background sends to a tab's content scripts. */
export type ToContent =
  | { type: 'peek:open'; url: string; instant?: boolean }
  | { type: 'peek:close-top' }
  | { type: 'peek:blocked'; peekId: string; url: string }
  | { type: 'peek:hovered' }
  /** The peek's page was handled elsewhere (a download, a mailto: link): close it quietly. */
  | { type: 'peek:dismiss'; peekId: string };

export function sendToBackground<T = unknown>(message: ToBackground): Promise<T> {
  return browser.runtime.sendMessage(message);
}

export const PEEK_PAGE_PATH = '/peek.html';

/** `surface`: the colour to show while the page loads (see utils/surfaces.ts). */
export function peekPageUrl(url: string, peekId: string, surface: string | null) {
  const params = new URLSearchParams({ u: url, id: peekId });
  if (surface) params.set('bg', surface);
  return `${browser.runtime.getURL(PEEK_PAGE_PATH)}?${params}`;
}
