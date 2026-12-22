import { useEffect, useState } from 'react';

export type PeekMode = 'none' | 'sheet' | 'floating' | 'mini';
export interface PeekState {
  mode: PeekMode;
  /** The title bar is the thin strip. */
  compact: boolean;
  /** Goes up each time a peek comes on top, which puts it over the coach. */
  shown: number;
}
export type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

/** Back to front. */
let dialogs: HTMLDialogElement[] = [];
let shown = 0;

/** Called for each peek as it opens or comes to the front. */
export function peekShown(dialog: HTMLDialogElement) {
  dialogs = [...dialogs.filter((other) => other !== dialog), dialog];
  shown++;
}

/** The front peek still open. A closed one has left the document. */
export function currentPeek(): HTMLDialogElement | null {
  while (dialogs.length > 0 && !dialogs.at(-1)!.isConnected) dialogs.pop();
  return dialogs.at(-1) ?? null;
}

function read(): PeekState {
  const dialog = currentPeek();
  if (!dialog) return { mode: 'none', compact: false, shown };
  return {
    mode: (dialog.dataset.tile as 'floating' | 'mini' | undefined) ?? 'sheet',
    compact: dialog.hasAttribute('data-compact'),
    shown,
  };
}

/** Runs `tick` before every frame. The peek is not React's, and it moves, so its state is read, not pushed. */
export function useFrame(tick: () => void) {
  useEffect(() => {
    let frame = requestAnimationFrame(function loop() {
      tick();
      frame = requestAnimationFrame(loop);
    });
    return () => cancelAnimationFrame(frame);
  });
}

export function usePeekState(): PeekState {
  const [state, setState] = useState(read);
  useFrame(() => {
    const next = read();
    if (next.mode !== state.mode || next.compact !== state.compact || next.shown !== state.shown) setState(next);
  });
  return state;
}
