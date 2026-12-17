import type { ContentScriptContext } from '#imports';

/**
 * Thin, quiet scrollbars for the page a peek shows, like Firefox's default
 * ones (Firefox needs nothing). The page's own scrollbar design always wins:
 *
 * - The rule has zero specificity (`:where`), so any `scrollbar-width` or
 *   `scrollbar-color` the site sets beats it.
 * - Chrome switches off a site's `::-webkit-scrollbar` styling on any element
 *   that has `scrollbar-width` or `scrollbar-color`, even from our rule. So
 *   once the page has loaded we look for that styling, and if it's there the
 *   rule goes.
 */
const CSS = `:where(*) {
  scrollbar-width: thin;
  scrollbar-color: rgb(128 128 128 / 0.55) transparent;
}`;

export function modernScrollbars(ctx: ContentScriptContext) {
  if (import.meta.env.FIREFOX) return;
  const style = document.createElement('style');
  style.textContent = CSS;
  // At document_start, before the page's own styles: on equal footing,
  // anything the page writes later comes after it and wins.
  (document.head ?? document.documentElement).prepend(style);

  const check = () => {
    if (!ctx.isValid || !style.isConnected) return;
    if (hasWebkitScrollbars()) style.remove();
  };
  if (document.readyState === 'complete') check();
  else ctx.addEventListener(window, 'load', check);
  ctx.onInvalidated(() => style.remove());
}

/** The page styles scrollbars the old WebKit way. */
function hasWebkitScrollbars(): boolean {
  return styledProbeDiffers() || readableSheetsMention();
}

/**
 * A scroll box on the page next to the same box in a shadow root, which the
 * page's global `::-webkit-scrollbar` rules can't reach. Different scrollbar
 * sizes mean the page restyled them.
 */
function styledProbeDiffers(): boolean {
  const probeCss = 'position:fixed;top:-200px;left:0;width:100px;height:100px;overflow:scroll;visibility:hidden;'
    // Our own rule would switch the WebKit styling off on the probe too.
    + 'scrollbar-width:auto!important;scrollbar-color:auto!important;';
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
function readableSheetsMention(): boolean {
  for (const sheet of Array.from(document.styleSheets)) {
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
