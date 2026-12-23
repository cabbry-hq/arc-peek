import type { ContentScriptContext } from '#imports';

/**
 * Scrollbars for the page a peek shows, behaving like Firefox's overlay ones
 * (Firefox needs nothing): no arrow buttons, nothing drawn until the pointer
 * is over the scroll box, a faint track while the pointer is on the strip,
 * a thin rounded thumb that grows under the pointer and darkens while dragged.
 * A 12px strip like Firefox's GTK theme; a 4px thumb at rest, 8px on hover,
 * centred with equal insets so both ends stay fully round.
 *
 * What the page says about its own scrollbars:
 *
 * - A design wins: `scrollbar-width`, or its own `::-webkit-scrollbar` rules.
 *   Ours sit in a cascade layer, which loses to every unlayered rule the page
 *   writes and to the page's own layers (ours is declared first, at
 *   document_start). Our layer undoes itself on the elements the page styles
 *   so the two don't mix; a design for every scrollbar makes our rules go.
 * - Colours alone (`scrollbar-color`) go on our scrollbar. Chrome ignores
 *   `::-webkit-scrollbar` on a box with that property, inherited or not, so we
 *   repeat the page's rules for it in our layer as custom properties and set
 *   the property itself back to auto: `!important` in the first layer beats
 *   everything but an inline `!important`. The colours then cascade, inherit
 *   and change (a theme class, dark mode, :hover) with no script involved.
 *   Chrome ignores the `::-webkit-scrollbar` rules of a page that also sets
 *   `scrollbar-color`, so there ours do too, except where they hide the bar.
 * - Rules we can't read (cross-origin sheets) or repeat (inline styles, both
 *   colours in one variable) are only followed on <html> and <body>, from
 *   their computed style. Other boxes keep Chrome's bar in the page's colours.
 * - Boxes in shadow roots, which no rule of ours reaches, keep Chrome's bar and
 *   no longer inherit the page's colours for it.
 *
 * Unlike Firefox's, Chrome's styled scrollbars can't overlay the content: the
 * 12px gutter stays (thinner than Chrome's own 15px). Nor can they animate:
 * a fade through a transitioned custom property on every element worked but
 * doubled the cost of restyling a large page, so changes are instant. Neutral grey
 * with alpha reads on light and dark sites alike, whether or not they declare
 * a color-scheme.
 */
const LAYER = 'arc-peek-scrollbars';
const PARTS = ['', '-thumb', '-track', '-track-piece', '-button', '-corner', '-resizer'].map((part) => `::-webkit-scrollbar${part}`);

/**
 * The page's thumb colour under the pointer or held: away from its own
 * lightness, as Chrome does, and more solid. A transparent one stays hidden.
 */
const shade = (by: number, solid: number) =>
  `oklch(from var(--arc-peek-thumb) calc(l + clamp(-${by}, (0.6 - l) * 99, ${by})) c h / calc(alpha * ${solid}))`;

/** `sure` is '' or ' !important', to win over rules of the page's. */
const bars = (sure = '') => `
  ::-webkit-scrollbar { width: 12px${sure}; height: 12px${sure}; background: transparent${sure}; }
  ::-webkit-scrollbar-button { display: none${sure}; }
  ::-webkit-scrollbar-corner { background: transparent${sure}; }
  /* Blink matches track:hover over the whole strip, thumb included. */
  ::-webkit-scrollbar-track { border-radius: 999px${sure}; background: transparent${sure}; }
  ::-webkit-scrollbar-track:hover,
  ::-webkit-scrollbar-track:active { background: var(--arc-peek-track, rgb(127 127 127 / 0.12))${sure}; }
  /* Equal borders: one wider than the 6px outer radius squares off the
     thumb's inner corners. */
  ::-webkit-scrollbar-thumb {
    --arc-peek-thumb-hover: ${shade(0.08, 1.25)};
    --arc-peek-thumb-active: ${shade(0.16, 1.5)};
    border: 4px solid transparent${sure};
    border-radius: 999px${sure};
    background: transparent padding-box${sure};
  }
  ::-webkit-scrollbar-thumb:vertical { min-height: 40px${sure}; }
  ::-webkit-scrollbar-thumb:horizontal { min-width: 40px${sure}; }
  :hover::-webkit-scrollbar-thumb,
  :where(:root:hover) > :where(body)::-webkit-scrollbar-thumb { background-color: var(--arc-peek-thumb, rgb(127 127 127 / 0.6))${sure}; }
  ::-webkit-scrollbar-thumb:hover { border-width: 2px${sure}; background-color: var(--arc-peek-thumb-hover, rgb(127 127 127 / 0.75))${sure}; }
  ::-webkit-scrollbar-thumb:active { border-width: 2px${sure}; background-color: var(--arc-peek-thumb-active, rgb(127 127 127 / 0.95))${sure}; }
  @media (hover: none) {
    ::-webkit-scrollbar-thumb { background-color: var(--arc-peek-thumb, rgb(127 127 127 / 0.6))${sure}; }
  }`;

const RULES = `@property --arc-peek-hover { syntax: '*'; inherits: false; }
@property --arc-peek-own-width { syntax: '*'; inherits: false; }
@layer ${LAYER} {
  /* Chrome redraws a styled scrollbar only when its box's own style changes,
     and starting to match :hover isn't enough. Not inherited, so every box
     changes as the pointer enters it, nested or not, and nothing else does. */
  :where(*):hover { --arc-peek-hover: 1; }
  /* The page's own scrollbar takes its style from <body>, which isn't
     hovered while the pointer is on that scrollbar: <html> still is. */
  :where(:root:hover) > :where(body) { --arc-peek-hover: 1; }${bars()}
}`;

/** Milliseconds of reading a page's sheets that may delay its first paint. */
const PAINT_BUDGET = 15;

/** What the page's sheets say about scrollbars. */
interface Styling {
  /** Elements with their own `::-webkit-scrollbar` rules. */
  designed: string[];
  /** Such a rule reaches every element, or can't be pinned to some. */
  everywhere: boolean;
  /** Elements whose scrollbars such a rule hides. */
  hidden: string[];
  /** Elements given a `scrollbar-color` or a `scrollbar-width`. */
  coloured: string[];
  sized: string[];
  /** Those rules again, setting our custom properties. */
  colours: string;
  /** The page's cascade layers, in order. */
  layers: string[];
}

export function modernScrollbars(ctx: ContentScriptContext) {
  // Not in an XML or SVG document: no HTML elements there to style or probe.
  if (import.meta.env.FIREFOX || !(document.documentElement instanceof HTMLElement)) return;
  const style = document.createElement('style');
  style.textContent = RULES;
  // At document_start, before the page's own styles, so our layer is the
  // first declared and the lowest.
  (document.head ?? document.documentElement).prepend(style);
  // The last rule of our sheet, for colours on <html> and <body> that only
  // their computed style tells.
  let rootRule = '';
  // Their inline colours, if that is all they are: then a look at those tells
  // whether anything changed, without lifting our rule (which restyles the page).
  let inline: string | null = null;
  const inlineColours = () => `${document.documentElement.style.scrollbarColor}|${document.body?.style.scrollbarColor}`;

  const giveWay = () => {
    style.remove();
    later.disconnect();
    themes.disconnect();
  };
  const active = () => ctx.isValid && style.isConnected && !!style.sheet;

  /** Fits our rules to the page's sheets. */
  let budget = PAINT_BUDGET;
  const fit = () => {
    if (!active()) return;
    if (document.readyState === 'complete') budget = Infinity;
    const styling = budget > 0 ? readSheets(style.sheet!, performance.now() + budget) : null;
    if (!styling) {
      // Too much to read before the first paint: once is enough to know. The
      // colours on <html> and <body>, where most sites set them, can't wait.
      budget = 0;
      return followRoot();
    }
    const colours = styling.coloured.length > 0;
    let css = RULES + (colours ? recolour(styling) : '');
    // Where the page's colours apply its design doesn't, and the other way round.
    css += stepAsideFor(styling.everywhere ? ['*'] : styling.designed);
    if (styling.everywhere || styling.designed.length > 0) css += overrideDesigns(styling.hidden);
    if (style.textContent !== css) {
      style.textContent = css;
      rootRule = '';
    }
    followRoot();
    if (styling.everywhere && !colours && !rootRule) giveWay();
  };

  /** Takes over a scrollbar-color still in effect on <html> or <body>. */
  const followRoot = () => {
    if (!active() || !COLOURS) return;
    const sheet = style.sheet!;
    // Lifted and put back within one task: never painted.
    if (rootRule) sheet.deleteRule(sheet.cssRules.length - 1);
    const rules: string[] = [];
    let above = '';
    let onlyInline = true;
    for (const element of [document.documentElement, document.body]) {
      if (!element) continue;
      const { scrollbarColor, scrollbarWidth } = getComputedStyle(element);
      if (scrollbarColor === above || scrollbarWidth !== 'auto') continue;
      const colours = splitTop(scrollbarColor, /\s/);
      if (colours.length === 2) {
        above = scrollbarColor;
        onlyInline &&= /^(?!.*var\().+/.test(element.style.scrollbarColor);
        rules.push(`${element.localName}:not(#arc-peek-none) { scrollbar-color: auto !important; --arc-peek-thumb: ${colours[0]} !important; --arc-peek-track: ${colours[1]} !important; }`);
      }
    }
    rootRule = rules.length > 0 ? `@layer ${LAYER} { ${rules.join(' ')} }` : '';
    if (rootRule) sheet.insertRule(rootRule, sheet.cssRules.length);
    inline = rootRule && onlyInline ? inlineColours() : null;
  };

  /**
   * Also gives way to a design for every scrollbar from a sheet we can't
   * read. Measuring that restyles the page twice, so only for new ones.
   */
  let measured = 0;
  const check = () => {
    if (!active()) return;
    const sheet = style.sheet!;
    const hidden = Array.from(document.styleSheets).filter(unreadable).length;
    if (hidden > measured) {
      sheet.disabled = true; // measure the page without us
      const everywhere = styledProbeDiffers();
      sheet.disabled = false;
      if (everywhere) return giveWay();
    }
    measured = hidden;
    fit();
  };

  // Before the first paint with a new sheet, so the page's own bar never
  // shows. A very large sheet waits for the load instead of holding that up.
  let frame = 0;
  const fitSoon = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      fit();
    });
  };
  // Single-page apps add stylesheets as they navigate. Only <head> is
  // watched, so the page's own DOM churn costs nothing.
  let pending = 0;
  const later = new MutationObserver((records) => {
    // A sheet added, switched on or off, or text put in a <style>.
    if (!records.some(({ target, addedNodes }) => target !== style && (isStylesheet(target) || Array.from(addedNodes).some(isStylesheet)))) return;
    fitSoon();
    pending ||= window.setTimeout(() => {
      pending = 0;
      if (document.readyState === 'complete') check();
    }, 500);
  });
  // A theme switch that only the computed style of <html> and <body> tells.
  // Once the page is quiet: some sites write to <html> on every scroll.
  let quiet = 0;
  const themeChanged = () => {
    clearTimeout(quiet);
    quiet = window.setTimeout(() => {
      if (inline === null || inline !== inlineColours()) followRoot();
    }, 100);
  };
  const themes = new MutationObserver(themeChanged);
  ctx.addEventListener(matchMedia('(prefers-color-scheme: dark)'), 'change', followRoot);

  const watchHead = () => {
    if (document.head) later.observe(document.head, { childList: true, subtree: true, attributeFilter: ['media', 'disabled', 'href', 'rel'] });
    themes.observe(document.documentElement, { attributes: true });
    if (document.body) themes.observe(document.body, { attributes: true });
    fitSoon();
  };
  if (document.body) watchHead();
  else {
    // <head> is complete once <body> appears, before anything is painted.
    const started = new MutationObserver(() => {
      if (!document.body) return;
      started.disconnect();
      watchHead();
    });
    started.observe(document.documentElement, { childList: true });
    ctx.onInvalidated(() => started.disconnect());
  }
  // A stylesheet added by script arrives after its <link>.
  ctx.addEventListener(document, 'load', ({ target }) => {
    if (target instanceof Node && isStylesheet(target)) fitSoon();
  }, { capture: true });
  if (document.readyState === 'complete') check();
  else ctx.addEventListener(window, 'load', check);
  ctx.onInvalidated(() => {
    later.disconnect();
    themes.disconnect();
    clearTimeout(pending);
    clearTimeout(quiet);
    cancelAnimationFrame(frame);
    style.remove();
  });
}

/** Colours need if() with a style query on the element itself (Chrome 137). */
const COLOURS = globalThis.CSS?.supports?.('scrollbar-color', 'if(style(--a: 1): auto; else: auto)') ?? false;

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
  return `\n@layer ${LAYER} {\n  ${PARTS.map((part) => element + part).join(',\n  ')} { all: revert-layer; }\n}`;
}

/** Our bars where the page's colours apply, over the design Chrome ignored there. */
function overrideDesigns(hidden: string[]): string {
  return `\n@layer ${LAYER} { @container style(--arc-peek-thumb) {
  ${PARTS.join(', ')} { all: initial !important; }${bars(' !important')}
  ${hidden.length > 0 ? `:is(${hidden.join(', ')}):not(#arc-peek-none)::-webkit-scrollbar { display: none !important; }` : ''}
} }`;
}

/** The page's scrollbar colours as custom properties, the property itself back to auto. */
function recolour({ coloured, sized, colours, layers }: Styling): string {
  // A box with its own scrollbar-width keeps the property, and what it holds
  // inherits it: those boxes go back to auto themselves.
  const own = `:is(${sized.join(', ')})`;
  const reset = sized.length > 0 ? [...coloured, `${own} > *`] : coloured;
  const value = (otherwise: string) =>
    `if(style(--arc-peek-own-width: 1): var(--arc-peek-thumb) var(--arc-peek-track); else: ${otherwise})`;
  return `\n@layer ${LAYER} {
  ${layers.length > 0 ? `@layer ${layers.join(', ')};` : ''}
  ${colours}
  :is(${reset.join(', ')}) { scrollbar-color: ${value('auto')} !important; }
  ${sized.length > 0 ? `${own} { scrollbar-color: ${value('inherit')}; }` : ''}
}`;
}

/** A sheet's rules, or null for a cross-origin one without CORS. */
function rulesOf(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    return null;
  }
}

/** Whether we can't read it, or one it imports. */
function unreadable(sheet: CSSStyleSheet): boolean {
  const rules = rulesOf(sheet);
  if (!rules) return true;
  for (const rule of rules) {
    if (rule instanceof CSSImportRule) {
      if (rule.styleSheet && unreadable(rule.styleSheet)) return true;
    } else if (!(rule instanceof CSSLayerStatementRule)) break; // imports come first
  }
  return false;
}

/** Reads every sheet we may, or gives up at the deadline (sheets read until then are kept). */
function readSheets(ours: CSSStyleSheet, deadline: number): Styling | null {
  const all: Styling = { designed: [], everywhere: false, hidden: [], coloured: [], sized: [], colours: '', layers: [] };
  for (const sheet of [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]) {
    if (sheet === ours || sheet.disabled) continue;
    const rules = rulesOf(sheet);
    if (!rules) continue;
    // A large site has tens of thousands of rules: read each sheet once,
    // again only if it grew (CSS-in-JS libraries insert rules as they go).
    let seen = scanned.get(sheet);
    if (!seen || seen.length !== rules.length) {
      const styling = scan(rules, deadline);
      if (!styling) return null;
      seen = { length: rules.length, styling };
      scanned.set(sheet, seen);
    }
    const { styling } = seen;
    all.everywhere ||= styling.everywhere;
    for (const key of ['designed', 'hidden', 'coloured', 'sized', 'layers'] as const) all[key].push(...styling[key]);
    all.colours += wrap('@media', sheet.media.mediaText, styling.colours);
  }
  return all;
}

const scanned = new WeakMap<CSSStyleSheet, { length: number; styling: Styling }>();

const wrap = (at: string, condition: string, css: string) => (css && condition ? `${at} ${condition} { ${css} }\n` : css);

const STATES = /:(?:hover|active|focus|focus-within|focus-visible|window-inactive)\b/g;

function scan(rules: CSSRuleList, deadline: number): Styling | null {
  const { hide, restore } = literals();
  const designed = new Set<string>();
  const hidden = new Set<string>();
  const coloured = new Set<string>();
  const sized = new Set<string>();
  const layers = new Set<string>();
  let everywhere = false;
  let late = false;

  const design = (text: string, { style }: CSSStyleRule) => {
    const hides = style.display === 'none' || parseFloat(style.width) === 0 || parseFloat(style.height) === 0;
    for (const selector of splitTop(text, /,/)) {
      const at = selector.indexOf('::-webkit-scrollbar');
      if (at < 0) continue;
      let prefix = selector.slice(0, at);
      // `.list ::-webkit-scrollbar`: every element inside the list.
      if (/[\s>+~]$/.test(prefix)) prefix += '*';
      // In any state: a design for the hovered box is one for the box.
      const element = prefix.replace(STATES, '').replaceAll(':is()', ':is(*)').trim() || '*';
      if (element === '*' || element.includes('&')) everywhere = true;
      else designed.add(restore(element));
      if (hides && !element.includes('&') && selector.endsWith('::-webkit-scrollbar')) hidden.add(restore(element));
    }
  };
  /** One rule's scrollbar-color and scrollbar-width, for our own properties. */
  const colours = (text: string, style: CSSStyleDeclaration): string => {
    const set: string[] = [];
    const add = (name: string, value: string, from: string) =>
      set.push(`${name}: ${value}${style.getPropertyPriority(from) && ' !important'};`);
    const colour = style.getPropertyValue('scrollbar-color');
    const width = style.getPropertyValue('scrollbar-width');
    if (!colour && !width) return '';
    const selector = restore(text);
    if (colour) {
      const pair = splitTop(colour, /\s/);
      const [thumb, track] = pair.length === 2 ? pair
        : /^(?:auto|initial)$/.test(colour) ? ['initial', 'initial']
        : /^(?:inherit|unset)$/.test(colour) ? ['inherit', 'inherit'] : [];
      if (thumb && track) {
        add('--arc-peek-thumb', thumb, 'scrollbar-color');
        add('--arc-peek-track', track, 'scrollbar-color');
        coloured.add(selector);
      }
    }
    if (width) {
      add('--arc-peek-own-width', /^(?:auto|initial|unset)$/.test(width) ? '0' : '1', 'scrollbar-width');
      sized.add(selector);
    }
    return set.length > 0 ? `${selector} { ${set.join(' ')} }\n` : '';
  };

  /** `parent`: the selector these rules are nested in, for their `&`. */
  const visit = (rules: CSSRuleList, parent: string, layer: string): string => {
    let css = '';
    for (const rule of rules) {
      late ||= performance.now() > deadline;
      if (late) return '';
      const nested = (rule as CSSGroupingRule).cssRules;
      if (rule instanceof CSSStyleRule) {
        const { selectorText } = rule;
        const designs = selectorText.includes('::-webkit-scrollbar');
        const paints = COLOURS && (rule.style.scrollbarColor || rule.style.scrollbarWidth);
        if (!designs && !paints && !nested?.length) continue;
        let text = hide(selectorText);
        if (parent) text = text.replace(/&/g, () => `:is(${parent})`);
        if (designs) design(text, rule);
        else if (paints) css += colours(text, rule.style);
        if (nested?.length) css += visit(nested, text, layer);
      } else if (COLOURS && rule instanceof CSSNestedDeclarations) {
        if (parent) css += colours(parent, rule.style);
      } else if (rule instanceof CSSLayerStatementRule) {
        for (const name of rule.nameList) layers.add(layer + name);
      } else if (rule instanceof CSSLayerBlockRule) {
        if (rule.name) layers.add(layer + rule.name);
        const inner = visit(nested, parent, rule.name ? `${layer}${rule.name}.` : layer);
        if (inner) css += `@layer ${rule.name} { ${inner} }\n`;
      } else if (rule instanceof CSSImportRule) {
        const imported = rule.styleSheet && rulesOf(rule.styleSheet);
        if (!imported) continue;
        const name = rule.layerName;
        if (name) layers.add(layer + name);
        let inner = visit(imported, parent, name ? `${layer}${name}.` : layer);
        if (inner && name !== null) inner = `@layer ${name} { ${inner} }\n`;
        css += wrap('@media', rule.media.mediaText, wrap('@supports', rule.supportsText ?? '', inner));
      } else if (nested) {
        const inner = visit(nested, parent, layer);
        if (!inner) continue;
        if (rule instanceof CSSMediaRule) css += wrap('@media', rule.media.mediaText, inner);
        else if (rule instanceof CSSContainerRule) css += wrap('@container', rule.conditionText, inner);
        else if (rule instanceof CSSScopeRule) css += `@scope ${rule.start ? `(${rule.start})` : ''} ${rule.end ? `to (${rule.end})` : ''} { ${inner} }\n`;
        else if (rule instanceof CSSSupportsRule) css += wrap('@supports', rule.conditionText, inner);
        else css += inner;
      }
    }
    return css;
  };
  const css = visit(rules, '', '');
  if (late) return null;
  return { designed: [...designed], everywhere, hidden: [...hidden], coloured: [...coloured], sized: [...sized], colours: css, layers: [...layers] };
}

/** An escaped character (`\:`, `\31 `) or a quoted string. */
const LITERALS = /\\(?:[0-9a-f]{1,6}\s?|.)|"(?:\\.|[^"\\])*"/gis;

/**
 * Swaps a selector's escapes and strings for placeholders, so that only
 * syntax is matched. Tailwind's `[&::-webkit-scrollbar]:hidden` is one
 * class, `.\[\&\:\:-webkit-scrollbar\]\:hidden`: its `&` nests nothing.
 */
function literals() {
  const kept: string[] = [];
  return {
    hide: (selector: string) => selector.replace(LITERALS, (literal) => `\uE000${kept.push(literal) - 1}\uE001`),
    restore: (text: string) => text.replace(/\uE000(\d+)\uE001/g, (_, i) => kept[Number(i)] ?? ''),
  };
}

/** Text split at its top-level commas or spaces, not those inside :is(), rgb() and the like. */
function splitTop(text: string, separator: RegExp): string[] {
  const parts: string[] = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (depth === 0 && separator.test(c)) parts.push('');
    else parts[parts.length - 1] += c;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}
