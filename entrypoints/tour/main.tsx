import '@fontsource-variable/geist';
import './style.css';
import peekCss from '../content/style.css?inline';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ContentScriptContext } from 'wxt/utils/content-script-context';
import { runPeeks } from '../content/run';
import { peekReady, peekShown } from './peek-state';
import Tour from './Tour';

// Follow the system theme, live.
const dark = matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => document.documentElement.classList.toggle('dark', dark.matches);
applyTheme();
dark.addEventListener('change', applyTheme);

// Browsers run no content scripts on an extension's own pages, so this page
// runs the peek code itself: what the tour shows is the real thing.
// Offline the gestures still work, on a peek that says its page can't show.
void runPeeks(new ContentScriptContext('tour'), { css: peekCss, onShown: peekShown, onReady: peekReady, keepBlocked: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Tour />
  </StrictMode>,
);
