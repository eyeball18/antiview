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
  // After an extension restart the old copy is cut off (chrome.* stops
  // working), so a fresh copy may take over; a live one keeps the page.
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  if (typeof window.__antiviewPlayer === 'function' ? window.__antiviewPlayer() : window.__antiviewPlayer) return;
  window.__antiviewPlayer = alive;
  // Storage that a cut-off old copy can still call without throwing
  // "Extension context invalidated" from a video or timer callback.
  const quiet = (p) => { p?.catch?.(() => {}); };
  const local = {
    get: (k, cb) => { if (!alive()) return; try { quiet(chrome.storage.local.get(k, (r) => { if (alive()) cb(r || {}); })); } catch { /* cut off */ } },
    set: (o) => { if (!alive()) return; try { quiet(chrome.storage.local.set(o)); } catch { /* cut off */ } },
    remove: (k) => { if (!alive()) return; try { quiet(chrome.storage.local.remove(k)); } catch { /* cut off */ } }
  };
  // which build runs here, readable from the page (handy when testing updates)
  if (window.top === window) try { document.documentElement.dataset.antiview = chrome.runtime.getManifest().version; } catch { /* no root yet */ }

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

  local.get({ player: DEFAULTS }, (res) => {
    cfg = { ...DEFAULTS, ...(res.player || {}) };
    // settings arrive after the first scan, so give these their chance now
    autoDub();
    syncSiteToggles();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.player) {
      cfg = { ...DEFAULTS, ...(changes.player.newValue || {}) };
    }
  });

  // ---------------------------------------------------------------- shadow DOM
  //
  // Some sites (miruro) mount the player inside a web component's open shadow
  // root, where document.querySelectorAll never looks. The roots are found
  // once per scan and reused, since walking every element is the costly part.
  let shadowRoots = [];
  function refreshShadowRoots() {
    const found = [];
    const walk = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { found.push(el.shadowRoot); walk(el.shadowRoot); }
      }
    };
    try { walk(document); } catch { /* detached */ }
    shadowRoots = found;
  }
  const deepAll = (sel) => {
    const out = [...document.querySelectorAll(sel)];
    for (const r of shadowRoots) if (r.host?.isConnected) out.push(...r.querySelectorAll(sel));
    return out;
  };
  const iframeOf = (win) => {
    let f = deepAll('iframe').find((x) => x.contentWindow === win);
    if (!f) { refreshShadowRoots(); f = deepAll('iframe').find((x) => x.contentWindow === win); }
    return f || null;
  };

  // ---------------------------------------------------------------- video

  // The biggest playing video wins — sites often keep hidden decoys around.
  function findVideo() {
    const videos = deepAll('video');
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
        if (cfg.rememberVolume) local.set({ lastVolume: v.volume });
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
  const SKIP_TEXT = /^\s*skip\s*(the\s*)?(intro|opening|op|recap)\s*[»›>⏭→▶]*\s*$/i;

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

  local.get('skipByShow', (res) => { skipByShow = res.skipByShow || {}; });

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
    local.set({ skipByShow });
  }

  // Auto-skip: the button often appears by a class or style change, not a new
  // node, so a mutation observer would miss it. Polling only while playing.
  const autoSkipped = new WeakSet();
  setInterval(() => {
    if (!alive() || !cfg.autoSkip) return;
    const v = findVideo();
    if (!v || v.paused) return;
    // only the player's own area: scanning every div on the page each second is waste
    const root = v.closest('[class*="player" i], [id*="player" i]') || v.parentElement || v.getRootNode();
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

  // Big general video sites: what plays there is not an episode to continue.
  // Same list as NOT_SHOWS in popup/popup.js.
  const NOT_SHOWS = ['youtube.com', 'youtu.be', 'twitch.tv', 'kick.com', 'vimeo.com', 'tiktok.com',
    'facebook.com', 'instagram.com', 'x.com', 'twitter.com', 'reddit.com', 'dailymotion.com',
    'spotify.com', 'soundcloud.com', 'roblox.com', 'discord.com'];
  const notAShow = (url) => {
    let h = '';
    try { h = new URL(url).hostname.replace(/^www\./, ''); } catch { return true; }
    return NOT_SHOWS.some((d) => h === d || h.endsWith('.' + d));
  };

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
      local.get('lastVolume', ({ lastVolume }) => {
        if (typeof lastVolume === 'number') v.volume = lastVolume;
      });
      v.addEventListener('volumechange', () => {
        if (!v.muted) local.set({ lastVolume: v.volume });
      });
    }

    if (cfg.rememberPosition) whenTopUrl().then(() => {
      const key = positionKey();

      local.get(key, (res) => {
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
        const url = (topUrl || location.href).split('#')[0];
        local.set({ [key]: { t: v.currentTime, at: now } });
        // Only episodes go into Continue watching: not songs, clips or ads
        // (under 5 min), and not YouTube and the like.
        if (!(v.duration >= 300 && v.duration !== Infinity) || notAShow(url)) return;
        const entry = { url, title, t: v.currentTime, dur: v.duration, at: now };
        local.get('watchHistory', ({ watchHistory }) => {
          const list = (Array.isArray(watchHistory) ? watchHistory : []).filter((e) => e.url !== url);
          local.set({ lastWatched: entry, watchHistory: [entry, ...list].slice(0, 30) });
        });
      });

      v.addEventListener('ended', () => local.remove(key));
    });

    v.addEventListener('ended', onEnded);
  }

  function scanVideos() {
    if (!alive()) return;
    refreshShadowRoots();
    const videos = deepAll('video');
    if (videos.length) announceVideo();
    videos.forEach(wireVideo);
    autoDub();
    syncSiteToggles();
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
  const hasPlayer = () => !!childVideoFrame || deepAll('video').length > 0;

  function broadcast(cmd, arg) {
    for (const frame of deepAll('iframe')) {
      try {
        frame.contentWindow?.postMessage({ __antiviewCmd: cmd, arg }, '*');
      } catch { /* cross-origin, postMessage still works via the try */ }
    }
  }

  window.addEventListener('keydown', (e) => {
    if (!alive() || !cfg.hotkeys) return;   // a cut-off old copy steps aside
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
    if (cmd === 'fullscreen' && !deepAll('video').length && childVideoFrame) {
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
      const frame = iframeOf(e.source);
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
    for (const frame of deepAll('iframe')) {
      try { frame.contentWindow?.postMessage({ __antiviewTopUrl: topUrl, title: topTitle }, '*'); } catch { /* gone */ }
    }
  }

  window.addEventListener('message', (e) => {
    const data = e.data;
    if (!alive() || !data || typeof data.__antiviewCmd !== 'string') return;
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

  const ownText = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ');

  // A page "has a player" when it shows a video, a big iframe, or a big player
  // box (aniwave shows only a poster until play). Dub and toggle clicks only
  // happen there, so a Sub/Dub filter on a browse page is left alone.
  const big = (min) => (el) => el.offsetWidth >= min && el.offsetHeight >= min * 0.56;
  const pageHasPlayer = () => !!childVideoFrame || deepAll('video').length > 0 ||
    deepAll('iframe').some(big(320)) ||
    [...document.querySelectorAll('#player, [id*="player" i], [class*="player" i]')].some(big(480));

  // Server items are the clickable entries inside a server row.
  const SERVER_ITEM = 'li, a, button, [role="button"], .server-item, [data-id], [data-link-id], [data-sv-id]';

  // Returns { control } to click, { done: true } when dub is already on, or null.
  function findDubControl() {
    // 1. A dub server row: aniwave-style div[data-type=dub] > ul > li, or
    //    hianime-style .servers-dub, or items that are themselves tagged dub.
    const rows = deepAll(
      '[data-type="dub"], [data-value="dub"], [data-audio="dub"], [data-lang="dub"], .servers-dub, [class*="servers-dub" i], [class*="server-dub" i]'
    ).filter(visible);
    // aniwatch marks the chosen server on an inner .btn, not on the item itself
    const on = (el) => isActive(el) || !!el.querySelector('.active, .selected, [aria-selected="true"]');
    for (const row of rows) {
      const items = [...row.querySelectorAll(SERVER_ITEM)].filter(visible);
      const pool = items.length ? items : [row];
      if (pool.some(on)) return { done: true };
      return { control: pool[0].querySelector('a, button, .btn') || pool[0] };
    }

    // 2. A Sub/Dub dropdown: a native <select>, or an ARIA combobox (miruro).
    for (const sel of deepAll('select')) {
      const opt = [...sel.options].find((o) => /^dub(bed)?$/i.test(o.textContent.trim()) || /^dub$/i.test(o.value));
      if (!opt || !visible(sel)) continue;
      if (opt.selected) return { done: true };
      return { select: sel, option: opt };
    }
    for (const box of deepAll('[role="combobox"]')) {
      const label = (box.getAttribute('aria-label') || '') + ' ' + ownText(box);
      if (!visible(box) || !/\b(language|audio|sub|dub)\b/i.test(label)) continue;
      if (/^dub/i.test(ownText(box))) return { done: true };
      if (/^sub/i.test(ownText(box))) return { combobox: box };
    }

    // 3. A plain control whose whole text is a dub label.
    const labels = ['dub', 'dubbed', 'english dub', 'eng dub'];
    const isLabel = (el) => labels.includes(ownText(el).toLowerCase());
    const hits = deepAll('a, button, li, div, span').filter((el) => {
      if (el.childElementCount > 1 || !visible(el) || !isLabel(el)) return false;
      // Not the "Dub" badge on another show's card (aniwave.si: it opened that
      // show instead of your episode), and not a "Dub" link in the site's menu.
      const link = el.closest('a[href]');
      return !(link && !isLabel(link)) && !el.closest('nav, header, footer');
    });
    // most specific (fewest descendants) wins
    const hit = hits.sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
    if (!hit) return null;
    if (isActive(hit) || isActive(hit.parentElement || hit)) return { done: true };
    return { control: hit };
  }

  function autoDub() {
    if (!cfg.autoDub || !isTop) return;

    const key = 'antiview-dub:' + location.pathname;
    try {
      if (sessionStorage.getItem(key)) return;     // already tried on this episode
    } catch { /* storage blocked */ }
    if (!pageHasPlayer()) return;

    const found = findDubControl();
    if (!found) return;
    try { sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
    if (found.done) return;                        // already on dub

    if (found.select) {
      found.select.value = found.option.value;
      found.select.dispatchEvent(new Event('input', { bubbles: true }));
      found.select.dispatchEvent(new Event('change', { bubbles: true }));
      toast('switched to dub');
    } else if (found.combobox) {
      // open it, pick Dub if the list has it, otherwise close it again
      found.combobox.click();
      setTimeout(() => {
        const opt = deepAll('[role="option"]').find((o) => /^dub(bed)?$/i.test(ownText(o)));
        if (opt && opt.getAttribute('aria-selected') !== 'true') {
          opt.click();
          toast('switched to dub');
        } else {
          found.combobox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
      }, 350);
    } else {
      found.control.click();
      toast('switched to dub');
    }
  }

  // ---------------------------------------------------------------- site toggles
  //
  // Most sites already know where their intros are (aniwave, miruro, hianime
  // keep skip times per episode) and have their own Auto Skip / Auto Next /
  // Autoplay switches. Those beat anything guessed from the outside, so when a
  // setting here is on, the site's own switch is turned on too. Only ever on,
  // never off, and only when its state can be read for sure.
  const SITE_TOGGLES = [
    { pref: 'autoSkip', re: /^auto[\s-]?skip( intro| op| opening)?$/i },
    { pref: 'autoNext', re: /^auto[\s-]?next( episode| ep)?$/i },
    { pref: 'autoNext', re: /^auto[\s-]?play$/i },
    // aniflix: an "English Dub" switch in the player menu (only a real switch,
    // never a plain Dub server button, which autoDub handles)
    { pref: 'autoDub', re: /^(english |eng )?dub(bed)?$/i, needsSwitch: true }
  ];

  const SWITCH = '[role="switch"], input[type="checkbox"], .toggle-switch, [class*="switch" i]';
  const SWITCH_ON = /\b(checked|active|on|is-on|enabled)\b/i;

  // true / false when the switch says so, null when it can't be told.
  function toggleState(el) {
    for (const n of ['aria-pressed', 'aria-checked']) {
      if (el.getAttribute(n) === 'true') return true;
    }
    const box = el.querySelector('input[type="checkbox"]') ||
      (el.tagName === 'LABEL' && el.control?.type === 'checkbox' ? el.control : null);
    if (box) return box.checked;
    // a switch drawn with divs (aniflix .toggle-switch.checked). Its class can
    // only be read as "off" once some switch on the page proves the "on" class.
    const sw = el.querySelector(SWITCH);
    if (sw) {
      const aria = sw.getAttribute('aria-checked');
      if (aria) return aria === 'true';
      if (SWITCH_ON.test(String(sw.className))) return true;
      return deepAll(SWITCH).some((x) => SWITCH_ON.test(String(x.className))) ? false : null;
    }
    const icon = el.querySelector('i, svg');
    const ic = String(icon?.className?.baseVal ?? icon?.className ?? '');
    if (/\bfa-(check|check-square|square-check|toggle-on)\b/.test(ic)) return true;
    if (/\bfa-(square|toggle-off)\b/.test(ic)) return false;
    for (const n of ['aria-pressed', 'aria-checked']) {
      if (el.getAttribute(n) === 'false') return false;
    }
    const cls = String(el.className || '');
    if (/\b(active|checked|enabled|is-on)\b/i.test(cls)) return true;
    return null;
  }

  function findSiteToggles() {
    const out = [];
    // controls, plus the row around each drawn switch (aniflix rows are plain divs)
    const pool = new Set([
      ...deepAll('button, [role="button"], [role="switch"], [role="checkbox"], label, .ctrl, [class*="toggle" i]'),
      ...deepAll(SWITCH).map((sw) => sw.parentElement).filter(Boolean)
    ]);
    for (const el of pool) {
      if (el.childElementCount > 4) continue;
      const text = ownText(el);
      if (!text || text.length > 24) continue;
      const t = SITE_TOGGLES.find((x) => x.re.test(text));
      if (!t || (t.needsSwitch && !el.querySelector(SWITCH) && !el.matches('[role="switch"]'))) continue;
      // switches often sit in a closed settings menu; a click still reaches them
      const inMenu = el.closest('[class*="popover" i], [class*="menu" i], [class*="setting" i], [id*="setting" i], [class*="dropdown" i]');
      if (visible(el) || inMenu) out.push({ el, pref: t.pref, kind: SITE_TOGGLES.indexOf(t), text });
    }
    return out;
  }

  let toggleFails = {};
  local.get('siteToggleFails', (res) => { toggleFails = res.siteToggleFails || {}; });
  const toggledHere = new Set();
  let toggledPath = '';

  function syncSiteToggles() {
    if (!(isTop || deepAll('video').length) || !(cfg.autoSkip || cfg.autoNext || cfg.autoDub)) return;
    if (toggledPath !== location.pathname) { toggledPath = location.pathname; toggledHere.clear(); }
    if (!pageHasPlayer()) return;

    // Sites keep copies of one switch (aniflix: desktop menu + mobile drawer)
    // that can disagree. A kind counts as on when any copy reads on, and only
    // its first copy is ever clicked.
    const kinds = new Map();
    for (const t of findSiteToggles()) {
      if (!kinds.has(t.kind)) kinds.set(t.kind, []);
      kinds.get(t.kind).push(t);
    }
    for (const [kind, copies] of kinds) {
      const { el, pref, text } = copies[0];
      if (!cfg[pref]) continue;
      const id = location.hostname + '|' + kind;
      if (toggledHere.has(id) || toggleFails[id]) continue;
      const states = copies.map((c) => toggleState(c.el));
      if (states.includes(true) || states[0] !== false) continue;   // on, or can't tell
      toggledHere.add(id);
      el.click();
      // Check it took. If it still reads off, the switch can't be read on this
      // site: stop touching it rather than flip it every visit.
      setTimeout(() => {
        const now = findSiteToggles().filter((x) => x.kind === kind);
        if (now.some((x) => toggleState(x.el) === true)) toast(`turned on the site's ${text}`);
        else {
          toggleFails[id] = 1;
          local.set({ siteToggleFails: toggleFails });
        }
      }, 700);
    }
  }

  // The site moves on by itself when its own Auto Next is on, so ours stays out.
  const siteHandlesNext = () =>
    findSiteToggles().some((x) => x.kind === 1 && toggleState(x.el) === true);

  // ---------------------------------------------------------------- next episode

  // The episode number in the URL, and how to build the next one's URL.
  function episodeFromUrl() {
    const u = new URL(location.href);
    const m = u.pathname.match(/([/-](?:ep|episode)[-_]?)(\d+)(?=\/?$|[-/?#])/i);
    if (m) {
      const n = Number(m[2]);
      return { n, matches: (href) => {
        try {
          const a = new URL(href, location.href);
          return a.pathname === u.pathname.replace(m[0], m[1] + (n + 1)) || a.pathname === u.pathname.replace(m[0], m[1] + (n + 1)) + '/';
        } catch { return false; }
      } };
    }
    for (const name of ['ep', 'episode', 'e']) {
      const v = u.searchParams.get(name);
      if (v && /^\d{1,4}$/.test(v)) {
        const n = Number(v);
        return { n, matches: (href) => {
          try {
            const a = new URL(href, location.href);
            return a.pathname === u.pathname && a.searchParams.get(name) === String(n + 1);
          } catch { return false; }
        } };
      }
    }
    return null;
  }

  const clickable = (el) =>
    el.matches('a, button') ? el : (el.querySelector('a, button') || el);
  const NOT_NEXT = /auto|swiper|slick|carousel|owl|splide|slide|page|month|week|day|trending|schedule/i;

  // Most certain first: a link to episode N+1, a control named "Episode N+1",
  // a control named "Next", then the item after the active one in a list.
  function findNextControl() {
    const ep = episodeFromUrl();
    if (ep) {
      const link = deepAll('a[href]').find((a) => ep.matches(a.getAttribute('href')));
      if (link) return link;
      // "EP 9Episode 9" (miruro) has no word break between its parts
      const want = new RegExp(`(?:^|[^a-z])(ep|episode)\\s*0*${ep.n + 1}(?!\\d)`, 'i');
      const named = deepAll('a, button, [role="button"]').find((el) => {
        const t = ownText(el);
        return t.length < 40 && want.test(t) && visible(el);
      });
      if (named) return named;
    }

    const byText = deepAll('a, button, [role="button"], .ctrl, .btn').filter((el) => {
      if (!visible(el) || isActive(el) || NOT_NEXT.test(String(el.className))) return false;
      return /^(next|next episode|next ep)\s*[»›>⏭→▶]*$/i.test(ownText(el));
    });
    if (byText.length) return clickable(byText[0]);

    const direct = deepAll('a[rel="next"], [title*="next episode" i], [aria-label*="next episode" i]').filter(visible);
    if (direct.length) return clickable(direct[0]);

    // Last resort, an episode list: the item after the active one, only when both
    // read like episodes, so a toolbar's neighbouring button is never taken.
    const looksEp = (el) => /^\d{1,4}$|(?:^|[^a-z])(ep|episode)\s*\d/i.test(ownText(el));
    const active = deepAll('.active, .selected, [aria-selected="true"], [aria-current="true"], [aria-current="page"], .current')
      .filter(visible).find((el) => looksEp(el) && el.closest('ul, ol, [class*="episode" i], [class*="ep-" i]'));
    if (!active) return null;

    const item = active.closest('li') || active;
    let sib = item.nextElementSibling;
    while (sib && !visible(sib)) sib = sib.nextElementSibling;
    if (!sib) return null;
    const target = sib.matches('a, button') ? sib : sib.querySelector('a, button');
    return target && looksEp(target) ? target : null;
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
    if (siteHandlesNext()) return;                  // the site's own Auto Next goes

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
  // At most one scan a second. This used to wait for 300 ms of quiet, which a
  // player clock ticking every 250 ms never gives, so late videos, dub and the
  // site's switches were never looked at. Text-only changes (that clock, a
  // subtitle line's words) add no elements and are skipped outright.
  let scanQueued = false;
  let lastScan = 0;
  const observer = new MutationObserver((records) => {
    if (scanQueued) return;
    if (!records.some((r) => { for (const n of r.addedNodes) if (n.nodeType === 1) return true; return false; })) return;
    scanQueued = true;
    setTimeout(() => {
      scanQueued = false;
      lastScan = Date.now();
      scanVideos();
    }, Math.max(300, 1000 - (Date.now() - lastScan)));
  });
  if (document.documentElement) {
    observer.observe(document.documentElement, { childList: true, subtree: true });
  }
})();
