import { storage } from '#imports';

export type OpenAnimation = 'slideIn' | 'growIn';
export type ClickModifier = 'shift' | 'alt';
export type Backdrop = 'blur' | 'dim' | 'none';
/** What happens when a site still refuses to load inside the peek. */
export type BlockedFallback = 'window' | 'message';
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
}

export const DEFAULT_SETTINGS: Settings = {
  holdToPeek: true,
  holdDuration: 500,
  holdStyle: 'fill',
  modifierClick: true,
  clickModifier: 'shift',
  animation: 'slideIn',
  backdrop: 'blur',
  width: 88,
  height: 94,
  blockedFallback: 'window',
};

export const SIZE_LIMITS = { min: 40, max: 100 } as const;
export const HOLD_LIMITS = { min: 250, max: 1200 } as const;

export const settingsItem = storage.defineItem<Settings>('sync:settings', {
  fallback: DEFAULT_SETTINGS,
});

/** The values each choice may take; anything else falls back to the default. */
const CHOICES: { [K in keyof Settings]?: readonly Settings[K][] } = {
  holdStyle: ['ring', 'fill', 'spotlight'],
  clickModifier: ['shift', 'alt'],
  animation: ['slideIn', 'growIn'],
  backdrop: ['blur', 'dim', 'none'],
  blockedFallback: ['window', 'message'],
};

/**
 * Keep only known keys with the right type (and, for choices, a known value),
 * filling in the rest from the defaults: older versions stored keys that no
 * longer exist (dragLinks, ...).
 */
function normalize(stored: Partial<Settings> | null | undefined): Settings {
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    const value = stored?.[key];
    if (typeof value !== typeof DEFAULT_SETTINGS[key]) continue;
    const allowed = CHOICES[key] as readonly unknown[] | undefined;
    if (allowed && !allowed.includes(value)) continue;
    (settings as Record<string, unknown>)[key] = value;
  }
  return settings;
}

export async function getSettings(): Promise<Settings> {
  return normalize(await settingsItem.getValue());
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await settingsItem.setValue(next);
  return next;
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

  await updateSettings(patch);
  await browser.storage.sync.remove(['enableDrag', 'enableShiftClick', 'animationOption']);
}
