/**
 * Antiview - player enhancements (ISOLATED world, every frame).
 *
 * Free streaming sites nearly always put the real <video> inside a cross-origin
 * iframe from an embed host, while keyboard focus stays in the top frame. So this
 * script runs in BOTH: the top frame captures keystrokes and broadcasts them
 * down; whichever frame actually owns a video acts on them and shows the toast.
 *
 * Nothing here touches a video the user hasn't started interacting with, and
 * every feature is individually switchable from the popup.
 */

(() => {
  if (window.__antiviewPlayer) return;
  window.__antiviewPlayer = true;

  const DEFAULTS = {
    hotkeys: true,
    rememberPosition: true,
    rememberVolume: true,
    skipSeconds: 85,        // typical anime opening
    seekStep: 5,
    blockPauseOnBlur: true,
    autoDub: false,
    autoNext: false,
    autoNextDelay: 6,
    autoSkip: false         // press the site's own "Skip intro" button when it shows
  };

  const isTop = window.top === window;

  let cfg = { ...DEFAULTS };
  let cinemaOn = false;

  // Cross-frame state. A frame with a <video> announces itself up the chain, so
  // the top frame knows (a) hotkeys have something to act on and (b) which
  // iframe element holds the player. The top frame answers with its own URL,
  // which is the only stable per-episode key: embed URLs carry throwaway tokens.
  let childVideoFrame = null;   // the <iframe> here that leads to a video, if any
  let topUrl = isTop ? location.href : null;
  let topTitle = isTop ? document.title : '';
  let topUrlWaiters = [];

  chrome.storage.local.get({ player: DEFAULTS }, (res) => {
    cfg = { ...DEFAULTS, ...(res.player || {}) };
    // settings arrive after the first scan, so give autodub its chance now
    autoDub();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.player) {
      cfg = { ...DEFAULTS, ...(changes.player.newValue || {}) };
    }
  });

  // ---------------------------------------------------------------- video

  // The biggest playing video wins — sites often keep hidden decoys around.
  function findVideo() {
    const videos = [...document.querySelectorAll('video')];
    if (!videos.length) return null;
    return videos
      .map((v) => {
        const r = v.getBoundingClientRect();
        return { v, area: r.width * r.height, playing: !v.paused };
      })
      .sort((a, b) => (b.playing - a.playing) || (b.area - a.area))[0].v;
  }

  const fmt = (s) => {
    if (!Number.isFinite(s)) return '0:00';
    const m = Math.floor(Math.abs(s) / 60);
    const sec = Math.floor(Math.abs(s) % 60);
    return `${s < 0 ? '-' : ''}${m}:${String(sec).padStart(2, '0')}`;
  };

  // ---------------------------------------------------------------- toast

  let toastEl = null;
  let toastTimer = null;

  function toast(text) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.setAttribute('data-antiview', 'toast');
      Object.assign(toastEl.style, {
        position: 'fixed',
        left: '50%',
        top: '12%',
        transform: 'translateX(-50%)',
        zIndex: '2147483647',
        padding: '10px 18px',
        borderRadius: '10px',
        background: 'rgba(15,17,23,.92)',
        color: '#e7e9ee',
        font: '600 15px/1.2 system-ui, sans-serif',
        letterSpacing: '.2px',
        pointerEvents: 'none',
        opacity: '0',
        transition: 'opacity .12s ease',
        boxShadow: '0 6px 24px rgba(0,0,0,.45)'
      });
    }
    // In fullscreen only the fullscreen element's subtree is drawn, so a toast
    // on <body> would be invisible exactly when hotkeys are used most.
    const host = document.fullscreenElement || document.body || document.documentElement;
    if (toastEl.parentNode !== host) {
      host.append(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (toastEl) toastEl.style.opacity = '0';
    }, 900);
  }

  // ---------------------------------------------------------------- commands

  function apply(cmd, arg) {
    const v = findVideo();
    if (!v) return false;

    switch (cmd) {
      case 'toggle':
        if (v.paused) { v.play(); toast('▶'); } else { v.pause(); toast('❚❚'); }
        return true;

      case 'seek': {
        v.currentTime = Math.max(0, Math.min(v.duration || 1e9, v.currentTime + arg));
        toast(`${arg > 0 ? '⏩' : '⏪'} ${fmt(v.currentTime)}`);
        learnSkip(v);
        return true;
      }

      case 'volume': {
        v.muted = false;
        v.volume = Math.max(0, Math.min(1, +(v.volume + arg).toFixed(2)));
        if (cfg.rememberVolume) chrome.storage.local.set({ lastVolume: v.volume });
        toast(`🔊 ${Math.round(v.volume * 100)}%`);
        return true;
      }

      case 'mute':
        v.muted = !v.muted;
        toast(v.muted ? '🔇 muted' : `🔊 ${Math.round(v.volume * 100)}%`);
        return true;

      case 'speed': {
        const next = Math.max(0.25, Math.min(4, +(v.playbackRate + arg).toFixed(2)));
        v.playbackRate = next;
        toast(`${next}×`);
        return true;
      }

      case 'speedReset':
        v.playbackRate = 1;
        toast('1×');
        return true;

      case 'skipIntro': {
        // The site's own button knows exactly where the intro ends.
        const button = findSkipButton();
        if (button) {
          button.click();
          toast('⏭ skipped intro');
          return true;
        }
        const jump = skipByShow[showKey()] || cfg.skipSeconds;
        lastSkip = { at: Date.now(), from: v.currentTime, show: showKey() };
        v.currentTime = Math.min(v.duration || 1e9, v.currentTime + jump);
        toast(`⏭ +${jump}s`);
        return true;
      }

      case 'fullscreen': {
        // Prefer the site's player container (keeps its controls and subtitles).
        const target = v.closest('[class*="player" i], [id*="player" i]') || v.closest('div, section') || v;
        if (document.fullscreenElement) document.exitFullscreen();
        else (target.requestFullscreen ? target : v).requestFullscreen?.().catch(() => {
          v.requestFullscreen?.().catch(() => {});
        });
        return true;
      }

      case 'pip':
        if (document.pictureInPictureElement) {
          document.exitPictureInPicture().catch(() => {});
        } else {
          // Needs a key press *in this frame*: one forwarded from the page above
          // doesn't count, so say how to make it work rather than failing silently.
          v.requestPictureInPicture?.()
            .then(() => toast('picture-in-picture'))
            .catch(() => toast('click the video once, then press P'));
        }
        return true;

      case 'restart':
        v.currentTime = 0;
        toast('⏮ start');
        return true;

      case 'screenshot':
        return screenshot(v);

      default:
        return false;
    }
  }

  function screenshot(v) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
      // Cross-origin video without CORS headers taints the canvas and this throws.
      const url = canvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `frame-${Math.floor(v.currentTime)}s.png`;
      a.click();
      toast('📷 saved');
    } catch {
      toast('📷 blocked by the video host');
    }
    return true;
  }

  // ---------------------------------------------------------------- skip intro

  const SKIP_SEL = [
    '[class*="skip-intro" i]', '[class*="skipintro" i]', '[class*="skip_intro" i]',
    '[id*="skip-intro" i]', '[id*="skipintro" i]', '[class*="skip-op" i]',
    '[aria-label*="skip intro" i]', '[aria-label*="skip opening" i]'
  ].join(',');
  const SKIP_TEXT = /^\s*skip\s*(intro|opening|op)\s*$/i;

  const shown = (el) => {
    if (!el?.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.1;
  };

  function findSkipButton(root = document) {
    for (const el of root.querySelectorAll(SKIP_SEL)) if (shown(el)) return el;
    for (const el of root.querySelectorAll('button, [role="button"], a, div, span')) {
      if (el.childElementCount > 2) continue;
      if (SKIP_TEXT.test(el.textContent || '') && shown(el)) return el;
    }
    return null;
  }

  // Per-show intro length. Openings are the same length every episode, so when
  // you press S and then nudge with the arrows, the result is remembered for
  // that show and S lands right next time.
  let skipByShow = {};
  let lastSkip = null;

  chrome.storage.local.get('skipByShow', (res) => { skipByShow = res.skipByShow || {}; });

  // The episode page's URL without the episode part.
  function showKey() {
    let u;
    try { u = new URL(topUrl || location.href); } catch { return ''; }
    let path = u.pathname
      .replace(/[-_/](episode|ep)[-_]?\d+.*$/i, '')
      .replace(/\/\d+\/?$/, '');
    const segs = path.split('/');
    // a long random-looking last segment is an episode id (animepahe-style)
    if (segs.length > 2 && /^[a-z0-9]{16,}$/i.test(segs[segs.length - 1])) segs.pop();
    return u.hostname.replace(/^www\./, '') + segs.join('/');
  }

  function learnSkip(v) {
    if (!lastSkip || Date.now() - lastSkip.at > 8000) return;
    const length = Math.round(v.currentTime - lastSkip.from);
    if (length < 10 || length > 300) return;
    skipByShow[lastSkip.show] = length;
    lastSkip.at = Date.now();   // keep learning while you keep nudging
    chrome.storage.local.set({ skipByShow });
  }

  // Auto-skip: the button often appears by a class or style change, not a new
  // node, so a mutation observer would miss it. Polling only while playing.
  const autoSkipped = new WeakSet();
  setInterval(() => {
    if (!cfg.autoSkip) return;
    const v = findVideo();
    if (!v || v.paused) return;
    // only the player's own area: scanning every div on the page each second is waste
    const root = v.closest('[class*="player" i], [id*="player" i]') || v.parentElement || document;
    const button = findSkipButton(root);
    if (!button || autoSkipped.has(button)) return;
    autoSkipped.add(button);
    button.click();
    toast('⏭ skipped intro');
  }, 1000);

  // ---------------------------------------------------------------- cinema mode

  // Dims everything except the player. Runs in whichever frame the user pressed
  // the key in, and is broadcast so the embed frame lifts its own player too.
  function cinema() {
    const existing = document.getElementById('antiview-cinema');
    if (existing) {
      existing.remove();
      document.querySelectorAll('[data-antiview-lifted]').forEach((el) => {
        el.style.zIndex = el.dataset.antiviewPrevZ || '';
        delete el.dataset.antiviewLifted;
        delete el.dataset.antiviewPrevZ;
      });
      cinemaOn = false;
      toast('cinema off');
      return true;
    }

    const shade = document.createElement('div');
    shade.id = 'antiview-cinema';
    Object.assign(shade.style, {
      position: 'fixed',
      inset: '0',
      background: 'rgba(0,0,0,.88)',
      zIndex: '2147483000',
      pointerEvents: 'none'
    });
    (document.body || document.documentElement).append(shade);

    const v = findVideo();
    const lift = v ? (v.closest('div, section, main') || v) : null;
    if (lift) {
      lift.dataset.antiviewPrevZ = lift.style.zIndex;
      lift.dataset.antiviewLifted = '1';
      lift.style.zIndex = '2147483001';
      lift.style.position = lift.style.position || 'relative';
    }
    cinemaOn = true;
    toast('cinema on');
    return true;
  }

  // ---------------------------------------------------------------- resume + volume

  const positionKey = () => 'pos:' + (topUrl || location.href).split('#')[0].slice(0, 300);

  // Resolves with the top page's URL, or after a short wait with whatever we have.
  function whenTopUrl() {
    if (topUrl) return Promise.resolve();
    return new Promise((resolve) => {
      topUrlWaiters.push(resolve);
      setTimeout(resolve, 1500);
    });
  }

  function announceVideo() {
    if (isTop || announceVideo.done) return;
    announceVideo.done = true;
    try { window.parent.postMessage({ __antiviewHasVideo: 1 }, '*'); } catch { /* detached */ }
  }

  function wireVideo(v) {
    if (v.__antiviewWired) return;
    v.__antiviewWired = true;

    if (cfg.rememberVolume) {
      chrome.storage.local.get('lastVolume', ({ lastVolume }) => {
        if (typeof lastVolume === 'number') v.volume = lastVolume;
      });
      v.addEventListener('volumechange', () => {
        if (!v.muted) chrome.storage.local.set({ lastVolume: v.volume });
      });
    }

    if (cfg.rememberPosition) whenTopUrl().then(() => {
      const key = positionKey();

      chrome.storage.local.get(key, (res) => {
        const saved = res[key];
        // only offer a resume that is worth resuming
        if (!saved || saved.t < 60) return;
        const restore = () => {
          if (v.duration && saved.t > v.duration * 0.95) return;
          v.currentTime = saved.t;
          toast(`resumed ${fmt(saved.t)}`);
        };
        if (v.readyState >= 1) restore();
        else v.addEventListener('loadedmetadata', restore, { once: true });
      });

      let lastSave = 0;
      v.addEventListener('timeupdate', () => {
        const now = Date.now();
        if (now - lastSave < 5000) return;
        lastSave = now;
        if (v.currentTime < 30) return;
        // "Continue watching" in the popup opens this page and the resume above
        // lands on this time.
        const title = (isTop ? document.title : topTitle) || '';
        chrome.storage.local.set({
          [key]: { t: v.currentTime, at: now },
          lastWatched: { url: (topUrl || location.href).split('#')[0], title, t: v.currentTime, dur: v.duration || 0, at: now }
        });
      });

      v.addEventListener('ended', () => chrome.storage.local.remove(key));
    });

    v.addEventListener('ended', onEnded);
  }

  function scanVideos() {
    const videos = document.querySelectorAll('video');
    if (videos.length) announceVideo();
    videos.forEach(wireVideo);
    autoDub();
  }

  // ---------------------------------------------------------------- key handling

  const KEYS = {
    ' ': ['toggle'],
    k: ['toggle'],
    arrowright: ['seek', +1],
    arrowleft: ['seek', -1],
    l: ['seek', +2],
    j: ['seek', -2],
    arrowup: ['volume', +0.05],
    arrowdown: ['volume', -0.05],
    m: ['mute'],
    f: ['fullscreen'],
    p: ['pip'],
    s: ['skipIntro'],
    '.': ['speed', +0.25],
    ',': ['speed', -0.25],
    '/': ['speedReset'],
    '0': ['restart']
  };

  function isTyping(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  // Space on a focused button already clicks it; toggling too would undo it.
  const isButton = (el) => !!el?.closest?.('button, [role="button"], a[href]');

  // Only take keys when there is a player to act on. Without this, space and the
  // arrows stopped scrolling on every page of a guarded site, player or not.
  const hasPlayer = () => !!childVideoFrame || !!document.querySelector('video');

  function broadcast(cmd, arg) {
    for (const frame of document.querySelectorAll('iframe')) {
      try {
        frame.contentWindow?.postMessage({ __antiviewCmd: cmd, arg }, '*');
      } catch { /* cross-origin, postMessage still works via the try */ }
    }
  }

  window.addEventListener('keydown', (e) => {
    if (!cfg.hotkeys) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    if (isTyping(e.target)) return;

    if (!hasPlayer()) return;

    const key = e.key.toLowerCase();
    if (key === ' ' && isButton(e.target)) return;

    if (key === 'c' && !e.shiftKey) {
      e.preventDefault();
      cinema();
      broadcast('cinema');
      return;
    }
    if (key === 's' && e.shiftKey) {
      e.preventDefault();
      if (!apply('screenshot')) broadcast('screenshot');
      return;
    }

    const entry = KEYS[key];
    if (!entry) return;

    const [cmd, base] = entry;
    let arg = base;
    if (cmd === 'seek') arg = base * cfg.seekStep;   // j/l use a doubled step

    e.preventDefault();
    // Immediate: the embed's own player often listens on window too, and two
    // handlers toggling play on one key press cancel each other out.
    e.stopImmediatePropagation();

    // Fullscreen needs the key press in the frame that asks. A forwarded key has
    // none, so from up here fullscreen the iframe element itself instead.
    if (cmd === 'fullscreen' && !document.querySelector('video') && childVideoFrame) {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else childVideoFrame.requestFullscreen?.().catch(() => {});
      return;
    }

    // handle locally if this frame owns the video, otherwise pass it down
    if (!apply(cmd, arg)) broadcast(cmd, arg);
  }, true);

  // ---------------------------------------------------------------- frame handshake

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data) return;

    if (data.__antiviewHasVideo) {
      const frame = [...document.querySelectorAll('iframe')].find((f) => f.contentWindow === e.source);
      if (!frame) return;
      childVideoFrame = frame;
      if (isTop) {
        try { e.source.postMessage({ __antiviewTopUrl: location.href, title: document.title }, '*'); } catch { /* gone */ }
      } else {
        announceVideo.done = false;   // relay: the frame above needs to know too
        announceVideo();
        if (topUrl) try { e.source.postMessage({ __antiviewTopUrl: topUrl, title: topTitle }, '*'); } catch { /* gone */ }
      }
      return;
    }

    if (typeof data.__antiviewTopUrl === 'string' && !isTop && e.source === window.parent) {
      topUrl = data.__antiviewTopUrl;
      if (typeof data.title === 'string') topTitle = data.title;
      topUrlWaiters.forEach((fn) => fn());
      topUrlWaiters = [];
      broadcastTopUrl();
    }
  });

  function broadcastTopUrl() {
    for (const frame of document.querySelectorAll('iframe')) {
      try { frame.contentWindow?.postMessage({ __antiviewTopUrl: topUrl, title: topTitle }, '*'); } catch { /* gone */ }
    }
  }

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!data || typeof data.__antiviewCmd !== 'string') return;
    const cmd = data.__antiviewCmd;

    if (cmd === 'cinema') {
      if (findVideo()) cinema();
      return;
    }
    if (!apply(cmd, data.arg)) broadcast(cmd, data.arg);   // deeper nesting
  });

  // ---------------------------------------------------------------- autopilot
  //
  // Auto-dub and auto-next both work by clicking the site's own controls, since
  // every site names things differently and none expose an API. That makes them
  // best-effort by nature: they act only when a control is unambiguous, act at
  // most once, and are always cancellable. Guessing wrong here means navigating
  // you somewhere you didn't ask to go, so every path below prefers doing
  // nothing over doing something uncertain.

  const visible = (el) =>
    el && el.offsetParent !== null && el.getBoundingClientRect().width > 0;

  const isActive = (el) => {
    const cls = (el.className || '').toString().toLowerCase();
    return /\b(active|selected|current|on)\b/.test(cls) ||
           el.getAttribute('aria-selected') === 'true';
  };

  // Smallest visible element whose own text is exactly a dub label.
  function findDubControl() {
    const tagged = [...document.querySelectorAll(
      '[data-type="dub"], [data-value="dub"], [data-audio="dub"], [data-lang="dub"]'
    )].filter(visible);
    if (tagged.length) return tagged[0];

    const labels = ['dub', 'dubbed', 'english dub', 'eng dub'];
    const hits = [...document.querySelectorAll('a, button, li, div, span')].filter((el) => {
      if (el.childElementCount > 1 || !visible(el)) return false;
      return labels.includes(el.textContent.trim().toLowerCase());
    });
    // most specific (fewest descendants) wins
    return hits.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
  }

  function autoDub() {
    if (!cfg.autoDub || !isTop) return;

    const key = 'antiview-dub:' + location.pathname;
    try {
      if (sessionStorage.getItem(key)) return;     // already tried on this episode
    } catch { /* storage blocked */ }

    const control = findDubControl();
    if (!control) return;

    // already on dub? leave it alone
    if (isActive(control) || isActive(control.parentElement || control)) return;

    try { sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
    control.click();
    toast('switched to dub');
  }

  // Explicit "next" control, else the item after the active one in an episode list.
  function findNextControl() {
    const direct = [...document.querySelectorAll(
      'a[rel="next"], [class*="next"], [id*="next"], [title*="ext episode"]'
    )].filter((el) => visible(el) && !isActive(el));
    if (direct.length) return direct[0];

    const active = [...document.querySelectorAll(
      '.active, .selected, [aria-selected="true"], .current'
    )].filter(visible).find((el) => el.closest('ul, ol, [class*="episode"], [class*="list"]'));
    if (!active) return null;

    const item = active.closest('li') || active;
    let sib = item.nextElementSibling;
    while (sib && !visible(sib)) sib = sib.nextElementSibling;
    if (!sib) return null;
    return sib.matches('a, button') ? sib : sib.querySelector('a, button');
  }

  let countdown = null;

  function cancelAutoNext() {
    if (!countdown) return;
    clearInterval(countdown.timer);
    countdown = null;
    toast('auto-next cancelled');
  }

  function startAutoNext() {
    if (!cfg.autoNext || !isTop || countdown) return;

    const next = findNextControl();
    if (!next) return;                              // nothing certain enough to click

    let left = Math.max(2, cfg.autoNextDelay);
    toast(`next episode in ${left}s — press Esc to cancel`);

    countdown = {
      timer: setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(countdown.timer);
          countdown = null;
          next.click();
          return;
        }
        toast(`next episode in ${left}s — Esc to cancel`);
      }, 1000)
    };
  }

  // Any deliberate input cancels a pending jump.
  for (const evt of ['keydown', 'click']) {
    window.addEventListener(evt, (e) => {
      if (!countdown) return;
      if (evt === 'keydown' && e.key !== 'Escape') return;
      cancelAutoNext();
    }, true);
  }

  window.addEventListener('message', (e) => {
    if (e.data?.__antiviewEnded && isTop) startAutoNext();
  });

  function onEnded() {
    if (isTop) startAutoNext();
    else {
      try { window.top.postMessage({ __antiviewEnded: 1 }, '*'); } catch { /* ignore */ }
    }
  }

  // ---------------------------------------------------------------- observe

  scanVideos();
  const observer = new MutationObserver(() => {
    clearTimeout(observer.__t);
    observer.__t = setTimeout(scanVideos, 300);
  });
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
