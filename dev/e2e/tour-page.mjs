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

/** The steps in order, with how each shows the peek. */
export const STEPS = [
  ['Look inside a link', 'none'],
  ['This is a peek', 'sheet'],
  ['Browse in it like in a tab', 'sheet'],
  ['Take the page with you', 'sheet menu'],
  ['Make it the size you like', 'sheet'],
  ['Give the page more room', 'sheet strip'],
  ['Keep it open while you read', 'floating'],
  ['Set it aside for later', 'mini'],
  ['Open a few at once', 'mini'],
  ['Close it and carry on', 'floating'],
];
