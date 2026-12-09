// YouTube ads: YouTube's own Skip button is pressed the moment it appears,
// with a real click made by the service worker (ytSkip in background.js). The
// ad's sound is handled by youtube-main.js (muted until the video starts).
//
// Since Dec 2026 YouTube blocks the video outright ("Video playback is
// blocked...") the moment a script clicks Skip, jumps an ad to its end or
// speeds it up, and right after ad boxes were hidden with CSS (all tried
// 9 Dec 2026). A real click is what you do yourself, and YouTube takes it.
// So this script changes nothing on the page: no styles, no attributes.
(() => {
  // a fresh copy (after an Antiview restart) takes over from the one before
  document.dispatchEvent(new CustomEvent('antiview:yt-takeover'));
  let retired = false;
  document.addEventListener('antiview:yt-takeover', () => { retired = true; }, { once: true });

  // Switched in the popup: takes effect at once, without a page reload.
  let on = true;
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (retired || area !== 'local' || !changes.ytAds) return;
      on = changes.ytAds.newValue !== false;
      // youtube-main.js (the page's world) can't read settings: tell it
      document.dispatchEvent(new CustomEvent(on ? 'antiview:yt-on' : 'antiview:yt-off'));
    });
  } catch { /* Antiview restarted: the fresh copy carries on */ }

  // Skip is pressed in the page itself only: in a player embedded on another
  // site the click would need the frame's position too.
  if (window.top !== window) return;

  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button';
  let askedAt = 0;
  let asks = 0;            // presses asked for since this Skip button showed up
  let timer = 0;

  function alive() {
    if (retired) return false;
    try { return !!chrome.runtime?.id; } catch { return false; }
  }

  function tick() {
    if (!alive()) { clearInterval(timer); return; }
    const player = document.getElementById('movie_player');
    const ad = player && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    const button = ad ? player.querySelector(SKIP) : null;
    if (!button || !button.offsetParent || !button.getClientRects().length) { asks = 0; return; }
    // only while you can see the tab: a hidden tab's ad plays on, muted
    if (!on || document.visibilityState !== 'visible') return;
    // one press at a time; if a few don't take, the button is left to you
    if (Date.now() - askedAt < 1500 || asks >= 4) return;
    askedAt = Date.now();
    asks++;
    try {
      chrome.runtime.sendMessage({ type: 'antiview:yt-skip' })
        .then((res) => console.debug('[Antiview] YouTube Skip:', res?.result))
        .catch(() => {});
    } catch { /* Antiview restarted: the fresh copy carries on */ }
  }

  // React when the button appears, not only on the next timer tick: YouTube
  // swaps the player's classes and the ad's controls as an ad starts.
  const wired = new WeakSet();
  function watch() {
    const player = document.getElementById('movie_player');
    if (!player || wired.has(player)) return;
    wired.add(player);
    new MutationObserver(tick).observe(player, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true });
  }
  timer = setInterval(() => { watch(); tick(); }, 250);
})();
