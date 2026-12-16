/**
 * Turn whatever the user pressed on into a URL worth peeking, or null.
 *
 * Uses `composedPath()` instead of `event.target` because sites built from web
 * components (Reddit, YouTube, ...) put their links inside shadow roots, and
 * the event target outside a shadow root is just the host element.
 */
export function linkFromEvent(event: Event): string | null {
  for (const node of event.composedPath()) {
    if (!(node instanceof Element)) continue;
    if (isAnchor(node)) return toPeekableUrl(anchorHref(node));
  }
  return null;
}

/** The image the event happened on, if any. */
export function imageFromEvent(event: Event): HTMLImageElement | null {
  const first = event.composedPath()[0];
  return first instanceof HTMLImageElement ? first : null;
}

export function toPeekableUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, document.baseURI);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  // "#section" links only scroll the current page; there is nothing to preview.
  const here = new URL(location.href);
  if (url.hash && url.origin === here.origin && url.pathname === here.pathname && url.search === here.search) {
    return null;
  }
  return url.href;
}

function isAnchor(el: Element): el is HTMLAnchorElement | HTMLAreaElement | SVGAElement {
  return el.localName === 'a' || el.localName === 'area';
}

function anchorHref(el: HTMLAnchorElement | HTMLAreaElement | SVGAElement): string | null {
  if (el instanceof SVGAElement) return el.href.baseVal || el.getAttribute('xlink:href');
  return el.getAttribute('href') ? el.href : null;
}
