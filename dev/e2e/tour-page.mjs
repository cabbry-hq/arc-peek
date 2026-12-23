/** Read in the tour's page: its card sits in the open peek's closed shadow root, so it is reached through arcPeekTour. */
export const readTour = async () => {
  const { host, currentPeek } = window.arcPeekTour ?? {};
  const peek = currentPeek?.();
  const all = (selector) => (host?.isConnected ? [...host.shadowRoot.querySelectorAll(selector)] : []);
  const box = (el) => {
    const r = el?.getBoundingClientRect();
    return r && { left: r.left, top: r.top, right: r.right, bottom: r.bottom, x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const [title, detail] = all('[role=status] p').map((p) => p.textContent);
  const card = all('.card')[0];
  const path = all('.dim path')[0];
  const target = box(all('.spotlight:not([data-lost]) .target')[0]);
  return {
    title: title ?? document.querySelector('h1')?.textContent,
    detail,
    target,
    card: box(card),
    side: card?.dataset.side,
    lit: !!target && !path.isPointInFill(new DOMPoint(target.x, target.y)),
    buttons: Object.fromEntries(all('button').map((b) => [b.textContent, box(b)])),
    // The card is really what a click at its buttons meets.
    clickable: all('button').every((b) => {
      const { x, y } = box(b);
      return host.shadowRoot.elementFromPoint(x, y)?.closest('button') === b;
    }),
    view: { width: innerWidth, height: innerHeight },
    peek: peek
      ? [peek.dataset.tile ?? 'sheet', peek.hasAttribute('data-compact') && 'strip', peek.querySelector('.menu:not([hidden])') && 'menu'].filter(Boolean).join(' ')
      : 'none',
    bar: Object.fromEntries(['.dots', '.more', '.actions', '.stage', '.handle-left', '[data-action="minimize"]', '.actions [data-action="close"]']
      .map((s) => [s, box(peek?.querySelector(s))])),
  };
};

/**
 * The cards in order: title, how the peek shows, and what the user does at the
 *  lit spot (how many clicks, a hold on a link, or a drag); nothing to do means Next.
 */
export const STEPS = [
  ['Look inside a link', 'none', 'link'],
  ['This is a peek', 'sheet'],
  ['Browse in it like in a tab', 'sheet'],
  ['Open the menu', 'sheet', 1],
  ['Take the page with you', 'sheet menu'],
  ['Make it the size you like', 'sheet', 'drag'],
  ['Give the page more room', 'sheet', 2],
  ['Bring the title bar back', 'sheet strip', 2],
  ['Float the peek', 'sheet', 1],
  ['Keep it open while you read', 'floating', 'drag'],
  ['Set it aside for later', 'floating', 2],
  ['Open another one', 'mini', 'link'],
  ['Close it', 'sheet', 1],
  ['The first one is still here', 'mini', 1],
  ['Pick up where you left off', 'floating'],
];
