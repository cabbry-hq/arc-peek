import { IconAlertTriangle } from '@tabler/icons-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Kbd, KbdGroup } from '@/components/ui/kbd';
import { Segmented } from '@/components/ui/segmented';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import {
  DEFAULT_SETTINGS,
  HOLD_LIMITS,
  SIZE_LIMITS,
  type ClickModifier,
  type Settings,
} from '@/utils/settings';
import { PeekPreview } from './PeekPreview';
import { useSettings } from './use-settings';

type SliderKey = 'holdDuration' | 'width' | 'height';

const MODIFIERS: Record<ClickModifier, string> = { shift: 'Shift', alt: 'Alt' };

const seconds = (ms: number) => `${(ms / 1000).toFixed(2)} s`;
const percent = (value: number) => `${value}%`;

export default function App() {
  const [stored, update] = useSettings();
  /** Slider values while a thumb is held: shown and previewed, saved on release. */
  const [draft, setDraft] = useState<Partial<Pick<Settings, SliderKey>>>({});
  /** Arrow-key changes waiting to be saved, and their timers. */
  const pending = useRef<Partial<Record<SliderKey, { value: number; timer: number }>>>({});

  // A tab closed right after an arrow key still saves the change.
  useEffect(() => {
    const flush = () => {
      for (const [key, entry] of Object.entries(pending.current)) {
        clearTimeout(entry.timer);
        update({ [key]: entry.value });
      }
      pending.current = {};
    };
    addEventListener('pagehide', flush);
    return () => removeEventListener('pagehide', flush);
  }, [update]);

  // One storage read; rendering the defaults first would flash wrong values.
  if (!stored) return null;
  const settings = { ...stored, ...draft };
  const fallback = settings.blockedFallback === 'split' && !CAN_SPLIT ? 'window' : settings.blockedFallback;

  const cancelPending = (key: SliderKey) => {
    clearTimeout(pending.current[key]?.timer);
    delete pending.current[key];
  };
  const save = (key: SliderKey, value: number) => {
    cancelPending(key);
    update({ [key]: value });
    setDraft(({ [key]: _, ...rest }) => rest);
  };

  const slide = (key: SliderKey) => ({
    value: settings[key],
    onChange: (value: number) => {
      cancelPending(key); // a new drag wins over an older, unsaved change
      setDraft((d) => ({ ...d, [key]: value }));
    },
    // Saved on release, not on every step: sync storage allows 120 writes a
    // minute. Arrow keys commit on every press, so those wait for a pause.
    onCommit: (value: number, fromKeyboard: boolean) => {
      if (!fromKeyboard) return save(key, value);
      cancelPending(key);
      pending.current[key] = { value, timer: window.setTimeout(() => save(key, value), 250) };
    },
  });

  const isDefault = (Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]).every(
    (key) => stored[key] === DEFAULT_SETTINGS[key],
  );

  return (
    <main className="mx-auto flex max-w-[920px] flex-col px-6 pt-12 pb-20 md:px-10 md:pt-16">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pb-8">
        <h1 className="flex items-center gap-3 text-[22px] font-semibold tracking-[-0.02em]">
          <img src="/icon/48.png" alt="" className="size-8" />
          Arc Peek
        </h1>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => void browser.tabs.create({ url: browser.runtime.getURL('/tour.html') })}>
            Take the tour
          </Button>
          <Button
            variant="outline"
            disabled={isDefault}
            onClick={() => {
              for (const entry of Object.values(pending.current)) clearTimeout(entry.timer);
              pending.current = {};
              setDraft({});
              update(DEFAULT_SETTINGS);
            }}
          >
            Reset to defaults
          </Button>
        </div>
      </header>

      <SiteAccess />

      <div className="flex flex-col divide-y divide-border">
        <Section
          title="Open a peek"
          note={
            <>
              Right-click a link and choose “Peek link”. <Kbd>Esc</Kbd> closes a peek.
            </>
          }
        >
          <SwitchRow
            label="Click and hold a link"
            checked={settings.holdToPeek}
            onChange={(holdToPeek) => update({ holdToPeek })}
          />
          <SliderRow
            label="Hold for"
            min={HOLD_LIMITS.min}
            max={HOLD_LIMITS.max}
            step={50}
            format={seconds}
            disabled={!settings.holdToPeek}
            {...slide('holdDuration')}
          />
          <Row label="Hold style" muted={!settings.holdToPeek} wide>
            <Segmented
              label="Hold style"
              className={CONTROL}
              disabled={!settings.holdToPeek}
              value={settings.holdStyle}
              onValueChange={(holdStyle) => update({ holdStyle })}
              options={[
                { value: 'ring', label: 'Ring' },
                { value: 'fill', label: 'Fill' },
                { value: 'spotlight', label: 'Spotlight' },
              ]}
            />
          </Row>
          <ModifierRow settings={settings} update={update} />
          <ShortcutRow />
        </Section>

        <Section title="The peek" note="Drag the edges of a peek to resize it.">
          <div className="py-5">
            <PeekPreview settings={settings} />
          </div>
          <SliderRow label="Width" min={SIZE_LIMITS.min} max={SIZE_LIMITS.max} step={1} format={percent} {...slide('width')} />
          <SliderRow label="Height" min={SIZE_LIMITS.min} max={SIZE_LIMITS.max} step={1} format={percent} {...slide('height')} />
          <Row label="Animation" wide>
            <Segmented
              label="Animation"
              className={CONTROL}
              value={settings.animation}
              onValueChange={(animation) => update({ animation })}
              options={[
                { value: 'slideIn', label: 'Slide up' },
                { value: 'growIn', label: 'Grow' },
              ]}
            />
          </Row>
          <Row label="Background" wide>
            <Segmented
              label="Background"
              className={CONTROL}
              value={settings.backdrop}
              onValueChange={(backdrop) => update({ backdrop })}
              options={[
                { value: 'blur', label: 'Blur' },
                { value: 'dim', label: 'Dark' },
                { value: 'none', label: 'None' },
              ]}
            />
          </Row>
        </Section>

        <Section title="When a site can't be previewed" note={FALLBACK_NOTES[fallback]}>
          <Row label="Instead" wide>
            <Segmented
              label="When a site can't be previewed"
              className={CONTROL}
              value={fallback}
              onValueChange={(blockedFallback) => update({ blockedFallback })}
              options={[
                { value: 'window', label: 'Window' },
                ...(CAN_SPLIT ? [{ value: 'split' as const, label: 'Split view' }] : []),
                { value: 'message', label: 'Message' },
              ]}
            />
          </Row>
        </Section>
      </div>
    </main>
  );
}

/**
 * Chrome's split view for extensions (Chrome 155+; createSplit came with
 * tabs.create's splitWithTabId). Settings sync, so 'split' chosen on another
 * device shows here as the window it falls back to.
 */
const CAN_SPLIT =
  !import.meta.env.FIREFOX && typeof (browser.tabs as typeof browser.tabs & { createSplit?: unknown }).createSplit === 'function';

const FALLBACK_NOTES = {
  window: 'Opens the page in a separate window. Esc closes it.',
  split: 'Opens the page in a tab beside this one, in split view. Esc closes it.',
  message: 'Shows a message in the peek with buttons to open the page in a window or a new tab.',
} as const;

/**
 * Every control on the right of a row has this width, so their edges line up.
 * On a narrow window the row stacks (Row `wide`) and the control takes it all.
 */
const CONTROL = 'w-full shrink-0 sm:w-[min(280px,56%)]';

/** A settings group: its title and one note on the left, the controls in a card on the right. */
function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="grid gap-4 py-10 first:pt-2 md:grid-cols-[220px_minmax(0,1fr)] md:gap-12">
      <div className="flex flex-col gap-1.5">
        <h2 id={id} className="text-[15px] font-semibold tracking-[-0.01em]">
          {title}
        </h2>
        {note && <p className="max-w-prose text-[13.5px] leading-[1.6] text-pretty text-muted-foreground">{note}</p>}
      </div>
      <div className="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border bg-card px-5 dark:bg-white/[0.025]">
        {children}
      </div>
    </section>
  );
}

function Row({
  label,
  hint,
  htmlFor,
  muted,
  wide,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  muted?: boolean;
  /** Holds a CONTROL-width control: stacks under the label on narrow windows. */
  wide?: boolean;
  children: ReactNode;
}) {
  const Label = htmlFor ? 'label' : 'div';
  return (
    <div
      className={cn(
        'flex min-h-14 items-center justify-between gap-4 py-3',
        wide && 'max-sm:flex-col max-sm:items-stretch max-sm:gap-2.5',
      )}
    >
      <Label htmlFor={htmlFor} className="flex min-w-0 flex-col gap-0.5">
        <span className={cn('text-[14px] font-medium', muted && 'text-muted-foreground')}>{label}</span>
        {hint && <span className="text-[13px] text-muted-foreground">{hint}</span>}
      </Label>
      {children}
    </div>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Row label={label} hint={hint} htmlFor={id}>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </Row>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  disabled,
  onChange,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  disabled?: boolean;
  onChange: (value: number) => void;
  /** `fromKeyboard`: an arrow key, which commits on every press. */
  onCommit: (value: number, fromKeyboard: boolean) => void;
}) {
  const one = (v: number | readonly number[]) => (typeof v === 'number' ? v : (v[0] ?? value));
  const viaKeys = useRef(false);
  return (
    <Row label={label} muted={disabled} wide>
      <div
        className={cn(CONTROL, 'flex items-center gap-3')}
        onPointerDownCapture={() => (viaKeys.current = false)}
        onKeyDownCapture={() => (viaKeys.current = true)}
      >
        <Slider
          className="flex-1"
          value={[value]}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          thumbLabel={label}
          valueText={format}
          onValueChange={(v) => onChange(one(v))}
          onValueCommitted={(v) => onCommit(one(v), viaKeys.current)}
        />
        <output className="w-12 shrink-0 text-right text-[13px] text-muted-foreground tabular-nums">
          {format(value)}
        </output>
      </div>
    </Row>
  );
}

function ModifierRow({ settings, update }: { settings: Settings; update: (patch: Partial<Settings>) => void }) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 py-3">
      <div className="flex items-center gap-2.5 text-[14px] font-medium">
        <Select
          value={settings.clickModifier}
          onValueChange={(value) => value && update({ clickModifier: value as ClickModifier })}
          items={MODIFIERS}
          disabled={!settings.modifierClick}
        >
          <SelectTrigger size="sm" className="w-[88px] text-[13.5px]" aria-label="Modifier key">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(MODIFIERS) as ClickModifier[]).map((key) => (
              <SelectItem key={key} value={key}>
                {MODIFIERS[key]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <label htmlFor={id}>+ click</label>
      </div>
      <Switch
        id={id}
        aria-label={`${MODIFIERS[settings.clickModifier]} + click a link`}
        checked={settings.modifierClick}
        onCheckedChange={(modifierClick) => update({ modifierClick })}
      />
    </div>
  );
}

/** Chrome gives "Alt+Shift+P" (Windows, Linux) or "⌥⇧P" (macOS). */
/** Firefox 137+; not in the Chrome-based types. */
type FirefoxCommands = typeof browser.commands & { openShortcutSettings(): Promise<void> };

const keysOf = (shortcut: string) => (shortcut.includes('+') ? shortcut.split('+') : [...shortcut]);

function ShortcutRow() {
  const [shortcut, setShortcut] = useState<string | null>(null);

  useEffect(() => {
    void browser.commands.getAll().then((commands) => {
      setShortcut(commands.find((c) => c.name === 'peek-hovered-link')?.shortcut ?? '');
    });
  }, []);

  // Firefox opens its own shortcut settings (about:addons can't be opened as a tab).
  const edit = () =>
    void (import.meta.env.FIREFOX
      ? (browser.commands as FirefoxCommands).openShortcutSettings()
      : browser.tabs.create({ url: 'chrome://extensions/shortcuts' }));

  return (
    <Row label="Keyboard shortcut" hint="Peeks the link under the pointer">
      {shortcut === null ? null : shortcut ? (
        <Button variant="ghost" size="sm" className="-mr-1.5 px-1.5" onClick={edit} aria-label={`Change shortcut (${shortcut})`}>
          <KbdGroup>
            {keysOf(shortcut).map((key, i) => (
              <Kbd key={i}>{key}</Kbd>
            ))}
          </KbdGroup>
        </Button>
      ) : (
        <Button variant="outline" size="sm" onClick={edit}>
          Set shortcut
        </Button>
      )}
    </Row>
  );
}

/**
 * Peeks need host access to strip anti-framing headers. If the user set site
 * access to "on click" or "on specific sites", say so and offer to fix it.
 */
function SiteAccess() {
  const [granted, setGranted] = useState(true);
  const all = { origins: ['<all_urls>'] };

  useEffect(() => {
    void browser.permissions.contains(all).then(setGranted);
  }, []);

  if (granted) return null;
  return (
    <div role="alert" className="mb-6 flex gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-[13.5px] leading-[1.55]">
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" stroke={1.75} />
      <div className="flex flex-col items-start gap-2">
        <p>Site access is limited, so most links can't open in a peek.</p>
        <Button size="sm" onClick={async () => setGranted(await browser.permissions.request(all))}>
          Allow all sites
        </Button>
      </div>
    </div>
  );
}
