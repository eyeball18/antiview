// YouTube ads, step one: take the ads out of the video's data before the
// player reads it. The player then has no ad to play, so nothing is blocked
// and nothing is skipped, which is what YouTube looks for.
// youtube.js stays as the backup for any ad that still gets through.
//
// Runs in the page's own world (it has to change what YouTube's code sees).
(() => {
  const MARK = Symbol.for('antiview.ytMain');
  if (window[MARK]) return;
  Object.defineProperty(window, MARK, { value: true });

  const KEYS = ['adPlacements', 'adSlots', 'playerAds'];
  // Leave the "ad blockers are not allowed" wall (auxiliaryUi.messageRenderers)
  // in the data: without it YouTube won't play the video at all ("Something
  // went wrong", tried 8 Dec 2026). youtube.js closes it instead.

  function strip(o) {
    if (!o || typeof o !== 'object') return o;
    for (const t of [o, o.playerResponse, o.response?.playerResponse]) {
      if (!t || typeof t !== 'object') continue;
      for (const k of KEYS) if (k in t) delete t[k];
    }
    if (Array.isArray(o)) o.forEach(strip);
    return o;
  }

  // Proxies, so the functions still look like the browser's own to the page.
  JSON.parse = new Proxy(JSON.parse, {
    apply: (fn, self, args) => strip(Reflect.apply(fn, self, args))
  });
  Response.prototype.json = new Proxy(Response.prototype.json, {
    apply: (fn, self, args) => Reflect.apply(fn, self, args).then(strip)
  });

  // The first video's data comes in the page itself: var ytInitialPlayerResponse = {...}
  let initial;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get: () => initial,
      set: (v) => { initial = strip(v); }
    });
  } catch { /* already set by the page: the player reads it through JSON.parse anyway */ }
})();
