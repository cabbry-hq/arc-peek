import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

/**
 * The oldest Firefox the add-on is for: the 153 ESR. 140 can't animate a
 * dialog's ::backdrop (so every peek fell back to a window) and has no
 * Navigation API, which keeps frame-busters from taking over the tab.
 */
const FIREFOX_MIN = '153.0';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  // React for the settings page (shadcn/ui on Base UI). The content script and the peek page stay plain TS.
  modules: ['@wxt-dev/module-react'],
  // Firefox takes Manifest V3 as Chrome does, so both read one manifest (WXT would give Firefox V2,
  // which has no `action` or DNR session rules).
  manifestVersion: 3,
  vite: () => ({ plugins: [tailwindcss()] }),
  zip: {
    // Mozilla's reviewers rebuild the Firefox zip from the sources zip. The store
    // art and the dev pages and tests aren't part of the add-on.
    excludeSources: ['store/**', 'dev/**', 'dist/**'],
  },
  manifest: ({ browser, command }) => ({
    // `pnpm dev` (serve) gets its own name, so the dev copy is easy to tell
    // apart in the toolbar and on chrome://extensions. Builds and zips keep the store name.
    name: command === 'serve' ? 'Arc Peek (dev)' : 'Arc Peek: Link preview',
    description:
      'Preview links without leaving the page, like Peek in the Arc browser.',
    permissions: ['storage', 'declarativeNetRequest', 'webNavigation', 'contextMenus', 'scripting'],
    host_permissions: ['<all_urls>'],
    homepage_url: 'https://cabbry.com/arc-peek/',
    action: { default_title: command === 'serve' ? 'Arc Peek (dev) settings' : 'Arc Peek settings' },
    commands: {
      'peek-hovered-link': {
        suggested_key: { default: 'Alt+Shift+P' },
        description: 'Peek the link under the pointer',
      },
    },
    // The peek page wraps the previewed site. Loading it from a chrome-extension://
    // URL lets it skip the host page's own CSP (frame-src), so we never have to
    // weaken the CSP of the page the user is reading.
    web_accessible_resources: [{ resources: ['peek.html'], matches: ['<all_urls>'] }],
    ...(browser === 'firefox' && {
      browser_specific_settings: {
        gecko: {
          // Manifest V3 add-ons need an id of their own. Fixed once the add-on is on AMO.
          id: 'arc-peek@cabbry.com',
          strict_min_version: FIREFOX_MIN,
          // Shown when the add-on is installed. Arc Peek sends nothing anywhere:
          // settings stay in the browser's own storage.
          data_collection_permissions: { required: ['none'] },
        },
      },
    }),
  }),
});
