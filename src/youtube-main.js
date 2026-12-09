// YouTube ads, sound: while an ad plays it is muted through the player's own
// mute (what its mute button does), and your sound comes back with the video.
// youtube.js has the ad's Skip button pressed as soon as it shows.
//
// Nothing else about the ad is touched. Since Dec 2026 YouTube blocks the video
// outright ("Video playback is blocked...") when the ads are taken out of its
// data, or a script jumps an ad, speeds it up or clicks Skip (tried 8-9 Dec
// 2026). The player's own mute is fine (tested 9 Dec 2026).
//
// Runs in the page's own world: the player's mute() lives there.
(() => {
  // a fresh copy (after an Antiview restart) takes over from the one before
  const KEY = Symbol.for('antiview.ytMute');
  const me = {};
  window[KEY] = me;

  // the popup switch, passed on by youtube.js
  let off = false;
  document.addEventListener('antiview:yt-off', () => { off = true; tick(); });
  document.addEventListener('antiview:yt-on', () => { off = false; tick(); });

  let mutedByUs = false;
  let timer = 0;

  function tick() {
    if (window[KEY] !== me) { clearInterval(timer); return; }
    const player = document.getElementById('movie_player');
    if (!player || typeof player.isMuted !== 'function') return;
    const ad = !off && (player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting'));
    if (ad) {
      // once per ad: if you unmute it yourself, it stays as you set it
      if (!mutedByUs && !player.isMuted()) {
        player.mute();
        mutedByUs = true;
      }
    } else if (mutedByUs) {
      mutedByUs = false;
      if (player.isMuted()) player.unMute();
    }
  }

  // Mute the instant the player turns to an ad, not on the next timer tick.
  const wired = new WeakSet();
  function watch() {
    const player = document.getElementById('movie_player');
    if (!player || wired.has(player)) return;
    wired.add(player);
    new MutationObserver(tick).observe(player, { attributes: true, attributeFilter: ['class'] });
  }
  timer = setInterval(() => { watch(); tick(); }, 250);
})();
