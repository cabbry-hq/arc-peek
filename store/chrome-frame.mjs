// The browser window around the demo pages, shared by the store images
// (render.mjs) and the videos (video/render.mjs): a desktop Chrome window's tab
// strip and toolbar, light or dark.
//
// Sizes, positions and colours were measured from a real Chromium 153 window
// (Linux, its own title bar, default colours) at 4x. The icon paths are
// Chromium's own vector icons (components/vector_icons, chrome/app/vector_icons
// and components/omnibox/browser/vector_icons; BSD licence). One difference: the
// window has no 4px side border, as on Windows, so a page fills its full width.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The frame's height in its own CSS px: tab strip 40, toolbar 46, hairline 1. */
export const FRAME_H = 87;

const THEMES = {
  light: {
    strip: '#d3e3fd', button: '#ecf3fe', caret: '#041e49', toolbar: '#ffffff', line: '#e1e3e1', field: '#edf2fa',
    text: '#1f1f1f', soft: '#474747', off: '#ababab', separator: '#a8c7fa', divider: '#d3e3fd', avatar: '#0b57d0', controls: '#5f6368',
  },
  dark: {
    strip: '#1c1e22', button: '#363840', caret: '#d3e3fd', toolbar: '#363840', line: '#44474e', field: '#22242a',
    text: '#dadbe5', soft: '#c2c3cc', off: '#74757e', separator: '#363840', divider: '#4e5059', avatar: '#c7c8d1', controls: '#e8eaed',
  },
};

// [canvas size, path]
const ICONS = {
  back: [24, 'm7.82 13l4.9 4.9c.2 .2 .29 .43 .28 .7c-.01 .27-.11 .5-.31 .7c-.2 .18-.43 .28-.7 .28a.9 .9 0 0 1-.7-.28l-6.6-6.6a.85 .85 0 0 1-.21-.32A1.08 1.08 0 0 1 4.43 12c0-.13 .02-.26 .06-.37a.85 .85 0 0 1 .21-.32l6.6-6.6a.93 .93 0 0 1 .69-.27a.98 .98 0 0 1 1.01 .99a.98 .98 0 0 1-.3 .71L7.82 11H19c.28 0 .52 .1 .71 .29c.19 .19 .29 .43 .29 .71c0 .28-.1 .52-.29 .71A.96 .96 0 0 1 19 13Z'],
  forward: [24, 'M16.18 13H5a.96 .96 0 0 1-.71-.29A.96 .96 0 0 1 4 12c0-.28 .1-.52 .29-.71A.96 .96 0 0 1 5 11h11.18l-4.9-4.9a.93 .93 0 0 1-.28-.7c.01-.26 .11-.5 .31-.7c.2-.18 .43-.28 .7-.28c.27-.01 .5 .09 .7 .28l6.6 6.6a.85 .85 0 0 1 .21 .32c.04 .12 .06 .24 .06 .38c0 .14-.02 .26-.06 .38a.85 .85 0 0 1-.21 .32l-6.6 6.6a.93 .93 0 0 1-.69 .27a.98 .98 0 0 1-1.01-.99c0-.27 .1-.51 .3-.71Z'],
  reload: [24, 'M12 20c-2.23 0-4.12-.77-5.68-2.32C4.77 16.13 4 14.23 4 12c0-2.23 .77-4.12 2.32-5.68C7.88 4.77 9.77 4 12 4c1.15 0 2.25 .24 3.3 .71A7.64 7.64 0 0 1 18 6.75V5c0-.28 .1-.52 .29-.71A.96 .96 0 0 1 19 4c.28 0 .52 .1 .71 .29c.19 .19 .29 .43 .29 .71v5c0 .28-.1 .52-.29 .71A.96 .96 0 0 1 19 11h-5a.96 .96 0 0 1-.71-.29A.96 .96 0 0 1 13 10c0-.28 .1-.52 .29-.71A.96 .96 0 0 1 14 9h3.2a5.8 5.8 0 0 0-2.19-2.2A5.91 5.91 0 0 0 12 6c-1.67 0-3.08 .58-4.25 1.75C6.58 8.92 6 10.33 6 12c0 1.67 .58 3.08 1.75 4.25C8.92 17.42 10.33 18 12 18c1.13 0 2.17-.29 3.11-.86a5.93 5.93 0 0 0 2.19-2.31c.13-.23 .32-.39 .56-.49c.24-.09 .49-.09 .74-.01a.9 .9 0 0 1 .57 .53c.12 .27 .11 .52-.03 .75a8.09 8.09 0 0 1-2.92 3.2C14.96 19.6 13.55 20 12 20Z'],
  siteInfo: [24, 'M5.0 15.5L11.01773 15.5A1.0 1.0 0 0 1 11.01773 17.5L5.0 17.5A1.0 1.0 0 0 1 5.0 15.5ZM17.6977 12.7A3.8 3.8 0 1 0 17.6977 20.3A3.8 3.8 0 1 0 17.6977 12.7ZM17.6977 14.7A1.8 1.8 0 1 0 17.6977 18.3A1.8 1.8 0 1 0 17.6977 14.7ZM12.98227 6.5L19.0 6.5A1.0 1.0 0 0 1 19.0 8.5L12.98227 8.5A1.0 1.0 0 0 1 12.98227 6.5ZM6.30228 3.7A3.8 3.8 0 1 0 6.30228 11.3A3.8 3.8 0 1 0 6.30228 3.7ZM6.30228 5.7A1.8 1.8 0 1 0 6.30228 9.3A1.8 1.8 0 1 0 6.30228 5.7Z'],
  star: [20, 'M7.33 13.9L10 12.31l2.69 1.58l-.71-3l2.31-1.98l-3.06-.27L10 5.79L8.77 8.65l-3.06 .27l2.34 1.98Zm2.67 .17l-3.42 2.04a.76 .76 0 0 1-.83-.04a.76 .76 0 0 1-.25-.34a.71 .71 0 0 1-.02-.45l.9-3.81l-3.02-2.56a.67 .67 0 0 1-.23-.38a.94 .94 0 0 1 .02-.43a.72 .72 0 0 1 .23-.34c.11-.09 .25-.14 .42-.16L7.75 7.23l1.56-3.62a.75 .75 0 0 1 .29-.34a.73 .73 0 0 1 .79 0a.75 .75 0 0 1 .29 .34L12.25 7.25l3.96 .33c.17 .02 .31 .07 .42 .17c.11 .1 .19 .22 .23 .36c.04 .14 .04 .28 .01 .42a.73 .73 0 0 1-.24 .38l-3 2.56l.9 3.81a.71 .71 0 0 1-.02 .45a.73 .73 0 0 1-.64 .49a.76 .76 0 0 1-.44-.1Zm0-4Z'],
  extensions: [20, 'M4.5 17c-.41 0-.77-.15-1.06-.44A1.44 1.44 0 0 1 3 15.5V12a2.12 2.12 0 0 0 1.42-.61A1.88 1.88 0 0 0 5 10a1.88 1.88 0 0 0-.58-1.39A2.12 2.12 0 0 0 3 8V4.5c0-.41.15-.77.44-1.06A1.44 1.44 0 0 1 4.5 3H8c0-.56.19-1.03.58-1.42A1.93 1.93 0 0 1 10 1c.56 0 1.03.19 1.42.58.39.39.58.86.58 1.42h3.5c.41 0 .77.15 1.06.44.29.29.44.65.44 1.06V8a1.94 1.94 0 0 1 1.42.58c.39.39.58.86.58 1.42 0 .56-.19 1.03-.58 1.42A1.94 1.94 0 0 1 17 12v3.5c0 .41-.15.77-.44 1.06A1.44 1.44 0 0 1 15.5 17Zm0-1.5h11v-11h-11v2.33a3.23 3.23 0 0 1 1.47 1.28C6.32 8.69 6.5 9.32 6.5 10c0 .7-.18 1.33-.53 1.91A3.12 3.12 0 0 1 4.5 13.17Z'],
  extensionPage: [16, 'M3.6 13.73c-.37 0-.69-.13-.95-.39a1.28 1.28 0 0 1-.39-.95V9.52c.42-.02.77-.18 1.05-.47A1.46 1.46 0 0 0 3.75 8c0-.41-.14-.76-.43-1.05a1.51 1.51 0 0 0-1.05-.47V3.6c0-.37.13-.69.39-.95.26-.26.57-.39.95-.39h2.68c.03-.46.21-.84.53-1.16A1.63 1.63 0 0 1 8 .63c.46 0 .86.16 1.18.47.33.31.51.7.54 1.16h2.68c.37 0 .69.13.95.39.26.26.39.57.39.95v2.68c.46.03.84.21 1.16.53.32.33.47.72.47 1.18 0 .46-.16.86-.47 1.18-.31.33-.7.51-1.16.54v2.68c0 .37-.13.69-.39.95-.26.26-.57.39-.95.39Zm.05-1.38h8.7v-8.7h-8.7v1.81c.47.25.83.61 1.09 1.07.26.46.39.95.39 1.48 0 .54-.13 1.05-.39 1.5a2.58 2.58 0 0 1-1.09 1.04Z'],
  avatar: [24, 'M5.85 17.1a10.32 10.32 0 0 1 2.85-1.54A9.75 9.75 0 0 1 12 15c1.15 0 2.25.19 3.3.56 1.05.37 2 .89 2.85 1.54a7.67 7.67 0 0 0 1.36-2.33A7.83 7.83 0 0 0 20 12c0-2.21-.78-4.11-2.34-5.66C16.11 4.78 14.21 4 12 4c-2.21 0-4.11.78-5.66 2.34C4.78 7.9 4 9.79 4 12c0 .98.16 1.91.49 2.77a7.67 7.67 0 0 0 1.36 2.33ZM12 13c-.98 0-1.81-.34-2.49-1.01C8.84 11.31 8.5 10.48 8.5 9.5c0-.98.34-1.81 1.01-2.49C10.19 6.34 11.02 6 12 6c.98 0 1.81.34 2.49 1.01.68.68 1.01 1.5 1.01 2.49 0 .99-.34 1.81-1.01 2.49C13.81 12.66 12.98 13 12 13Zm0 9a9.69 9.69 0 0 1-3.9-.79 9.99 9.99 0 0 1-3.18-2.14 9.99 9.99 0 0 1-2.14-3.18A9.69 9.69 0 0 1 2 12c0-1.38.26-2.68.79-3.9a9.99 9.99 0 0 1 2.14-3.18 9.99 9.99 0 0 1 3.18-2.14A9.69 9.69 0 0 1 12 2c1.38 0 2.68.26 3.9.79a9.99 9.99 0 0 1 3.18 2.14 9.99 9.99 0 0 1 2.14 3.18A9.69 9.69 0 0 1 22 12a9.69 9.69 0 0 1-.79 3.9 9.99 9.99 0 0 1-2.14 3.18 9.99 9.99 0 0 1-3.18 2.14A9.69 9.69 0 0 1 12 22Zm0-2c.88 0 1.72-.13 2.5-.39a7.44 7.44 0 0 0 2.15-1.11 7.44 7.44 0 0 0-2.15-1.11A7.96 7.96 0 0 0 12 17c-.88 0-1.71.13-2.5.39a7.44 7.44 0 0 0-2.15 1.11 7.44 7.44 0 0 0 2.15 1.11A7.96 7.96 0 0 0 12 20Zm0-9c.43 0 .79-.14 1.07-.43.28-.28.43-.64.43-1.07s-.14-.79-.43-1.07A1.45 1.45 0 0 0 12 8c-.43 0-.79.14-1.07.43-.28.28-.43.64-.43 1.07s.14.79.43 1.07c.28.28.64.43 1.07.43Z'],
  menu: [20, 'M10 16a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm0-4.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3ZM10 7a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z'],
  close: [24, 'm12 13.59l-4.8 4.81a1.08 1.08 0 0 1-.8 .32A1.08 1.08 0 0 1 5.29 17.6c0-.32 .11-.58 .32-.8L10.41 12L5.61 7.2a1.08 1.08 0 0 1-.32-.8A1.08 1.08 0 0 1 6.4 5.29c.32 0 .59 .11 .8 .32L12 10.41l4.81-4.8c.21-.21 .48-.32 .8-.32A1.08 1.08 0 0 1 18.71 6.4c0 .32-.11 .59-.32 .8L13.59 12l4.81 4.81c.21 .21 .32 .48 .32 .8a1.08 1.08 0 0 1-1.11 1.11a1.08 1.08 0 0 1-.8-.32Z'],
  caret: [16, 'M7.74 10.24a.61 .61 0 0 1-.22-.14L4.35 6.93a.65 .65 0 0 1-.2-.49a.72 .72 0 0 1 .22-.49a.67 .67 0 0 1 .98 0L8 8.62l2.67-2.67a.65 .65 0 0 1 .49-.2a.7 .7 0 0 1 .49 .22a.67 .67 0 0 1 0 .98l-3.16 3.15a.61 .61 0 0 1-.22 .14a.68 .68 0 0 1-.26 .06a.68 .68 0 0 1-.26-.05Z'],
  add: [16, 'M7.31 8.69H4.56a.67 .67 0 0 1-.49-.2a.66 .66 0 0 1-.2-.49a.67 .67 0 0 1 .2-.49a.66 .66 0 0 1 .49-.2h2.75V4.56c0-.19 .07-.36 .2-.49a.66 .66 0 0 1 .49-.2a.67 .67 0 0 1 .49 .2a.66 .66 0 0 1 .2 .49v2.75h2.75c.19 0 .36 .07 .49 .2a.66 .66 0 0 1 .2 .49a.67 .67 0 0 1-.2 .49a.66 .66 0 0 1-.49 .2H8.69v2.75a.67 .67 0 0 1-.2 .49a.66 .66 0 0 1-.49 .2a.67 .67 0 0 1-.49-.2a.66 .66 0 0 1-.2-.49Z'],
};

/** An icon centred on (x, y); `right` measures x from the window's right edge. */
function icon(name, { x, right, y, size, color }) {
  const [canvas, d] = ICONS[name];
  const side = right === undefined ? `left:${x - size / 2}px` : `right:${right - size / 2}px`;
  return `<svg style="${side};top:${y - size / 2}px" width="${size}" height="${size}" viewBox="0 0 ${canvas} ${canvas}"><path fill="${color}" d="${d}"/></svg>`;
}

/** A 16px icon in the flow of a line. */
const inline = (name, color) => `<svg width="16" height="16" viewBox="0 0 ${ICONS[name][0]} ${ICONS[name][0]}"><path fill="${color}" fill-rule="evenodd" d="${ICONS[name][1]}"/></svg>`;

const FAVICONS = {
  // The Margin: a serif M on its rust accent.
  margin: `<rect width="16" height="16" rx="3.5" fill="#b4441f"/><path fill="#fff" d="M3 12v-.9l1-.2V5.1l-1-.2V4h2.9L8 9.2 10.1 4H13v.9l-1 .2v5.8l1 .2v.9h-3.2v-.9l.9-.2V6.3L8.4 12h-.9L5.1 6.3v4.6l.9.2v.9Z"/>`,
  // The field guide's own logo.
  guide: `<defs><linearGradient id="fg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#2456d6"/><stop offset="1" stop-color="#18a0a8"/></linearGradient></defs><rect width="16" height="16" rx="4.5" fill="url(#fg)"/>`,
  // Night Notes: a gold crescent on its night blue.
  sky: `<rect width="16" height="16" rx="8" fill="#26345f"/><path fill="#f2c46d" d="M9.9 3.4a4.9 4.9 0 1 0 2.8 6.7 4.1 4.1 0 0 1-2.8-6.7Z"/>`,
};
const favicon = (name) => (FAVICONS[name]
  ? `<svg class="fav" viewBox="0 0 16 16">${FAVICONS[name]}</svg>`
  : `<img class="fav" src="data:image/png;base64,${fs.readFileSync(path.resolve(here, '../public/icon/48.png')).toString('base64')}">`);

const TABS = {
  margin: { icon: 'margin', title: 'Links that open in place · The Margin' },
  memex: { icon: 'guide', title: 'Memex · Field Guide to Computing' },
  xanadu: { icon: 'guide', title: 'Project Xanadu · Field Guide to Computing' },
  sky: { icon: 'sky', title: 'What to look for this December · Night Notes' },
  settings: { icon: 'arc-peek', title: 'Arc Peek settings' },
};
/** What the window shows for each address: its tabs (the first is the active one). */
const PAGES = {
  'margin.example/article.html': { tabs: ['margin', 'sky', 'xanadu'] },
  'fieldguide.example/memex.html': { tabs: ['memex', 'margin', 'sky'] },
  'nightsky.example/sky.html': { tabs: ['sky', 'margin', 'xanadu'] },
  // Chrome names the extension before the address of one of its pages. The id is the store listing's.
  'Arc Peek: Link preview': { tabs: ['settings', 'margin', 'sky'], url: 'chrome-extension://cemmifilbjnnfldldefdakgljjloajhb/options.html' },
};

export const FRAME_CSS = `
.chrome { position: relative; height: ${FRAME_H}px; overflow: hidden; font-family: 'Noto Sans', 'Segoe UI', system-ui, sans-serif; font-weight: 400;
  letter-spacing: 0; text-align: left; white-space: nowrap; -webkit-font-smoothing: antialiased; }
.chrome > *, .chrome .tab > * { position: absolute; }
.chrome .tab { top: 0; width: 232px; height: 40px; }
.chrome .fav { left: 8px; top: 12px; width: 16px; height: 16px; display: block; border-radius: 0; }
.chrome .title { left: 32px; top: 10px; width: 171px; height: 20px; font-size: 13px; line-height: 20px; letter-spacing: -0.15px; overflow: hidden;
  -webkit-mask-image: linear-gradient(90deg, #000 148px, transparent 171px); }
.chrome .address { font-size: 14px; line-height: 20px; }
.chrome .address b { font-weight: 400; color: var(--text); }
`;

/** The active tab's outline, with the flared feet that join it to the toolbar. */
const ACTIVE_TAB = 'M0 40a12 12 0 0 0 12-12V16A10 10 0 0 1 22 6h212a10 10 0 0 1 10 10v12a12 12 0 0 0 12 12Z';

/**
 * The frame around the page at `address` (one of PAGES), `width` px wide on the
 * canvas and drawn at `scale`: its HTML (with FRAME_CSS on the page) and its
 * height on the canvas.
 */
export function chromeFrame({ address, theme = 'light', width, scale = 1 }) {
  const c = THEMES[theme];
  if (!PAGES[address]) throw new Error(`no window for ${address}: add it to PAGES in chrome-frame.mjs`);
  const { tabs, url } = PAGES[address];
  const chip = url ? address : '';
  const slash = address.indexOf('/');
  const X0 = 40; // the first tab's left edge
  const W = 238; // from one tab to the next
  const tabHtml = tabs.map((name, i) => {
    const t = TABS[name];
    const color = i ? c.soft : c.text;
    return `<div class="tab" style="left:${X0 + i * W}px">${favicon(t.icon)}<div class="title" style="color:${color}">${t.title}</div>
      ${icon('close', { x: 217, y: 20, size: 14, color })}</div>${i ? `<i style="left:${X0 + (i + 1) * W - 4}px;top:12px;width:2px;height:16px;border-radius:1px;background:${c.separator}"></i>` : ''}`;
  }).join('');
  const bar = 63; // the toolbar's middle line
  const html = `<div class="chrome" style="width:${width / scale}px;zoom:${scale};--text:${c.text};background:${c.strip}">
    <i style="left:6px;top:6px;width:28px;height:28px;border-radius:10px;background:${c.button}"></i>
    ${icon('caret', { x: 20, y: 20, size: 18.75, color: c.caret })}
    <i style="left:0;right:0;top:40px;height:46px;border-radius:8px 8px 0 0;background:${c.toolbar}"></i>
    <i style="left:0;right:0;top:86px;height:1px;background:${c.line}"></i>
    <svg style="left:${X0 - 12}px;top:0" width="256" height="40" viewBox="0 0 256 40"><path d="${ACTIVE_TAB}" fill="${c.toolbar}"/></svg>
    ${tabHtml}
    ${icon('add', { x: X0 + tabs.length * W + 14, y: 20, size: 19.5, color: c.soft })}
    <svg style="right:10px;top:14px" width="76" height="12" viewBox="0 0 76 12" fill="none" stroke="${c.controls}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1.25 10.75h9.5M33.25 1.25h9.5v9.5h-9.5ZM66.2 2.2l7.6 7.6M73.8 2.2l-7.6 7.6"/></svg>
    ${icon('back', { x: 19, y: bar, size: 20, color: c.off })}
    ${icon('forward', { x: 55, y: bar, size: 20, color: c.off })}
    ${icon('reload', { x: 91, y: bar, size: 20, color: c.soft })}
    <i style="left:117px;right:139px;top:46px;height:34px;border-radius:17px;background:${c.field}"></i>
    <div class="address" style="left:122px;top:51px;height:24px;display:flex;align-items:center;color:${c.soft}">
      <span style="display:flex;align-items:center;height:24px;gap:4px;padding:0 ${chip ? 9 : 4}px 0 4px;border-radius:12px;background:${c.toolbar};color:${c.text};font-size:13px;margin-right:8px">
        ${inline(chip ? 'extensionPage' : 'siteInfo', c.text)}${chip}</span><span style="position:relative;top:1px">${url ?? `<b>${address.slice(0, slash)}</b>${address.slice(slash)}`}</span></div>
    ${icon('star', { right: 163, y: bar, size: 20, color: c.soft })}
    ${icon('extensions', { right: 113, y: bar, size: 20, color: c.soft })}
    <i style="right:85px;top:55px;width:2px;height:16px;border-radius:1px;background:${c.divider}"></i>
    ${icon('avatar', { right: 59, y: bar, size: 19.5, color: c.avatar })}
    ${icon('menu', { right: 23, y: bar, size: 20, color: c.soft })}
  </div>`;
  return { html, height: FRAME_H * scale };
}
