import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { getSettings, updateSettings, watchSettings, type Settings } from '@/utils/settings';
import { usePeekState } from './peek-state';
import { Spotlight } from './Spotlight';
import { DONE, openStep, stepFor, stepNow, stepOrder } from './steps';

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

function Steps({ settings, onDone, onSkip }: { settings: Settings; onDone: () => void; onSkip: () => void }) {
  const peek = usePeekState();
  const link = useRef<HTMLAnchorElement>(null);
  // Fixed when the tour starts: the steps themselves change the setting.
  const [order] = useState(() => stepOrder(settings.compactBar));
  const [index, setIndex] = useState(0);
  const id = order[index]!;
  useBarAsItWas(settings);

  useEffect(() => {
    if (!DONE[id](peek)) return;
    if (index === order.length - 1) onDone();
    else setIndex(index + 1);
  }, [peek, id, index, order, onDone]);

  const showing = stepNow(id, peek);
  const step = showing === 'open' ? openStep(settings, index > 0, () => link.current) : stepFor(showing, peek);

  return (
    <>
      <h1 className="pt-16 text-[32px] leading-[1.15] font-semibold tracking-[-0.03em] text-balance">
        {new URLSearchParams(location.search).has('updated') ? 'Arc Peek was updated. Try it here' : 'Try Arc Peek on this page'}
      </h1>
      <article className="flex flex-col gap-5 pt-8 text-[17px] leading-[1.75] text-pretty text-foreground/85">
        <p>
          The northern lights start with the{' '}
          <PracticeLink ref={link} href="https://en.wikipedia.org/wiki/Solar_wind">solar wind</PracticeLink>, a stream of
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
      <Spotlight step={step} peek={peek} index={index} total={order.length} onSkip={onSkip} />
    </>
  );
}

/** The title bar steps change the user's setting. Leaving between them (Skip, closing the tab) puts it back. */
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
function PracticeLink({ href, children, ref }: { href: string; children: ReactNode; ref?: React.Ref<HTMLAnchorElement> }) {
  return (
    <a
      ref={ref}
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
