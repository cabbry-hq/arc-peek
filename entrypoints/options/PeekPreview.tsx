import { useLayoutEffect, useRef, type Ref } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { Settings } from '@/utils/settings';

/** The peek's own curves and timing (content/peek-view.ts), so the preview moves like the real thing. */
const EASE_DRAWER = 'cubic-bezier(0.32, 0.72, 0, 1)';
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const OPEN_MS = 460;

const BACKDROP: Record<Settings['backdrop'], string> = {
  blur: 'bg-white/[0.04] backdrop-blur-[3px]',
  dim: 'bg-black/55 backdrop-blur-[1px]',
  none: '',
};

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A small browser window with a peek open over it, drawn from the settings:
 * its size, the background behind it, and (when the animation setting
 * changes, or on Replay) the opening animation. It doesn't play every time
 * the page opens: that's decoration.
 */
export function PeekPreview({ settings }: { settings: Settings }) {
  const viewport = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const link = useRef<HTMLSpanElement>(null);

  const play = () => {
    const [view, shade, panel, origin] = [viewport.current, backdrop.current, stage.current, link.current];
    if (!view || !shade || !panel || !origin) return;
    for (const animation of view.getAnimations({ subtree: true })) animation.cancel();

    shade.animate({ opacity: [0, 1] }, { duration: 220, easing: EASE_OUT });
    if (reducedMotion()) {
      panel.animate({ opacity: [0, 1] }, { duration: 150, easing: EASE_OUT });
      return;
    }
    const to = panel.getBoundingClientRect();
    if (settings.animation === 'growIn') {
      // Out of the link, as the real peek does: centred on it, about its width.
      const from = origin.getBoundingClientRect();
      const scale = Math.min(0.25, Math.max(0.06, from.width / to.width, from.height / to.height));
      const dx = from.left + from.width / 2 - (to.left + to.width / 2);
      const dy = from.top + from.height / 2 - (to.top + to.height / 2);
      panel.animate(
        [
          { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
          { opacity: 1, offset: 0.15 },
          { transform: 'none', opacity: 1 },
        ],
        { duration: OPEN_MS, easing: EASE_DRAWER },
      );
      return;
    }
    const below = view.getBoundingClientRect().bottom - to.top + 4;
    panel.animate(
      { transform: [`translateY(${below}px) scale(0.94)`, 'none'] },
      { duration: OPEN_MS, easing: EASE_DRAWER },
    );
  };

  // Before paint, so the finished peek never flashes ahead of its animation.
  // Not on mount: only when the setting changes.
  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (mounted.current) play();
    mounted.current = true;
  }, [settings.animation]);

  return (
    // Drawn at 320 units wide and scaled with the card: `u(n)` is n units in px.
    <div className="flex flex-col items-end gap-2">
      <div className="@container w-full overflow-hidden rounded-lg border border-border bg-background shadow-[0_1px_2px_rgb(0_0_0/0.05)]">
        <div style={{ ['--u' as string]: 'calc(100cqw / 320)' }}>
          <div
            className="flex items-center border-b border-border bg-muted/70 dark:bg-white/[0.04]"
            style={{ height: u(18), gap: u(3.5), paddingInline: u(7) }}
          >
            {[0, 1, 2].map((dot) => (
              <span key={dot} className="rounded-full bg-foreground/15" style={{ width: u(5), height: u(5) }} />
            ))}
            <span className="mx-auto w-2/5 rounded-full bg-foreground/[0.07]" style={{ height: u(8) }} />
            <span style={{ width: u(22) }} />
          </div>

          <div ref={viewport} className="relative aspect-[16/8.6] overflow-hidden bg-muted/40 dark:bg-white/[0.02]">
            <FakePage linkRef={link} />
            <div ref={backdrop} className={cn('absolute inset-0', BACKDROP[settings.backdrop])} />
            <div
              ref={stage}
              className="absolute inset-0 m-auto overflow-hidden bg-background dark:bg-[oklch(0.22_0.008_265)]"
              style={{
                width: `min(${settings.width}%, calc(100% - ${u(10)}))`,
                height: `min(${settings.height}%, calc(100% - ${u(6)}))`,
                borderRadius: u(5),
                // The peek's frame (content/style.css), at preview scale.
                boxShadow: [
                  `0 0 0 ${u(2.5)} light-dark(rgb(233 235 239 / 0.92), rgb(64 65 70 / 0.82))`,
                  `0 0 0 calc(${u(2.5)} + 1px) light-dark(rgb(0 0 0 / 0.08), rgb(255 255 255 / 0.1))`,
                  '0 8px 20px rgb(0 0 0 / 0.12)',
                ].join(', '),
              }}
            >
              <div className="h-[34%] bg-gradient-to-br from-primary/35 to-primary/10" />
              <div className="flex flex-col" style={{ gap: u(5), padding: u(9) }}>
                <Line width="60%" height={7} tone="bg-foreground/20" />
                <Line width="100%" />
                <Line width="92%" />
                <Line width="80%" />
                <Line width="96%" />
                <Line width="70%" />
              </div>
            </div>
          </div>
        </div>
      </div>
      {/* Below the preview, not on it: over the fake page it covered the sheet. */}
      <Button variant="ghost" size="sm" className="-mr-2 text-muted-foreground" onClick={play}>
        Replay animation
      </Button>
    </div>
  );
}

/** n preview units, in px at the preview's current width. */
const u = (n: number) => `calc(var(--u) * ${n})`;

function Line({ width, height = 5, tone = 'bg-foreground/10' }: { width: string; height?: number; tone?: string }) {
  return <span className={cn('block rounded-full', tone)} style={{ width, height: u(height) }} />;
}

/** The page being read, with the link the peek grows from. */
function FakePage({ linkRef }: { linkRef: Ref<HTMLSpanElement> }) {
  return (
    <div aria-hidden className="flex flex-col" style={{ gap: u(7), padding: u(11) }}>
      <Line width="40%" height={9} tone="bg-foreground/15" />
      <div className="flex items-center" style={{ gap: u(4) }}>
        <Line width="25%" />
        <span ref={linkRef} className="block w-1/5 rounded-full bg-primary/70" style={{ height: u(5) }} />
        <span className="block flex-1 rounded-full bg-foreground/10" style={{ height: u(5) }} />
      </div>
      <Line width="92%" />
      <Line width="75%" />
      <div className="grid grid-cols-3" style={{ gap: u(5), marginTop: u(3) }}>
        {[0, 1, 2].map((card) => (
          <span key={card} className="block bg-foreground/[0.06]" style={{ height: u(34), borderRadius: u(4) }} />
        ))}
      </div>
      <Line width="80%" />
      <Line width="66%" />
    </div>
  );
}
