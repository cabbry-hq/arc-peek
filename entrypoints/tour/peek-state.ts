import { useEffect, useState } from 'react';
import type { PeekPose, PeekRemote } from '../content/run';

export interface PeekState {
  mode: 'none' | 'sheet' | 'floating' | 'mini';
  /** The title bar is the thin strip. */
  compact: boolean;
  /** Its menu is open. */
  menu: boolean;
  /** Goes up each time a peek comes on top, which puts it over the spotlight. */
  shown: number;
}
export type Rect = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

/** Back to front. */
let peeks: { dialog: HTMLDialogElement; remote: PeekRemote }[] = [];
let shown = 0;

/** Called for each peek as it opens or comes to the front. */
export function peekShown(dialog: HTMLDialogElement, remote: PeekRemote) {
  peeks = [...peeks.filter((other) => other.dialog !== dialog), { dialog, remote }];
  shown++;
}

/** Opens a peek without a gesture. Set once the peek code runs. */
export let openPeek: (url: string, from: DOMRect | null) => void = () => {};
export const peekReady = (open: typeof openPeek) => { openPeek = open; };

/** The front peek still open. A closed one has left the document. */
function front() {
  peeks = peeks.filter(({ dialog }) => dialog.isConnected);
  return peeks.at(-1);
}
export const currentPeek = (): HTMLDialogElement | null => front()?.dialog ?? null;
export const posePeek = (pose: PeekPose) => front()?.remote.pose(pose);
export function closePeeks() {
  for (const { remote } of peeks) void remote.close();
}

function read(): PeekState {
  const dialog = currentPeek();
  if (!dialog) return { mode: 'none', compact: false, menu: false, shown };
  return {
    mode: (dialog.dataset.tile as 'floating' | 'mini' | undefined) ?? 'sheet',
    compact: dialog.hasAttribute('data-compact'),
    menu: !!dialog.querySelector('.menu:not([hidden])'),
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
    if (next.mode !== state.mode || next.compact !== state.compact || next.menu !== state.menu || next.shown !== state.shown) setState(next);
  });
  return state;
}
