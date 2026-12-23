import './style.css';
import { runPeeks } from './run';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  // Also run in about:blank / srcdoc / blob: frames, so Escape works wherever
  // focus is inside a previewed page.
  matchAboutBlank: true,
  matchOriginAsFallback: true,
  runAt: 'document_start',
  cssInjectionMode: 'ui',
  main: (ctx) => runPeeks(ctx),
});
