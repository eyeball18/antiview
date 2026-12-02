// YouTube ads: skips video ads the moment they start and hides the ad boxes in
// the feed, search and beside the player.
//
// It doesn't block YouTube's ad requests. YouTube notices that and shows its
// "ad blockers are not allowed" wall; an ad that plays for a split second
// muted, then ends, looks like a normal ad to it.
(() => {
  // on the page, not in this script's world: a copy put in after an Antiview
  // restart sees the one already running and leaves it to it
  const root = document.documentElement;
  if (!root || root.dataset.antiviewYt) return;
  root.dataset.antiviewYt = '1';

  const HIDE = [
    'ytd-ad-slot-renderer',
    'ytd-in-feed-ad-layout-renderer',
    'ytd-promoted-sparkles-web-renderer',
    'ytd-promoted-video-renderer',
    'ytd-display-ad-renderer',
    'ytd-banner-promo-renderer',
    'ytd-statement-banner-renderer',
    'ytd-companion-slot-renderer',
    'ytd-action-companion-ad-renderer',
    'ytd-player-legacy-desktop-watch-ads-renderer',
    'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    '#player-ads',
    '#masthead-ad',
    // the empty tile an ad leaves in the home grid
    'ytd-rich-item-renderer:has(ytd-ad-slot-renderer)',
    'ytd-rich-section-renderer:has(ytd-statement-banner-renderer)',
    '.ytp-ad-overlay-container',
    // m.youtube.com
    'ad-slot-renderer',
    'ytm-promoted-sparkles-web-renderer',
    'ytm-companion-ad-renderer'
  ];

  const style = document.createElement('style');
  style.textContent = `${HIDE.join(',\n')} { display: none !important; }`;
  (document.head || document.documentElement).appendChild(style);

  const SKIP = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button';

  let on = true;
  let mutedByUs = false;
  let rateBefore = 1;
  let watched = null;

  function tick() {
    if (!on) return;
    const player = document.querySelector('#movie_player, .html5-video-player');
    if (!player) return;
    if (player !== watched) watch(player);
    const v = player.querySelector('video');
    const ad = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');

    if (ad && v) {
      // Same as holding the right arrow, but all the way: jump to the ad's
      // last frame and the player moves straight on to the video.
      if (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) {
        v.currentTime = v.duration - 0.1;
      }
      player.querySelector(SKIP)?.click();
      if (!mutedByUs) {
        rateBefore = v.playbackRate || 1;
        if (!v.muted) { v.muted = true; mutedByUs = true; }
        else mutedByUs = 'already';
      }
      // only a backup, for an ad whose length isn't known yet or that
      // refuses the jump: you never hear it either way
      if (v.playbackRate !== 16) v.playbackRate = 16;
    } else if (mutedByUs && v) {
      // ad over: put sound and speed back the way they were
      if (mutedByUs === true) v.muted = false;
      if (v.playbackRate === 16) v.playbackRate = rateBefore;
      mutedByUs = false;
    }
  }

  // React the instant an ad starts or its length becomes known, not on the
  // next timer tick. Media events don't bubble, but they do pass the player
  // on the way down (capture), so one listener on it covers every <video>.
  function watch(player) {
    watched = player;
    new MutationObserver(tick).observe(player, { attributes: true, attributeFilter: ['class'] });
    for (const type of ['loadedmetadata', 'durationchange', 'playing']) {
      player.addEventListener(type, tick, true);
    }
  }

  // finds the player after YouTube's page switches, and catches anything missed
  setInterval(tick, 500);

  // Switched in the popup: takes effect at once, without a page reload.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.ytAds) return;
      on = changes.ytAds.newValue !== false;
      style.disabled = !on;
    });
  } catch { /* Antiview restarted: this copy just keeps going */ }
})();
