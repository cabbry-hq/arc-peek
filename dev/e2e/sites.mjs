// Sites shared by the Playwright suites and the real-Chrome runner.

/** Pages to peek from a neutral host page (example.com). */
export const TARGETS = [
  'https://www.google.com/search?q=arc+browser',
  'https://www.youtube.com/',
  'https://www.facebook.com/',
  'https://www.instagram.com/',
  'https://x.com/',
  'https://www.reddit.com/r/programming/',
  'https://en.wikipedia.org/wiki/Arc_(web_browser)',
  'https://de.wikipedia.org/wiki/Müller',
  'https://www.amazon.com/',
  'https://www.linkedin.com/',
  'https://github.com/wxt-dev/wxt',
  'https://stackoverflow.com/questions',
  'https://www.nytimes.com/',
  'https://www.bbc.com/news',
  'https://www.netflix.com/',
  'https://www.twitch.tv/',
  'https://www.microsoft.com/',
  'https://www.apple.com/',
  'https://chatgpt.com/',
  'https://medium.com/',
  'https://discord.com/',
  'https://www.pinterest.com/',
  'https://www.tiktok.com/',
  'https://www.yahoo.com/',
  'https://www.bing.com/search?q=arc',
  'https://www.ebay.com/',
  'https://edition.cnn.com/',
  'https://www.imdb.com/',
  'https://open.spotify.com/',
  'https://www.paypal.com/',
  'https://www.notion.so/',
  'https://www.figma.com/',
  'https://www.google.com/maps',
  'https://news.ycombinator.com/',
  'http://github.com/',                       // http -> https redirect
  'https://github.com/settings/profile',      // redirect to login
  'https://developer.mozilla.org/en-US/docs/Web/HTML/Element/iframe#attributes', // fragment
  'https://www.google.com/url?q=https://github.com/&sa=D', // tracker redirect
];

/** Pages to peek *from*: a link on the page itself is peeked. */
export const HOST_PAGES = [
  'https://www.facebook.com/',
  'https://www.reddit.com/r/programming/',
  'https://www.youtube.com/',
  'https://en.wikipedia.org/wiki/Web_browser',
  'https://github.com/trending',
  'https://news.ycombinator.com/',
  'https://www.bbc.com/news',
  'https://stackoverflow.com/questions',
  'https://x.com/',
  'https://www.amazon.com/',
  'https://www.google.com/search?q=arc+browser+peek',
  'https://duckduckgo.com/html/?q=arc+browser',
];
