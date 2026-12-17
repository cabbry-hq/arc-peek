import type { ContentScriptContext } from '#imports';

/**
 * Scrollbars for the page a peek shows, behaving like Firefox's overlay ones
 * (Firefox needs nothing): no arrow buttons, nothing drawn until the pointer
 * is over the scroll box, a faint track while the pointer is on the strip,
 * a thin rounded thumb that grows under the pointer and darkens while dragged.
 * A 12px strip like Firefox's GTK theme; a 4px thumb at rest, 8px on hover,
 * centred with equal insets so both ends stay fully round.
 *
 * The page's own scrollbar design always wins:
 *
 * - The rules sit in a cascade layer, which loses to every unlayered rule
 *   the page writes, whatever its specificity, and to the page's own layers
 *   (ours is declared first, at document_start).
 * - Chrome ignores `::-webkit-scrollbar` on any element with `scrollbar-width`
 *   or `scrollbar-color`, so a site using the standard properties keeps them.
 * - A site styling `::-webkit-scrollbar` itself would mix with our rules, so
 *   once the page has loaded we look for that styling, and if it's there our
 *   rules go.
 *
 * Unlike Firefox's, Chrome's styled scrollbars can't overlay the content or
 * fade: the 12px gutter stays (thinner than Chrome's own 15px). Neutral grey
 * with alpha reads on light and dark sites alike, whether or not they declare
 * a color-scheme.
 */
const THUMB = 'rgb(127 127 127 / 0.6)';
const CSS = `@property --arc-peek-hover { syntax: '*'; inherits: false; }
@layer arc-peek-scrollbars {
  /* Chrome redraws a styled scrollbar only when its box's own style changes,
     and starting to match :hover isn't enough. Not inherited, so every box
     changes as the pointer enters it, nested or not. */
  :where(*):hover { --arc-peek-hover: 1; }
  ::-webkit-scrollbar { width: 12px; height: 12px; background: transparent; }
  ::-webkit-scrollbar-button { display: none; }
  ::-webkit-scrollbar-corner { background: transparent; }
  /* Blink matches track:hover over the whole strip, thumb included. */
  ::-webkit-scrollbar-track { border-radius: 999px; background: transparent; }
  ::-webkit-scrollbar-track:hover,
  ::-webkit-scrollbar-track:active { background: rgb(127 127 127 / 0.12); }
  /* Equal borders: one wider than the 6px outer radius squares off the
     thumb's inner corners. */
  ::-webkit-scrollbar-thumb {
    border: 4px solid transparent;
    border-radius: 999px;
    background: transparent padding-box;
  }
  ::-webkit-scrollbar-thumb:vertical { min-height: 40px; }
  ::-webkit-scrollbar-thumb:horizontal { min-width: 40px; }
  :hover::-webkit-scrollbar-thumb { background-color: ${THUMB}; }
  ::-webkit-scrollbar-thumb:hover { border-width: 2px; background-color: rgb(127 127 127 / 0.75); }
  ::-webkit-scrollbar-thumb:active { border-width: 2px; background-color: rgb(127 127 127 / 0.95); }
  @media (hover: none) {
    ::-webkit-scrollbar-thumb { background-color: ${THUMB}; }
  }
}`;

export function modernScrollbars(ctx: ContentScriptContext) {
  if (import.meta.env.FIREFOX) return;
  const style = document.createElement('style');
  style.textContent = CSS;
  // At document_start, before the page's own styles, so our layer is the
  // first declared and the lowest.
  (document.head ?? document.documentElement).prepend(style);

  const check = () => {
    const sheet = style.sheet;
    if (!ctx.isValid || !style.isConnected || !sheet) return;
    sheet.disabled = true; // measure the page without us
    const theirs = hasWebkitScrollbars(sheet);
    sheet.disabled = false;
    if (theirs) style.remove();
  };
  if (document.readyState === 'complete') check();
  else ctx.addEventListener(window, 'load', check);
  ctx.onInvalidated(() => style.remove());
}

/** The page styles scrollbars the old WebKit way. */
function hasWebkitScrollbars(ours: CSSStyleSheet): boolean {
  return styledProbeDiffers() || readableSheetsMention(ours);
}

/**
 * A scroll box on the page next to the same box in a shadow root, which the
 * page's global `::-webkit-scrollbar` rules can't reach. Different scrollbar
 * sizes mean the page restyled them.
 */
function styledProbeDiffers(): boolean {
  const probeCss = 'position:fixed;top:-200px;left:0;width:100px;height:100px;overflow:scroll;visibility:hidden;';
  const light = document.createElement('div');
  light.style.cssText = probeCss;
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;top:-200px;left:0;visibility:hidden;';
  const dark = document.createElement('div');
  dark.style.cssText = probeCss;
  host.attachShadow({ mode: 'closed' }).append(dark);
  document.documentElement.append(light, host);
  const size = (el: HTMLElement) => `${el.offsetWidth - el.clientWidth}x${el.offsetHeight - el.clientHeight}`;
  const differs = size(light) !== size(dark);
  light.remove();
  host.remove();
  return differs;
}

/** Rules aimed at particular elements (`.list::-webkit-scrollbar`) in the sheets we may read. */
function readableSheetsMention(ours: CSSStyleSheet): boolean {
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet === ours) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules; // cross-origin sheets throw
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if (rule.cssText.includes('::-webkit-scrollbar')) return true;
    }
  }
  return false;
}
