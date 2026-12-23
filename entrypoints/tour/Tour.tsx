import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { getSettings, updateSettings, watchSettings, type Settings } from '@/utils/settings';
import { closePeek, closePeeks, posePeek, usePeekState } from './peek-state';
import { focusNext, Spotlight } from './Spotlight';
import type { PeekPose } from '../content/run';
import { inPose, menuCard, openCard, openLink, STEPS, type Step } from './steps';

type View = 'steps' | 'done' | 'skipped';

export default function Tour() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>('steps');

  useEffect(() => {
    void getSettings().then(setSettings);
    return watchSettings(setSettings);
  }, []);

  if (!settings) return null;
  return (
    <main className="mx-auto flex min-h-screen max-w-[680px] flex-col px-6 pt-8 pb-56">
      <header className="flex h-9 items-center gap-2.5 text-[15px] font-semibold tracking-[-0.01em]">
        <img src="/icon/48.png" alt="" className="size-6" />
        Arc Peek
      </header>
      {view === 'steps' ? (
        <Steps settings={settings} onDone={() => setView('done')} onSkip={() => setView('skipped')} />
      ) : (
        <Summary settings={settings} title={view === 'done' ? 'That’s the tour' : 'Arc Peek gestures'} onRestart={() => setView('steps')} />
      )}
    </main>
  );
}

/** How the peek shows during a step, or once its task is done. */
const poseOf = ({ start, task }: Step, done: boolean): PeekPose => (done && task && task.done !== 'dragged' ? task.done : start);

function Steps({ settings, onDone, onSkip }: { settings: Settings; onDone: () => void; onSkip: () => void }) {
  const peek = usePeekState();
  /** The step in STEPS (-1 before the first peek is open), and whether its task is done. */
  const [{ index, done }, setAt] = useState({ index: -1, done: false });
  /** The peek has been as the step wants it: from then on, a change is the user's own doing. */
  const settled = useRef(false);
  /** Its size and place then. */
  const box = useRef('');
  const open = peek.mode !== 'none';
  const step = STEPS[index];
  const last = index === STEPS.length - 1;
  const task = open && !done ? step?.task : undefined;
  useBarAsItWas(settings);
  useEffect(() => closePeeks, []);

  // Also after the user opened it again. A task just done is left as the user
  // made it; posing it again only keeps the menu open beside the card.
  useEffect(() => {
    if (!open || !step) return;
    settled.current = false;
    posePeek(poseOf(step, done));
    focusNext();
  }, [open, step, done]);

  useEffect(() => {
    if (!step) {
      if (open) setAt({ index: 0, done: false });
      return;
    }
    /** Past the task of the step at `i`: its card, or the step after. */
    const after = (i: number) => setAt(STEPS[i]!.card ? { index: i, done: true } : { index: i + 1, done: false });
    if (inPose(peek, poseOf(step, done))) {
      if (!settled.current) box.current = peek.box;
      else if (task?.done === 'dragged' && peek.box !== box.current) after(index);
      settled.current = true;
      return;
    }
    if (!settled.current) return;
    if (!open) {
      // Closing was the task, or there is nothing left to show.
      if (step.task?.show === closePeek || last) onDone();
      return;
    }
    if (task && task.done !== 'dragged') {
      if (inPose(peek, task.done)) after(index);
    } else if (!last) {
      // Ahead of the card: the next step's task is done, or its start is reached.
      const next = STEPS[index + 1]!;
      if (next.task && next.task.done !== 'dragged' && inPose(peek, next.task.done)) after(index + 1);
      else if (inPose(peek, next.start)) setAt({ index: index + 1, done: false });
    }
  }, [peek, open, step, index, done, task, last, onDone]);

  const next = !open ? () => openLink(0)
    : task && task.done !== 'dragged' ? (task.show ?? (() => posePeek(task.done as PeekPose)))
      : last ? onDone
        : () => setAt({ index: index + 1, done: false });
  const card = (open && (task?.item && peek.menu ? { ...task, ...menuCard(task.item) } : task ?? step?.card)) || openCard(settings, index >= 0);

  return (
    <>
      <h1 className="pt-16 text-[32px] leading-[1.15] font-semibold tracking-[-0.03em] text-balance">
        {new URLSearchParams(location.search).has('updated') ? 'Arc Peek was updated. Try it here' : 'Try Arc Peek on this page'}
      </h1>
      <article className="flex flex-col gap-5 pt-8 text-[17px] leading-[1.75] text-pretty text-foreground/85">
        <p>
          The northern lights start with the{' '}
          <PracticeLink href="https://en.wikipedia.org/wiki/Solar_wind">solar wind</PracticeLink>, a stream of
          charged particles from the Sun. Earth’s{' '}
          <PracticeLink href="https://en.wikipedia.org/wiki/Magnetosphere">magnetic field</PracticeLink> steers some of them
          toward the poles, where they hit the upper atmosphere and make it glow.
        </p>
        <p>
          The most common colour, green, comes from{' '}
          <PracticeLink href="https://en.wikipedia.org/wiki/Oxygen">oxygen</PracticeLink> roughly 100 km up. The same lights
          appear around the South Pole, where they are called the{' '}
          <PracticeLink href="https://en.wikipedia.org/wiki/Aurora">aurora australis</PracticeLink>.
        </p>
      </article>
      <Spotlight
        card={card}
        detail={typeof card.detail === 'string' ? card.detail : card.detail(settings)}
        task={!open || !!task}
        peek={peek}
        count={`${index + 2} of ${STEPS.length + 1}`}
        next={!open ? 'Open it for me' : task && task.done !== 'dragged' ? 'Show me' : last ? 'Finish' : 'Next'}
        onNext={next}
        onBack={open && index > 0 ? () => setAt({ index: index - (step?.back ?? 1), done: false }) : undefined}
        onSkip={last && !task ? undefined : onSkip}
      />
    </>
  );
}

/** Folding the title bar by hand is a saved setting. Whatever was tried here, it ends as the user had it. */
function useBarAsItWas(settings: Settings) {
  const latest = useRef(settings);
  useEffect(() => { latest.current = settings; }, [settings]);
  useEffect(() => {
    const { compactBar } = latest.current;
    const restore = () => {
      if (latest.current.compactBar !== compactBar) void updateSettings({ compactBar }).catch(() => {});
    };
    window.addEventListener('pagehide', restore);
    return () => {
      window.removeEventListener('pagehide', restore);
      restore();
    };
  }, []);
}

/** A real link, but a plain click would leave the tour. Peeks take their own clicks before this. */
function PracticeLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      draggable={false}
      onClick={(event) => event.preventDefault()}
      className="font-medium text-primary underline decoration-primary/35 underline-offset-4 hover:decoration-primary dark:text-ring"
    >
      {children}
    </a>
  );
}

function Summary({ settings, title, onRestart }: { settings: Settings; title: string; onRestart: () => void }) {
  const [shortcut, setShortcut] = useState('');
  useEffect(() => {
    void browser.commands.getAll().then((all) => setShortcut(all.find((c) => c.name === 'peek-hovered-link')?.shortcut ?? ''));
  }, []);
  const modifier = settings.clickModifier === 'alt' ? 'Alt' : 'Shift';

  const groups: { title: string; rows: [ReactNode, string][] }[] = [
    {
      title: 'Open a link',
      rows: [
        ...(settings.holdToPeek ? [['Press and hold', 'Peek the link'] as [ReactNode, string]] : []),
        ...(settings.modifierClick ? [[<><Kbd>{modifier}</Kbd> + click</>, 'Peek it at once'] as [ReactNode, string]] : []),
        ['Right-click', 'Choose “Peek link”'],
        ...(shortcut ? [[<Kbd>{shortcut}</Kbd>, 'Peek the link under the pointer'] as [ReactNode, string]] : []),
      ],
    },
    {
      title: 'In a peek',
      rows: [
        ['Double-click the title bar', 'Shrink it to a strip, or bring it back'],
        ['Click the strip', 'Open its menu'],
        ['Double-click a border', 'Shrink the peek to a thumbnail'],
        ['Drag a border', 'Resize the peek'],
        [<Kbd>Esc</Kbd>, 'Close it'],
      ],
    },
    {
      title: 'Floating',
      rows: [
        ['Drag the title bar', 'Move the peek'],
        ['Drag a thumbnail', 'Put it in another corner'],
        ['Click a thumbnail', 'Bring the peek back'],
      ],
    },
  ];

  return (
    <div className="step pt-16">
      <h1 className="text-[32px] leading-[1.15] font-semibold tracking-[-0.03em]">{title}</h1>
      <p className="pt-3 text-[15px] leading-[1.6] text-muted-foreground">Up to four peeks can float on a page.</p>
      <div className="flex flex-col gap-9 pt-10">
        {groups.map((group) => (
          <section key={group.title}>
            <h2 className="pb-1.5 text-[15px] font-semibold tracking-[-0.01em]">{group.title}</h2>
            <dl className="divide-y divide-border border-y border-border text-[14px]">
              {group.rows.map(([gesture, effect]) => (
                <div key={effect} className="flex min-h-12 items-center justify-between gap-6 py-2.5">
                  <dt className="font-medium">{gesture}</dt>
                  <dd className="text-right text-muted-foreground">{effect}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="flex gap-2 pt-10">
        <Button onClick={() => void browser.runtime.openOptionsPage()}>Open settings</Button>
        <Button variant="outline" onClick={onRestart}>
          {title === 'Arc Peek gestures' ? 'Start the tour' : 'Take it again'}
        </Button>
      </div>
    </div>
  );
}
