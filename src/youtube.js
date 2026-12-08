// YouTube ads: hides the ad boxes in the feed, search and beside the player,
// and skips any video ad that youtube-main.js couldn't take out first.
//
// It doesn't block YouTube's ad requests. YouTube notices that and shows its
// "ad blockers are not allowed" wall.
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
  let inAd = false;        // between an ad starting and the video playing
  let restored = true;     // sound and speed put back after the last ad
  let userMuted = false;   // how the sound was before the ad
  let rateBefore = 1;
  let adSince = 0;
  let watched = null;
  let card = null;

  // YouTube holds the video back for a few seconds after a skipped ad (timed:
  // 7-11 s whatever the ad's length, against the full ad when it's watched).
  // That wait is a black player with a spinner, which looks frozen, so a calm
  // card covers it instead. It lets every click through to the player.
  function showCard(player) {
    if (!card) {
      card = document.createElement('div');
      card.setAttribute('aria-live', 'polite');
      card.style.cssText = [
        'position:absolute', 'inset:0', 'z-index:59', 'display:flex', 'align-items:center',
        'justify-content:center', 'background:#000', 'pointer-events:none', 'opacity:0',
        'transition:opacity .2s ease', 'font:500 15px/1.35 "YouTube Sans",Roboto,system-ui,sans-serif',
        'color:#f1f1f1'
      ].join(';');
      // built node by node: YouTube refuses HTML strings (Trusted Types)
      const el = (css, text) => {
        const e = document.createElement('div');
        e.style.cssText = css;
        if (text) e.textContent = text;
        return e;
      };
      const box = el('display:flex;flex-direction:column;gap:10px;min-width:200px');
      const head = el('display:flex;align-items:center;gap:9px');
      head.append(el('width:8px;height:8px;border-radius:50%;background:#2dd4bf'), el('', 'Ad skipped'));
      const track = el('height:2px;border-radius:2px;background:#ffffff1f;overflow:hidden');
      const bar = el('height:100%;width:0;background:#2dd4bf;transition:width 9s cubic-bezier(.2,.6,.3,1)');
      bar.dataset.bar = '';
      track.append(bar);
      box.append(head, el('font-size:13px;font-weight:400;color:#aaa', 'Video starts in a moment'), track);
      card.append(box);
    }
    if (card.parentNode !== player) {
      player.appendChild(card);
      card.querySelector('[data-bar]').style.width = '0';
    }
    requestAnimationFrame(() => {
      if (!card.isConnected) return;
      card.style.opacity = '1';
      // fills over the usual wait, slowing near the end; never claims a time
      card.querySelector('[data-bar]').style.width = '92%';
    });
  }

  function hideCard() {
    if (!card?.isConnected) return;
    const bar = card.querySelector('[data-bar]');
    bar.style.transition = 'width .15s ease';
    bar.style.width = '100%';
    card.style.opacity = '0';
    const old = card;
    card = null;
    setTimeout(() => old.remove(), 220);
  }

  // YouTube's "Ad blockers are not allowed" wall: it pauses the video behind a
  // dialog with a close button. Close it the same way, and carry on playing.
  let wallSince = 0;
  let wallAt = 0;          // when a wall was last on screen
  let inputAt = 0;         // your last click or key press
  for (const type of ['pointerdown', 'keydown']) {
    window.addEventListener(type, (e) => { if (e.isTrusted) inputAt = Date.now(); }, true);
  }

  function closeWall(player) {
    const resume = () => {
      const v = player?.querySelector('video');
      if (v && v.paused && !v.ended) v.play().catch(() => {});
    };
    // judged by its dialog: the message element itself can measure 0×0
    let dialog = null;
    for (const wall of document.querySelectorAll('ytd-enforcement-message-view-model')) {
      const d = wall.closest('tp-yt-paper-dialog') || wall.parentElement;
      if (d && d.getClientRects().length && getComputedStyle(d).display !== 'none') { dialog = d; break; }
    }
    if (!dialog) {
      wallSince = 0;
      // YouTube's pause can land after the wall is already closed. Undo it,
      // unless you touched something since: then the pause may be yours.
      if (Date.now() - wallAt < 2000 && inputAt < wallAt) resume();
      return;
    }
    wallAt = Date.now();
    const close = dialog.querySelector('#dismiss-button button, #dismiss-button, button[aria-label="Close"], button[aria-label*="lose"]');
    if (close) close.click();
    // the close button didn't do it (or there was none): take the dialog away
    if (!wallSince) wallSince = Date.now();
    else if (Date.now() - wallSince > 400) {
      dialog.remove();
      document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((b) => b.remove());
      document.body.style.removeProperty('overflow');
      wallSince = 0;
    }
    resume();
  }

  function tick() {
    // the page can hold more than one player (hover previews, Shorts): follow
    // the one with the ad
    const players = [...document.querySelectorAll('.html5-video-player')];
    const player = players.find((p) => p.classList.contains('ad-showing') || p.classList.contains('ad-interrupting')) ||
      (inAd && watched?.isConnected ? watched : null) || document.querySelector('#movie_player') || players[0];
    if (on) closeWall(player);
    if (!player) return;
    if (player !== watched) watch(player);
    const v = player.querySelector('video');
    if (!v) return;
    const ad = on && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));

    if (ad) {
      restored = false;
      if (!inAd) {
        inAd = true;
        adSince = Date.now();
        userMuted = v.muted;
        rateBefore = v.playbackRate === 16 ? 1 : v.playbackRate || 1;
      }
      showCard(player);
      // YouTube puts its own mute state back on the video, so keep at it
      if (!v.muted) v.muted = true;
      // Same as holding the right arrow, but all the way: jump to the ad's
      // last frame and the player moves on to the next ad or the video.
      if (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) {
        v.currentTime = v.duration - 0.1;
      }
      // only for the moment before the ad's length is known
      if (v.playbackRate !== 16) v.playbackRate = 16;
      player.querySelector(SKIP)?.click();
      return;
    }

    if (!inAd) return;
    if (!restored) {
      // Ad over. Sound and speed back now, so the video starts as you left it.
      restored = true;
      if (v.playbackRate === 16) v.playbackRate = rateBefore;
      if (v.muted !== userMuted) v.muted = userMuted;
    }
    // The card stays until the video is really moving (or 30 s, whatever happens).
    const moving = v.currentTime > 0.25 && !v.paused && !player.classList.contains('buffering-mode');
    if (moving || !on || Date.now() - adSince > 30000) {
      inAd = false;
      hideCard();
    }
  }

  // React the instant an ad starts or its length becomes known, not on the
  // next timer tick. Media events don't bubble, but they do pass the player
  // on the way down (capture), so one listener on it covers every <video>.
  const wired = new WeakSet();
  function watch(player) {
    watched = player;
    if (wired.has(player)) return;
    wired.add(player);
    new MutationObserver(tick).observe(player, { attributes: true, attributeFilter: ['class'] });
    for (const type of ['loadedmetadata', 'durationchange', 'playing', 'timeupdate', 'volumechange']) {
      player.addEventListener(type, tick, true);
    }
  }

  // finds the player after YouTube's page switches, and catches anything missed
  setInterval(tick, 250);

  // Switched in the popup: takes effect at once, without a page reload.
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.ytAds) return;
      on = changes.ytAds.newValue !== false;
      style.disabled = !on;
    });
  } catch { /* Antiview restarted: this copy just keeps going */ }
})();
