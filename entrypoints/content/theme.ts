import type { ContentScriptContext } from '#imports';
import { sendToBackground } from '@/utils/messages';
import type { Settings } from '@/utils/settings';

/**
 * Colours the peek takes from pages, not from the OS theme: many sites ignore
 * prefers-color-scheme, and a dark frame on a white site (or a dark sheet that
 * flashes before a white page) looks wrong.
 *
 * The frame (schemeBehindSheet) and the sheet's loading surface
 * (reportPageSurface) both read what a page actually paints at a few points:
 * the backgrounds of the element stack there, blended front to back down to
 * the first opaque one.
 * No screenshot (captureVisibleTab): that needs the tab to be visible and
 * focused, and is far slower than a handful of hit tests.
 */

type Rgb = [number, number, number];
type Rgba = [number, number, number, number];
type Scheme = 'light' | 'dark';

/** Our own elements over the page; never part of what the page paints. */
const OWN_ELEMENTS = new Set(['arc-peek-view', 'arc-peek-hold']);

/** --frame-fill in style.css, per scheme: what the frame lays over the page. */
const FRAME_FILL: Record<Scheme, Rgba> = {
  light: [233, 235, 239, 0.92],
  dark: [64, 65, 70, 0.82],
};
/**
 * Between these luminances a page is mid-grey: neither frame matches it, so
 * it gets the one that stands out more. Outside, the frame matches the page.
 */
const MID_GREY = { min: 0.12, max: 0.36 };

/**
 * Light or dark frame for a peek of this size, from the page where its frame
 * and buttons will sit. Call it before the dialog opens: a modal dialog makes
 * the page inert, and inert elements drop out of hit testing.
 */
export function schemeBehindSheet({ width, height }: Pick<Settings, 'width' | 'height'>): Scheme {
  // Mirrors .stage in style.css: centred, at most the viewport less a 72px
  // gutter on each side and 40px of height. (The page's scrollbar is locked
  // away while a peek is open, so the dialog is the whole viewport.)
  const vw = innerWidth;
  const vh = innerHeight;
  const w = Math.min((width / 100) * vw, vw - 144);
  const h = Math.min((height / 100) * vh, vh - 40);
  const sheet = new DOMRect((vw - w) / 2, (vh - h) / 2, w, h);
  // Points on the 8px frame, plus one in the column of buttons to the right.
  const points = ring(sheet, 4);
  points.push([sheet.right + 40, sheet.top + 100]);
  return schemeFor(mostCommon(points.map(([x, y]) => colorAt(x, y))));
}

/**
 * In a page shown in a peek: report the colour it paints, so the next peek of
 * this site starts on that colour instead of a flash.
 */
export function reportPageSurface(ctx: ContentScriptContext) {
  // The colour of the page's first frame. Not at load: a heavy page can take
  // seconds to get there, and a quick peek closes first. Rendering waits for
  // the stylesheets in <head>, so a frame callback after the DOM is parsed
  // sees them applied (a timer could still find the page unstyled).
  const report = () => ctx.requestAnimationFrame(() => {
    const viewport = new DOMRect(0, 0, innerWidth, innerHeight);
    // Just inside the edges, where a page shows its background, not its content.
    const color = mostCommon(ring(viewport, -8).map(([x, y]) => colorAt(x, y)));
    void sendToBackground({ type: 'peek:surface', color: `rgb(${color.join(' ')})` }).catch(() => {});
  });
  // In Firefox the frame learns it is in a peek from the background, which
  // can be after the DOM is parsed.
  if (document.readyState === 'loading') ctx.addEventListener(document, 'DOMContentLoaded', report);
  else report();
}

function schemeFor(page: Rgb): Scheme {
  const l = luminance(page);
  if (l > MID_GREY.max) return 'light';
  if (l < MID_GREY.min) return 'dark';
  const light = contrast(over(FRAME_FILL.light, page), page);
  const dark = contrast(over(FRAME_FILL.dark, page), page);
  return light >= dark ? 'light' : 'dark';
}

/** Corners and edge midpoints of `rect` grown by `offset`, kept on screen. */
function ring(rect: DOMRect, offset: number): [number, number][] {
  const left = rect.left - offset;
  const right = rect.right + offset;
  const top = rect.top - offset;
  const bottom = rect.bottom + offset;
  const midX = (left + right) / 2;
  const midY = (top + bottom) / 2;
  const points: [number, number][] = [
    [left, top], [midX, top], [right, top],
    [left, midY], [right, midY],
    [left, bottom], [midX, bottom], [right, bottom],
  ];
  return points.map(([x, y]) => [clamp(x, 0, innerWidth - 1), clamp(y, 0, innerHeight - 1)]);
}

/** What the page paints at (x, y): its background layers blended front to back. */
function colorAt(x: number, y: number): Rgb {
  const out: Rgb = [0, 0, 0];
  let alpha = 0;
  for (const el of document.elementsFromPoint(x, y)) {
    if (OWN_ELEMENTS.has(el.localName)) continue;
    const style = getComputedStyle(el);
    // A gradient paints above the element's background colour.
    for (const color of [gradientColor(style.backgroundImage), parseColor(style.backgroundColor)]) {
      if (!color || color[3] === 0) continue;
      const weight = (1 - alpha) * color[3];
      for (let i = 0; i < 3; i++) out[i]! += weight * color[i]!;
      alpha += weight;
    }
    if (alpha > 0.99) break;
  }
  const canvas = canvasColor();
  return out.map((v, i) => Math.round(v + (1 - alpha) * canvas[i]!)) as Rgb;
}

/**
 * What shows where no element paints. <body>'s background, when <html> has
 * none: CSS spreads it over the whole canvas, margins included, where hit
 * tests only find <html>. Otherwise white, or Chrome's dark canvas when the
 * root opts into a dark color-scheme (by CSS or by <meta name=color-scheme>).
 */
function canvasColor(): Rgb {
  const root = getComputedStyle(document.documentElement);
  const css = root.colorScheme;
  const declared = css !== 'normal' ? css : document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]')?.content ?? '';
  const schemes = declared.split(/\s+/);
  const dark = schemes.includes('dark') &&
    (!schemes.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
  const base: Rgb = dark ? [18, 18, 18] : [255, 255, 255];
  const own = parseColor(root.backgroundColor);
  const body = document.body && parseColor(getComputedStyle(document.body).backgroundColor);
  const spread = own?.[3] ? null : body;
  return spread?.[3] ? over(spread, base) : base;
}

let pixel: OffscreenCanvasRenderingContext2D | null = null;

/** A computed colour as RGBA. Chrome keeps oklch(), lab() and color() as written; a pixel converts those. */
function parseColor(value: string): Rgba | null {
  const rgb = /^rgba?\(([\d.]+),? ([\d.]+),? ([\d.]+)(?:[,/] ?([\d.]+))?\)$/.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  pixel ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
  if (!pixel) return null;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = value;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a! / 255];
}

/**
 * A gradient background (dark landing pages often paint with one, and no
 * background colour) as the average of its colour stops. Images are skipped:
 * reading their pixels would cost far more than a guess is worth.
 */
function gradientColor(image: string): Rgba | null {
  if (!image.includes('gradient(')) return null;
  const stops = (image.match(/(?:rgba?|oklch|oklab|lab|lch|hsla?|color)\([^()]*\)/g) ?? [])
    .map(parseColor)
    .filter((c): c is Rgba => !!c);
  if (stops.length === 0) return null;
  return [0, 1, 2, 3].map((i) => stops.reduce((sum, c) => sum + c[i]!, 0) / stops.length) as Rgba;
}

/** The colour seen at most points: a dark header across the top doesn't outvote the page. */
function mostCommon(colors: Rgb[]): Rgb {
  const counts = new Map<string, { color: Rgb; n: number }>();
  for (const color of colors) {
    const entry = counts.get(color.join());
    if (entry) entry.n++;
    else counts.set(color.join(), { color, n: 1 });
  }
  return [...counts.values()].reduce((best, entry) => (entry.n > best.n ? entry : best)).color;
}

/** `top` laid over `bottom`. */
function over([r, g, b, a]: Rgba, bottom: Rgb): Rgb {
  return [r, g, b].map((v, i) => v * a + bottom[i]! * (1 - a)) as Rgb;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}
