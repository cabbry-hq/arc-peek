import { useEffect, useState } from 'react';
import { getSettings, updateSettings, watchSettings, type Settings } from '@/utils/settings';

/**
 * Writes run one after another: updateSettings reads, merges and writes, so
 * two quick changes in parallel would each write over the other's patch.
 */
let writes: Promise<unknown> = Promise.resolve();

function save(patch: Partial<Settings>) {
  writes = writes.then(() => updateSettings(patch)).catch(console.error);
}

/**
 * The stored settings, kept in step with other windows, and a setter that
 * shows the change at once and saves it. Open tabs pick the change up through
 * their own watchers, with no reload.
 */
export function useSettings() {
  const [settings, setSettings] = useState<Settings | null>(null);

  useEffect(() => {
    let live = true;
    void getSettings().then((value) => live && setSettings(value));
    const unwatch = watchSettings(setSettings);
    return () => {
      live = false;
      unwatch();
    };
  }, []);

  const update = (patch: Partial<Settings>) => {
    setSettings((current) => current && { ...current, ...patch });
    save(patch);
  };

  return [settings, update] as const;
}
