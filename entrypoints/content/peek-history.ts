import type { FloatingPeek, PageAction, PageState } from '@/utils/messages';

/**
 * `crossed`: another history (the host page's, or another peek's) changed
 * while this entry showed. A native step from here, either way, would move
 * that history instead of this page.
 */
type Entry = { url: string; key?: string; crossed?: boolean };
type Direction = 'back' | 'forward';

/** The preview's history spans origins. A native key is only a shortcut to
 * an entry that still exists in the current frame's Navigation API. */
export class PeekHistory {
  private entries: Entry[] = [];
  private index = -1;
  private replacing?: number;
  /** The page replaced its entry for what would have been a new one (see keepOutOfTabHistory). */
  private pushing = false;
  private page?: PageState['history'];

  constructor(saved?: FloatingPeek['history']) {
    if (!saved || saved.index < 0) return;
    // Keys from the previous iframe are meaningless in the new document.
    this.entries = saved.urls.map((url) => ({ url }));
    this.index = this.replacing = saved.index;
  }

  snapshot() {
    return { urls: this.entries.map(({ url }) => url), index: this.index };
  }

  // A native traversal across a host pushState can rewind both documents,
  // and so can one across an entry another peek's page added. Steps this page
  // adds afterwards (a same-URL modal) are its own and stay native; the step
  // back across the boundary becomes a replacement. A step still pending
  // lands after the boundary too.
  hostEntryChanged() {
    for (const at of [this.index, this.replacing]) {
      const entry = at === undefined ? undefined : this.entries[at];
      if (entry) entry.crossed = true;
    }
  }

  /** True when the page added an entry to the tab's history. */
  update({ url, history }: PageState) {
    this.page = history;
    // webNavigation supplies the address before the new page's script starts.
    // Record it once we have the key, so reloads and pageshow are idempotent.
    if (!history) return false;
    let added = false;
    let fresh = false;
    const { key } = history;
    const current = this.entries[this.index];
    // The page still showing added a step of its own: a step still pending
    // (Back to a page that answered 204) never came.
    if (history.pushed) this.replacing = undefined;
    if (history.push) {
      // From the page still showing (not the one Back or Forward is loading):
      // a new step, and the pending one never came (a 204, a failed load).
      const target = this.replacing === undefined ? undefined : this.entries[this.replacing];
      if (target && current && url === current.url && url !== target.url) this.replacing = undefined;
      this.pushing = this.replacing === undefined;
    }
    else if (history.push === false) this.pushing = false;
    const known = key ? this.entries.findIndex((entry) => entry.key === key) : -1;
    if (this.pushing && current && current.url !== url) {
      // A replacement standing in for a new entry: forward is discarded as
      // usual, and the reused key belongs to the new step only.
      this.pushing = false;
      if (key) for (const entry of this.entries) if (entry.key === key) entry.key = undefined;
      this.index++;
      this.entries.length = this.index;
      fresh = true;
    } else if (this.replacing !== undefined) {
      // location.replace can reuse the outgoing key. It now belongs to the
      // destination, including when the server redirected the request.
      if (known >= 0) this.entries[known]!.key = undefined;
      this.index = this.replacing;
      this.replacing = undefined;
      this.pushing = false;
    } else if (known >= 0) {
      this.index = known;
    } else if (!current || (!history.replace && (current.url !== url || (key && current.key)))) {
      // A new entry (even pushState to the same URL) discards Forward.
      this.index++;
      this.entries.length = this.index;
      added = fresh = true;
    }
    // An entry updated in place keeps its mark (see hostEntryChanged).
    const kept = fresh ? undefined : this.entries[this.index];
    this.entries[this.index] = { url, key, ...(kept?.crossed && { crossed: true }) };
    return added;
  }

  /**
   * A navigation to `url` ended without a page (a 204, a download, an error).
   * If it was the step Back or Forward started, that step never happened; a
   * replacement expected to stand for a new step won't come either.
   */
  failed(url: string) {
    const target = this.replacing === undefined ? undefined : this.entries[this.replacing];
    if (target && withoutHash(target.url) === withoutHash(url)) this.replacing = undefined;
    this.pushing = false;
  }

  cancel() {
    this.replacing = undefined;
    this.pushing = false;
  }

  canGo(direction: Direction | number) {
    const delta = typeof direction === 'number' ? direction : direction === 'back' ? -1 : 1;
    return !!this.page && delta !== 0 && !!this.entries[this.index + delta];
  }

  /**
   * `direction`: a button, or the page's own history.go(delta). A step still
   * pending is superseded, not waited for: a step that never commits (a 204,
   * a failed load) would otherwise hold the buttons for good.
   */
  go(direction: Direction | number): PageAction | undefined {
    if (!this.canGo(direction)) return;
    const delta = typeof direction === 'number' ? direction : direction === 'back' ? -1 : 1;
    const target = this.index + delta;
    const { key, url } = this.entries[target]!;
    const adjacent = delta === -1 ? this.page?.back : delta === 1 ? this.page?.forward : undefined;
    // Native: by delta, not key, since a key names the entry's first step in
    // the tab's history, from before any host entry that came after it. Either
    // way lands on `target` (the page may still replace instead, see controlPage).
    this.replacing = target;
    this.pushing = false;
    if (key && !this.entries[this.index]?.crossed && key === adjacent) return { type: 'traverse', key, delta };
    // The same document (a modal's entry, a #fragment): a replacement would
    // keep the step's state, or load nothing at all.
    const current = this.entries[this.index];
    if (current && withoutHash(current.url) === withoutHash(url)) return { type: 'restate', url };
    return { type: 'replace', url };
  }
}

function withoutHash(url: string) {
  const hash = url.indexOf('#');
  return hash === -1 ? url : url.slice(0, hash);
}
