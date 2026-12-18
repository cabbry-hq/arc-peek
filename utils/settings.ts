import { storage } from '#imports';
import type { ToBackground } from './messages';

export type OpenAnimation = 'slideIn' | 'growIn';
export type ClickModifier = 'shift' | 'alt';
export type Backdrop = 'blur' | 'dim' | 'none';
/**
 * What happens when a site still refuses to load inside the peek. 'split'
 * opens it in a tab beside this one (Chrome's split view, 155+); where that
 * isn't available, it opens a window.
 */
export type BlockedFallback = 'window' | 'split' | 'message';
/**
 * What shows while a link is held: a ring at the pointer, the link itself
 * filling, or the page dimming around the link.
 */
export type HoldStyle = 'ring' | 'fill' | 'spotlight';

export interface Settings {
  /** Click and hold a link (or image) until the ring fills to peek it. */
  holdToPeek: boolean;
  /** How long to hold, in ms. */
  holdDuration: number;
  holdStyle: HoldStyle;
  /** Modifier + click to peek. */
  modifierClick: boolean;
  clickModifier: ClickModifier;
  animation: OpenAnimation;
  backdrop: Backdrop;
  /** Peek size, in percent of the viewport. */
  width: number;
  height: number;
  blockedFallback: BlockedFallback;
  /** The peek's title bar collapsed to a thin strip with a menu (set from the peek's menu). */
  compactBar: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  holdToPeek: true,
  holdDuration: 500,
  holdStyle: 'ring',
  modifierClick: true,
  clickModifier: 'shift',
  animation: 'slideIn',
  backdrop: 'blur',
  width: 88,
  height: 94,
  blockedFallback: 'window',
  compactBar: false,
};

export const SIZE_LIMITS = { min: 40, max: 100 } as const;
/**
 * Firefox opens its own Link Preview after a 1 s press, over the peek, and it
 * then eats the next Esc or click. Holds there stay well under that.
 */
export const HOLD_LIMITS = { min: 250, max: import.meta.env.FIREFOX ? 900 : 1200 } as const;

export const settingsItem = storage.defineItem<Settings>('sync:settings', {
  fallback: DEFAULT_SETTINGS,
});

/** The values each choice may take; anything else falls back to the default. */
const CHOICES: { [K in keyof Settings]?: readonly Settings[K][] } = {
  holdStyle: ['ring', 'fill', 'spotlight'],
  clickModifier: ['shift', 'alt'],
  animation: ['slideIn', 'growIn'],
  backdrop: ['blur', 'dim', 'none'],
  blockedFallback: ['window', 'split', 'message'],
};

/**
 * Keep only known keys with the right type (and, for choices, a known value),
 * filling in the rest from the defaults: older versions stored keys that no
 * longer exist (dragLinks, ...).
 */
function normalize(stored: Partial<Settings> | null | undefined, base: Settings = DEFAULT_SETTINGS): Settings {
  const settings = { ...base };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const value = stored?.[key];
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    const allowed = CHOICES[key] as readonly unknown[] | undefined;
    if (allowed && !allowed.includes(value)) continue;
    (settings as Record<string, unknown>)[key] = value;
  }
  // Sync storage can be written by any of the user's devices (or an older
  // version): keep numbers inside what the settings page offers.
  settings.width = clamp(settings.width, SIZE_LIMITS);
  settings.height = clamp(settings.height, SIZE_LIMITS);
  settings.holdDuration = clamp(settings.holdDuration, HOLD_LIMITS);
  return settings;
}

function clamp(value: number, { min, max }: { min: number; max: number }) {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export async function getSettings(): Promise<Settings> {
  return normalize(await settingsItem.getValue());
}

/**
 * Save a change from an extension page. The background applies it
 * (writeSettings), so two open settings pages can't overwrite each other.
 */
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  return browser.runtime.sendMessage({ type: 'settings:update', patch } satisfies ToBackground);
}

let writes: Promise<unknown> = Promise.resolve();

/** Read-modify-write, one at a time. Only the background calls this. */
export function writeSettings(patch: Partial<Settings>): Promise<Settings> {
  const run = writes.then(async () => {
    // An invalid value in the patch keeps the current one, not the default.
    const current = await getSettings();
    const next = normalize({ ...current, ...patch }, current);
    await settingsItem.setValue(next);
    return next;
  });
  writes = run.catch(() => {});
  return run;
}

export function watchSettings(cb: (settings: Settings) => void) {
  return settingsItem.watch((value) => cb(normalize(value)));
}

/**
 * Versions up to 1.3.x stored three loose keys in sync storage. Fold them into
 * the settings object once, so existing users keep their choices.
 */
export async function migrateLegacySettings() {
  const legacy = await browser.storage.sync.get([
    'enableDrag',
    'enableShiftClick',
    'animationOption',
  ]);
  if (Object.keys(legacy).length === 0) return;

  const patch: Partial<Settings> = {};
  // Drag-to-peek became click-and-hold; someone who switched gestures off
  // keeps them off.
  if (legacy.enableDrag === false) patch.holdToPeek = false;
  if (typeof legacy.enableShiftClick === 'boolean') patch.modifierClick = legacy.enableShiftClick;
  if (legacy.animationOption === 'growIn') patch.animation = 'growIn';

  await writeSettings(patch);
  await browser.storage.sync.remove(['enableDrag', 'enableShiftClick', 'animationOption']);
}
