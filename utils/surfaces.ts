import { storage } from '#imports';

/**
 * The background colour each site painted the last time it was peeked, so the
 * next peek of that site starts on it instead of flashing white to dark (or
 * the other way round). Keyed by origin; insertion order is recency.
 */
const SURFACES_KEY = 'local:peek-surfaces';
/** Enough for the sites anyone peeks often; the least recently peeked go first. */
const MAX_ORIGINS = 200;
/** Only what theme.ts sends: it ends up in a URL and in an inline style. */
const COLOR = /^rgb\(\d{1,3} \d{1,3} \d{1,3}\)$/;

type Surfaces = Record<string, string>;

/** The remembered surface for `url`'s site, or null. */
export async function surfaceFor(url: string): Promise<string | null> {
  const surfaces = await storage.getItem<Surfaces>(SURFACES_KEY);
  return surfaces?.[new URL(url).origin] ?? null;
}

let writing = Promise.resolve();

/**
 * Background only. Writes run one at a time, so two peeks loading at once
 * can't drop each other's entry.
 */
export function rememberSurface(origin: string, color: string): Promise<void> {
  if (!COLOR.test(color)) return Promise.resolve();
  writing = writing.then(async () => {
    const surfaces = (await storage.getItem<Surfaces>(SURFACES_KEY)) ?? {};
    delete surfaces[origin]; // re-added below as the most recent
    surfaces[origin] = color;
    const origins = Object.keys(surfaces);
    for (const old of origins.slice(0, Math.max(0, origins.length - MAX_ORIGINS))) delete surfaces[old];
    await storage.setItem(SURFACES_KEY, surfaces);
  }).catch(() => {});
  return writing;
}
