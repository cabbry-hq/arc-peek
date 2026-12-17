import type { FloatingPeek, PageAction, PageState } from '@/utils/messages';

type Entry = { url: string; key?: string };
type Direction = 'back' | 'forward';

/** The preview's history spans origins. A native key is only a shortcut to
 * an entry that still exists in the current frame's Navigation API. */
export class PeekHistory {
  private entries: Entry[] = [];
  private index = -1;
  private replacing?: number;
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
  // and so can one across an entry another peek's page added. Keep the URLs,
  // but never traverse to a key from before that boundary.
  hostEntryChanged() {
    for (const entry of this.entries) entry.key = undefined;
  }

  /** True when the page added an entry to the tab's history. */
  update({ url, history }: PageState) {
    this.page = history;
    // webNavigation supplies the address before the new page's script starts.
    // Record it once we have the key, so reloads and pageshow are idempotent.
    if (!history) return false;
    let added = false;
    const { key } = history;
    const current = this.entries[this.index];
    const known = key ? this.entries.findIndex((entry) => entry.key === key) : -1;
    if (this.replacing !== undefined) {
      // location.replace can reuse the outgoing key. It now belongs to the
      // destination, including when the server redirected the request.
      if (known >= 0) this.entries[known]!.key = undefined;
      this.index = this.replacing;
      this.replacing = undefined;
    } else if (known >= 0) {
      this.index = known;
    } else if (!current || (!history.replace && (current.url !== url || (key && current.key)))) {
      // A new entry (even pushState to the same URL) discards Forward.
      this.index++;
      this.entries.length = this.index;
      added = true;
    }
    this.entries[this.index] = { url, key };
    return added;
  }

  cancel() {
    this.replacing = undefined;
  }

  private target(direction: Direction) {
    return this.index + (direction === 'back' ? -1 : 1);
  }

  canGo(direction: Direction) {
    return !!this.page && !!this.entries[this.target(direction)];
  }

  go(direction: Direction): PageAction | undefined {
    if (!this.canGo(direction) || this.replacing !== undefined) return;
    const target = this.target(direction);
    const { key, url } = this.entries[target]!;
    if (key && key === this.page?.[direction]) return { type: 'traverse', key };
    this.replacing = target;
    return { type: 'replace', url };
  }
}
