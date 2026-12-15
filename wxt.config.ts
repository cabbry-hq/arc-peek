import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  // React for the settings page (shadcn/ui on Base UI). The content script and the peek page stay plain TS.
  modules: ['@wxt-dev/module-react'],
  vite: () => ({ plugins: [tailwindcss()] }),
  manifest: {
    name: 'Arc Peek: Link preview',
    description:
      'Preview links in a floating window without leaving the page, like Peek in the Arc browser.',
    permissions: ['storage', 'declarativeNetRequest', 'webNavigation', 'contextMenus'],
    host_permissions: ['<all_urls>'],
    action: { default_title: 'Arc Peek settings' },
    commands: {
      'peek-hovered-link': {
        suggested_key: { default: 'Alt+Shift+P' },
        description: 'Peek the link under the mouse pointer',
      },
    },
    // The peek page wraps the previewed site. Loading it from a chrome-extension://
    // URL lets it skip the host page's own CSP (frame-src), so we never have to
    // weaken the CSP of the page the user is reading.
    web_accessible_resources: [{ resources: ['peek.html'], matches: ['<all_urls>'] }],
  },
});
