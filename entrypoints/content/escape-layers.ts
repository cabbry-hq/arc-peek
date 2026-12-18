/**
 * Escape inside a peeked page closes one layer at a time: if the page has
 * something open that Escape would dismiss, the page gets the key and the
 * peek stays. Read from what the page shows, not from preventDefault, which
 * many sites call on every Escape.
 */

/** Two presses this close together always close the peek. */
const DOUBLE_PRESS_MS = 450;
let lastPress = 0;

/** Whether this Escape should close the peek (false: leave it to the page). */
export function escapeClosesPeek(now = Date.now()): boolean {
  const double = now - lastPress < DOUBLE_PRESS_MS;
  lastPress = double ? 0 : now;
  return double || !pageHasOpenLayer();
}

const LAYERS = [
  'dialog[open]',
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(',');

function pageHasOpenLayer(): boolean {
  if (document.fullscreenElement) return true;
  const focused = deepActiveElement();
  for (const el of document.querySelectorAll<HTMLElement>(LAYERS)) {
    // A non-modal dialog that stays up (a cookie banner) takes Escape only
    // while the user is in it.
    if (nonModalDialog(el) && !(focused && containsDeep(el, focused))) continue;
    if (shows(el)) return true;
  }
  try {
    if (document.querySelector(':popover-open')) return true;
  } catch {
    // :popover-open isn't supported here
  }
  if (focused) {
    // A layer the user is in, inside a shadow root the selectors above
    // can't see into (a web component's modal dialog).
    for (let at: Element | null = focused; at; at = ((at.getRootNode() as ShadowRoot).host ?? null)) {
      const layer = at.closest<HTMLElement>(LAYERS);
      if (layer && shows(layer)) return true;
    }
    // An open combobox, menu button or disclosure the user is in.
    if (focused.closest('[aria-expanded="true"]')) return true;
    // Text in a search field: Escape clears it.
    if (
      focused instanceof HTMLInputElement
      && (focused.type === 'search' || focused.getAttribute('role') === 'searchbox' || focused.getAttribute('role') === 'combobox')
      && focused.value !== ''
    ) return true;
  }
  return false;
}

function nonModalDialog(el: HTMLElement): boolean {
  if (el.getAttribute('aria-modal') === 'true') return false;
  if (el instanceof HTMLDialogElement) return !el.matches(':modal');
  return /^(alert)?dialog$/.test(el.getAttribute('role') ?? '');
}

function shows(el: HTMLElement): boolean {
  const visible = el.checkVisibility
    ? el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    : el.getClientRects().length > 0;
  if (!visible) return false;
  const { width, height } = el.getBoundingClientRect();
  return width > 1 && height > 1;
}

/** `node` is inside `el`, through any shadow roots in between. */
function containsDeep(el: Element, node: Node): boolean {
  for (let at: Node | null = node; at; at = (at.getRootNode() as ShadowRoot).host ?? null) {
    if (el.contains(at)) return true;
  }
  return false;
}

export function deepActiveElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}
