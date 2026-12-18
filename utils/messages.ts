import type { Settings } from './settings';

export type PageAction = { type: 'reload' } | { type: 'stop' }
  | { type: 'traverse'; key: string; delta: number } | { type: 'replace'; url: string }
  /** A step to the document showing now (a modal's entry): reload it without the step's state. */
  | { type: 'restate'; url: string };
export interface PageState {
  url: string;
  /** Present once the page's content script can handle commands. */
  history?: {
    key?: string; back?: string; forward?: string; replace?: boolean;
    /**
     * True: the page is about to replace this entry with a new address, which
     * counts as a new step. False: that replacement failed.
     */
    push?: boolean;
    /** The page itself added this entry natively (a same-URL pushState). */
    pushed?: boolean;
  };
}

export interface TileState {
  mode: 'floating' | 'mini';
  box: Pick<DOMRect, 'x' | 'y' | 'width' | 'height'>;
  corner: { right: boolean; bottom: boolean };
  /** A thumbnail's place in its corner's stack (see TileLayout): lower sits nearer the corner. */
  arrival?: number;
  /** The corner the thumbnail was shrunk into: expanding there puts the tile back where it was. */
  shrunkTo?: { right: boolean; bottom: boolean };
}

export interface FloatingPeek extends TileState {
  url: string;
  history: { urls: string[]; index: number };
}

/** A tile saved for the tab's next document; `peekId` is the peek that last showed it. */
export interface SavedTile extends FloatingPeek {
  peekId: string;
}

/**
 * Most floating tiles one tab keeps open: each holds a live page and a header
 * rule. Floating one more closes the tile used least recently.
 */
export const MAX_TILES = 4;

/** Messages sent from content scripts and extension pages to the background. */
export type ToBackground =
  /** The tab's saved tiles, back to front. */
  | { type: 'peek:restore' }
  /** `front`: the tile was brought to the front, so it restores on top. */
  | { type: 'peek:save'; peekId: string; state: FloatingPeek | null; front?: boolean }
  | { type: 'peek:page'; state: PageState }
  /** From a page in a peek: it took focus, so its tile comes to the front. */
  | { type: 'peek:focus' }
  /** From the page a peek shows: run the page-world half of keeping it out of the tab's history. */
  | { type: 'peek:page-world' }
  /** From the page a peek shows: its own history.back(), forward() or go(delta). */
  | { type: 'peek:traverse'; delta: number }
  | { type: 'peek:control'; peekId: string; action: PageAction }
  /**
   * Peek `peekId` is about to load `url`: let frames in this tab ignore
   * anti-framing headers. Resolves false if that failed. `restore`: the id
   * of the saved tile it reopens (see SavedTile), whose snapshot it takes over.
   */
  | { type: 'peek:prepare'; peekId: string; url: string; restore?: string }
  /** Peek `peekId` has closed. */
  | { type: 'peek:release'; peekId: string }
  /** A link was triggered in a sub-frame; open it from the tab's top frame. */
  /** `instant`: opened from the keyboard, so it appears without animating. */
  | { type: 'peek:relay-open'; url: string; instant?: boolean }
  /** Escape was pressed inside a peek (focus was inside the previewed page). */
  | { type: 'peek:escape' }
  /** From the peek page, before it loads the site: is it the real frame of an open peek? */
  | { type: 'peek:verify' }
  /** From the peek page: an http:// link upgraded to https:// still hasn't shown anything. */
  | { type: 'peek:upgrade-timeout' }
  /** Sent by a previewed page that hid itself because it is framed. */
  | { type: 'peek:frame-blank' }
  /** Open the URL in a small popup window instead of an in-page peek. */
  | { type: 'peek:open-window'; url: string }
  /** From the peek's menu: open the settings page (content scripts can't). */
  | { type: 'peek:options' }
  /**
   * Escape in a top frame with no peek open: if this is a fallback peek
   * window, close it. Resolves false when it isn't one.
   */
  | { type: 'peek:window-escape' }
  /**
   * How deep inside a peek the sender's frame is (0: the page the peek shows),
   * or null. Used when the frame cannot identify its ancestors locally.
   */
  | { type: 'peek:depth' }
  /** From a page shown in a peek: the colour it paints, for the next peek of its site to start on. */
  | { type: 'peek:surface'; color: string }
  /** Save a settings change. The background is the only writer. */
  | { type: 'settings:update'; patch: Partial<Settings> };

/** From the background to the peek page of peek `peekId`: load `url` in its frame, as a replacement. */
export type ToPeekPage = { type: 'peek:replace-site'; peekId: string; url: string };

/** Messages the background sends to a tab's content scripts. */
export type ToContent =
  | { type: 'peek:page'; peekId: string; state: PageState }
  /** The page the peek shows started or finished loading a document. */
  /** `failed`: the address of a navigation that ended without a new page. */
  | { type: 'peek:loading'; peekId: string; loading: boolean; failed?: string }
  | { type: 'peek:control'; action: PageAction }
  | { type: 'peek:open'; url: string; instant?: boolean }
  /** Escape inside the page of peek `peekId` (or, without one, the top peek). */
  | { type: 'peek:close-top'; peekId?: string }
  /** The page of peek `peekId` called history.go(delta) (or back, forward): walk the peek's history. */
  | { type: 'peek:traverse'; peekId: string; delta: number }
  /** Focus moved into the page of peek `peekId`. */
  | { type: 'peek:front'; peekId: string }
  | { type: 'peek:blocked'; peekId: string; url: string }
  | { type: 'peek:hovered' }
  /** The peek's page was handled elsewhere (a download, a mailto: link): close it quietly. */
  | { type: 'peek:dismiss'; peekId: string }
  /** The site refused once, maybe from a stale copy its service worker kept: load it again. */
  | { type: 'peek:retry'; peekId: string }
  /**
   * The host page's frame-src refused a page that direct peek `peekId`'s
   * frame went on to (see PeekView.reframe): load `url` in a new frame.
   */
  | { type: 'peek:reframe'; peekId: string; url: string };

export function sendToBackground<T = unknown>(message: ToBackground): Promise<T> {
  return browser.runtime.sendMessage(message);
}

export const PEEK_PAGE_PATH = '/peek.html';

/**
 * Marks the iframe of a peek that shows the site directly. The page inside
 * reads it through window.frameElement to know it is in a peek.
 */
export const DIRECT_PEEK_ATTR = 'data-arc-peek';

/**
 * `surface`: the colour to show while the page loads (see utils/surfaces.ts).
 * `direct`: the peek page only stands in until the peek's frame is pointed at
 * the site itself (see PeekView.direct; Firefox only).
 */
export function peekPageUrl(url: string, peekId: string, surface: string | null, direct = false) {
  const params = new URLSearchParams({ u: url, id: peekId });
  if (surface) params.set('bg', surface);
  if (direct) params.set('direct', '1');
  return `${browser.runtime.getURL(PEEK_PAGE_PATH)}?${params}`;
}
