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
 * - A site styling `::-webkit-scrollbar` itself would mix with our rules. Once
 *   the page has loaded (and when it adds stylesheets later) we look for that
 *   styling: on the elements it targets our layer undoes itself, and a design
 *   for every scrollbar (or one we can't pin down) makes our rules go.
 *
 * Unlike Firefox's, Chrome's styled scrollbars can't overlay the content: the
 * 12px gutter stays (thinner than Chrome's own 15px). Nor can they animate:
 * a fade through a transitioned custom property on every element worked but
 * doubled the cost of restyling a large page, so changes are instant. Neutral grey
 * with alpha reads on light and dark sites alike, whether or not they declare
 * a color-scheme.
 */
const THUMB = 'rgb(127 127 127 / 0.6)';
const CSS = `@property --arc-peek-hover { syntax: '*'; inherits: false; }
@layer arc-peek-scrollbars {
  /* Chrome redraws a styled scrollbar only when its box's own style changes,
     and starting to match :hover isn't enough. Not inherited, so every box
     changes as the pointer enters it, nested or not, and nothing else does. */
  :where(*):hover { --arc-peek-hover: 1; }
  /* The page's own scrollbar takes its style from <body>, which isn't
     hovered while the pointer is on that scrollbar: <html> still is. */
  :where(:root:hover) > :where(body) { --arc-peek-hover: 1; }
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
  :hover::-webkit-scrollbar-thumb,
  :where(:root:hover) > :where(body)::-webkit-scrollbar-thumb { background-color: ${THUMB}; }
  ::-webkit-scrollbar-thumb:hover { border-width: 2px; background-color: rgb(127 127 127 / 0.75); }
  ::-webkit-scrollbar-thumb:active { border-width: 2px; background-color: rgb(127 127 127 / 0.95); }
  @media (hover: none) {
    ::-webkit-scrollbar-thumb { background-color: ${THUMB}; }
  }
}`;

export function modernScrollbars(ctx: ContentScriptContext) {
  // Not in an XML or SVG document: no HTML elements there to style or probe.
  if (import.meta.env.FIREFOX || !(document.documentElement instanceof HTMLElement)) return;
  const style = document.createElement('style');
  style.textContent = CSS;
  // At document_start, before the page's own styles, so our layer is the
  // first declared and the lowest.
  (document.head ?? document.documentElement).prepend(style);

  const check = () => {
    const sheet = style.sheet;
    if (!ctx.isValid || !style.isConnected || !sheet) return;
    sheet.disabled = true; // measure the page without us
    const everywhere = styledProbeDiffers();
    sheet.disabled = false;
    const scoped = everywhere ? null : siteScrollbarSelectors(sheet);
    if (!scoped) {
      style.remove();
      later.disconnect();
      return;
    }
    const css = CSS + stepAsideFor(scoped);
    if (style.textContent !== css) style.textContent = css;
  };
  // Single-page apps add stylesheets as they navigate. Only <head> is
  // watched, so the page's own DOM churn costs nothing.
  let pending = 0;
  const later = new MutationObserver((records) => {
    if (pending || !records.some(({ addedNodes }) => Array.from(addedNodes).some(isStylesheet))) return;
    pending = window.setTimeout(() => {
      pending = 0;
      check();
    }, 500);
  });
  const watchHead = () => {
    if (document.head) later.observe(document.head, { childList: true });
  };
  if (document.head) watchHead();
  else ctx.addEventListener(document, 'DOMContentLoaded', watchHead, { once: true });
  if (document.readyState === 'complete') check();
  else ctx.addEventListener(window, 'load', check);
  ctx.onInvalidated(() => {
    later.disconnect();
    clearTimeout(pending);
  });
  ctx.onInvalidated(() => style.remove());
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
  // In <body>: page rules written as `body ::-webkit-scrollbar` reach it too.
  (document.body ?? document.documentElement).append(light, host);
  const size = (el: HTMLElement) => `${el.offsetWidth - el.clientWidth}x${el.offsetHeight - el.clientHeight}`;
  const differs = size(light) !== size(dark);
  light.remove();
  host.remove();
  return differs;
}

const isStylesheet = (node: Node) =>
  node instanceof HTMLStyleElement || (node instanceof HTMLLinkElement && /\bstylesheet\b/i.test(node.rel));

/** Our layer undoes itself on these elements: back to the browser's own, under the site's. */
function stepAsideFor(selectors: string[]): string {
  if (selectors.length === 0) return '';
  // :is() forgives a selector it can't parse; :not(#…) outranks every rule above.
  const element = `:is(${selectors.join(', ')}):not(#arc-peek-none)`;
  const parts = ['', '-thumb', '-track', '-track-piece', '-button', '-corner', '-resizer']
    .map((part) => `${element}::-webkit-scrollbar${part}`);
  return `\n@layer arc-peek-scrollbars {\n  ${parts.join(',\n  ')} { all: revert-layer; }\n}`;
}

const STATES = /:(?:hover|active|focus|focus-within|focus-visible|window-inactive)\b/g;

/**
 * The elements the page's readable sheets give their own WebKit scrollbars
 * (`.list::-webkit-scrollbar`), or null when a rule reaches every element or
 * can't be pinned to one. Cross-origin sheets without CORS can't be read.
 */
function siteScrollbarSelectors(ours: CSSStyleSheet): string[] | null {
  const found = new Set<string>();
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet === ours) continue;
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules; // cross-origin sheets throw
    } catch {
      continue;
    }
    // A large site has tens of thousands of rules: read each sheet once,
    // again only if it grew (CSS-in-JS libraries insert rules as they go).
    let seen = scanned.get(sheet);
    if (!seen || seen.length !== rules.length) {
      seen = { length: rules.length, selectors: scan(rules) };
      scanned.set(sheet, seen);
    }
    if (!seen.selectors) return null;
    for (const selector of seen.selectors) found.add(selector);
  }
  return [...found];
}

const scanned = new WeakMap<CSSStyleSheet, { length: number; selectors: string[] | null }>();

function scan(rules: CSSRuleList): string[] | null {
  const found = new Set<string>();
  // `parent`: the elements of the rule these are nested in, for their `&`.
  const visit = (rules: CSSRuleList, parent: string | null): boolean => {
    for (const rule of Array.from(rules)) {
      const nested = (rule as CSSGroupingRule).cssRules;
      let inside = parent;
      if (rule instanceof CSSStyleRule) {
        if (rule.selectorText.includes('::-webkit-scrollbar')) {
          const elements = scrollbarElements(rule.selectorText, parent);
          if (!elements) return false;
          for (const element of elements) found.add(element);
        }
        if (nested?.length) {
          const { text, restore } = hideLiterals(rule.selectorText);
          inside = restore(resolve(text, parent)) || '*';
        }
      }
      // @media, @supports, @layer, @container and nested rules.
      if (nested?.length && !visit(nested, inside)) return false;
    }
    return true;
  };
  return visit(rules, null) ? [...found] : null;
}

/** The elements whose scrollbars a selector list styles, or null for every element. */
function scrollbarElements(selectorText: string, parent: string | null): string[] | null {
  const { text, restore } = hideLiterals(selectorText);
  const elements: string[] = [];
  for (const selector of splitList(text)) {
    const at = selector.indexOf('::-webkit-scrollbar');
    if (at < 0) continue;
    let prefix = selector.slice(0, at);
    // `.list ::-webkit-scrollbar`: every element inside the list.
    if (/[\s>+~]$/.test(prefix)) prefix += '*';
    const element = resolve(prefix, parent);
    if (!element || element === '*' || (!parent && element.includes('&'))) return null;
    elements.push(restore(element));
  }
  return elements;
}

/** A selector in any state (hovered or not), its `&` replaced by the rule it is nested in. */
function resolve(selector: string, parent: string | null): string {
  const element = selector.replace(STATES, '').trim();
  return parent ? element.replace(/&/g, () => `:is(${parent})`) : element;
}

/** An escaped character (`\:`, `\31 `) or a quoted string. */
const LITERALS = /\\(?:[0-9a-f]{1,6}\s?|.)|"(?:\\.|[^"\\])*"/gis;

/**
 * A selector with its escapes and strings swapped for placeholders, so that
 * only syntax is matched. Tailwind's `[&::-webkit-scrollbar]:hidden` is one
 * class, `.\[\&\:\:-webkit-scrollbar\]\:hidden`: its `&` nests nothing.
 */
function hideLiterals(selector: string) {
  const literals: string[] = [];
  return {
    text: selector.replace(LITERALS, (literal) => `\uE000${literals.push(literal) - 1}\uE001`),
    restore: (text: string) => text.replace(/\uE000(\d+)\uE001/g, (_, i) => literals[Number(i)] ?? ''),
  };
}

/** A selector list split at its top-level commas, not those inside :is() and the like. */
function splitList(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(list.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(list.slice(start).trim());
  return parts;
}
