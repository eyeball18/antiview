/**
 * Antiview - DOM cleaner (ISOLATED world).
 *
 * Removes ad iframes, banner slots and sticky bars that survive network blocking,
 * and relays block counts from the MAIN-world guard to the service worker.
 */

(() => {
  // After an extension restart the old copy is cut off (chrome.* stops
  // working), so a fresh copy may take over; a live one keeps the page.
  const alive = () => { try { return !!chrome.runtime?.id; } catch { return false; } };
  if (typeof window.__antiviewCleaner === 'function' ? window.__antiviewCleaner() : window.__antiviewCleaner) return;
  window.__antiviewCleaner = alive;

  // ---------------------------------------------------------------- reporting

  let pending = { ad: 0, popup: 0 };
  let flushTimer = null;

  function flush() {
    flushTimer = null;
    for (const kind of ['ad', 'popup']) {
      if (!pending[kind]) continue;
      const count = pending[kind];
      pending[kind] = 0;
      try {
        chrome.runtime.sendMessage({ type: 'antiview:blocked', kind, count })?.catch?.(() => {});
      } catch { /* worker asleep / context invalidated */ }
    }
  }

  function count(kind, n = 1) {
    pending[kind] = (pending[kind] || 0) + n;
    if (!flushTimer) flushTimer = setTimeout(flush, 400);
  }

  // Relay player settings into the MAIN world, which has no chrome.storage access.
  function pushConfig(player) {
    try {
      window.postMessage({ __antiviewCfg: { blockPauseOnBlur: player?.blockPauseOnBlur !== false } }, '*');
    } catch { /* ignore */ }
  }

  chrome.storage.local.get('player', ({ player }) => pushConfig(player));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.player) pushConfig(changes.player.newValue);
  });

  // Tell the worker a real click happened here, so it can attribute an
  // opener-less popup (rel="noopener") back to this tab.
  let lastGestureSent = 0;
  for (const type of ['pointerdown', 'mousedown', 'click', 'touchstart']) {
    window.addEventListener(type, (e) => {
      if (!e.isTrusted) return;
      const now = Date.now();
      if (now - lastGestureSent < 500) return;
      lastGestureSent = now;
      try {
        chrome.runtime.sendMessage({ type: 'antiview:gesture' })?.catch?.(() => {});
      } catch { /* worker asleep / context invalidated */ }
    }, true);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const data = e.data;
    if (!data) return;

    // user asked for this tab themselves — tell the worker to let it through
    if (typeof data.__antiviewIntent === 'string') {
      try {
        chrome.runtime.sendMessage({ type: 'antiview:intent', url: data.__antiviewIntent })?.catch?.(() => {});
      } catch { /* worker asleep / context invalidated */ }
      return;
    }

    if (data.__antiview !== true) return;
    count(data.kind === 'popup' ? 'popup' : 'ad');
  });

  // ---------------------------------------------------------------- user rules
  //
  // Whatever was picked with the element picker, applied as a stylesheet. CSS is
  // the right tool here: it lands before first paint, costs nothing to maintain,
  // and survives the page re-rendering the node — which removing it would not.

  const DOMAIN = (() => {
    const parts = location.hostname.toLowerCase().replace(/^www\./, '').split('.');
    return parts.length > 2 ? parts.slice(-2).join('.') : parts.join('.');
  })();

  let hideStyle = null;

  function applyUserHides(selectors) {
    if (!selectors?.length) {
      hideStyle?.remove();
      hideStyle = null;
      return;
    }

    if (!hideStyle) {
      hideStyle = document.createElement('style');
      hideStyle.dataset.antiview = 'user-hides';
    }
    // One rule PER selector: in a joined list, a single invalid selector voids
    // the whole rule and every saved hide on the site comes back at once.
    hideStyle.textContent = selectors.map((sel) => `${sel} { display: none !important; }`).join('\n');

    // documentElement, not head: at document_start there may be no head yet.
    if (!hideStyle.isConnected) {
      (document.head || document.documentElement).append(hideStyle);
    }
  }

  function loadUserHides() {
    try {
      chrome.storage.local.get('userHides', ({ userHides }) => {
        applyUserHides(userHides?.[DOMAIN]);
      });
    } catch { /* context invalidated */ }
  }

  loadUserHides();

  // ---------------------------------------------------------------- pre-paint hiding
  //
  // The sweep below removes ad boxes, but only after they have been drawn, so
  // they flash for a moment. These are hidden by CSS from the first paint. Only
  // unambiguous names go here: CSS can't run isProtected(), so anything that
  // could be a player wrapper also gets :not(:has(video, iframe)), and the
  // broader patterns stay with the sweep, which can check.
  const PREPAINT = [
    'ins.adsbygoogle',
    '[id^="div-gpt-ad"]',
    'iframe[id^="google_ads"]',
    '[class*="sticky-ad"]:not(:has(video, iframe))',
    '[id*="banner-ad"]:not(:has(video, iframe))',
    '[class*="banner-ad"]:not(:has(video, iframe))',
    '[class*="ad-banner"]:not(:has(video, iframe))',
    '[id*="popup-ad"]:not(:has(video, iframe))',
    '[class*="popup-ad"]:not(:has(video, iframe))'
  ];
  {
    const pre = document.createElement('style');
    pre.dataset.antiview = 'prepaint';
    // one rule each, for the same reason as the user hides above
    pre.textContent = PREPAINT.map((sel) => `${sel} { display: none !important; }`).join('\n');
    (document.head || document.documentElement).append(pre);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    // live update, so a pick takes effect on every open tab of the site at once
    if (area === 'local' && changes.userHides) {
      applyUserHides(changes.userHides.newValue?.[DOMAIN]);
    }
  });

  // ---------------------------------------------------------------- DOM cleanup

  const AD_HOST_RE = /(doubleclick|googlesyndication|googleads|adnxs|adsterra|exoclick|exosrv|exdynsrv|realsrv|juicyads|popads|popcash|propeller|propu\.sh|hilltopads|clickadu|admaven|ad-maven|mgid|revcontent|onclick|zeroredirect|trafficjunky|adcash|yllix|monetag|bidgear|galaksion|taboola|outbrain|tsyndicate|trafficstars)/i;

  const AD_SELECTORS = [
    'iframe[src*="ads"]', 'iframe[src*="/ad/"]', 'iframe[id*="google_ads"]',
    'ins.adsbygoogle', '[id^="div-gpt-ad"]', '[class*="adsbygoogle"]',
    '[id*="banner-ad"]', '[class*="banner-ad"]', '[class*="ad-banner"]',
    '[id*="ad-container"]', '[class*="ad-container"]', '[class*="ads-container"]',
    '[class*="sticky-ad"]', '[id*="popup-ad"]', '[class*="popup-ad"]',
    'a[href*="//go."][target="_blank"]'
  ];

  const AD_SELECTOR = AD_SELECTORS.join(',');

  const MAINSTREAM = /(^|\.)(youtube\.com|google\.[a-z.]+|reddit\.com|twitter\.com|x\.com|facebook\.com|instagram\.com|twitch\.tv|netflix\.com|crunchyroll\.com|amazon\.[a-z.]+|github\.com|wikipedia\.org|discord\.com|tiktok\.com|bing\.com|microsoft\.com|live\.com)$/i
    .test(location.hostname);

  const MEDIA_SEL ='img, picture, video, audio, canvas, svg, source, track, input, textarea, select, button';

  // True when a class, id or src names an ad as a whole word: "ad", "ads",
  // "ad-slot", "adsbygoogle", "banner-ad", "advert" — not "loaded" or "header".
  const AD_WORD = /(^|[^a-z])(ads?|adv|advert\w*|adsbygoogle|adslot|adunit|adbox|adwrap\w*|sponsor\w*|gpt-ad\w*|google_ads\w*)([^a-z]|$)/i;
  function namesAd(el) {
    const cls = typeof el.className === 'string' ? el.className : el.getAttribute('class') || '';
    return AD_WORD.test(cls) || AD_WORD.test(el.id || '') ||
      AD_WORD.test((el.getAttribute('src') || '').replace(/^https?:\/\/[^/]+/, ''));
  }

  function isAdIframe(el) {
    const src = el.getAttribute('src') || el.getAttribute('data-src') || '';
    if (!src) return false;
    try {
      return AD_HOST_RE.test(new URL(src, location.href).hostname);
    } catch {
      return AD_HOST_RE.test(src);
    }
  }

  const PLAYER_SEL =
    'video, audio, [class*="player"], [id*="player"], [class*="jw-"], [class*="vjs-"], ' +
    '[class*="plyr"], [class*="art-"], [class*="shaka"], [class*="episode"], [class*="server"]';

  // Anything that is, contains, or lives inside the player is untouchable —
  // including the server/episode switcher, which several sites name "ad-server"
  // or similar and which a naive selector match would happily delete.
  function isProtected(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.matches?.('video, audio')) return true;
    if (el.querySelector?.(PLAYER_SEL)) return true;
    if (el.closest?.(PLAYER_SEL)) return true;
    return false;
  }

  // Elements already measured once. WeakSets so removed nodes are collected.
  const judged = new WeakSet();     // full-page anchor traps
  const collapsed = new WeakSet();  // empty ad slots

  // ---------------------------------------------------------------- scam modals
  //
  // "Browser Issue Detected — Fix It Now", "missing component", fake update and
  // fake-extension prompts. These are centred dialogs, not full-page overlays, so
  // the overlay heuristic in popup-guard.js never sees them: they are small,
  // often only ~30rem wide. They are matched by their *copy* instead, which is
  // the one part the operator cannot vary much and still be persuasive.
  const SCAM_TEXT = new RegExp(
    [
      'browser issue detected',
      'missing (a )?component',
      'fix it now',
      'extension recommended',
      '(your )?browser is (out of date|outdated|missing)',
      'browser update (required|needed)',
      'critical (browser )?(alert|update|error)',
      'update (your )?browser to continue',
      'install (the )?(required|recommended) (extension|plugin|component)',
      'click allow to (continue|watch|verify)',
      'allow notifications to continue',
      'your (pc|computer|device) (is|may be) infected',
      'verify you are (not a robot|human) to continue',
      // stage two of the "Browser Issue Detected" chain: a fake adblocker /
      // extension install prompt served in a dialog by the site itself
      'add to chrome',
      'add extension',
      'install (the )?extension',
      'by installing (the|this) extension',
      'all[- ]in[- ]one adblocker',
      'browse the web without interruptions'
    ].join('|'),
    'i'
  );

  // Structural backstop for the same class of prompt. A third-party site showing
  // a Chrome Web Store install link inside a dialog is never legitimate — no real
  // site needs you to install an extension to watch a video. This catches
  // reworded variants that the phrase list above would miss.
  const STORE_LINK_SEL =
    'a[href*="chromewebstore.google.com"], a[href*="chrome.google.com/webstore"], ' +
    'a[href*="microsoftedge.microsoft.com/addons"], a[href*="addons.mozilla.org"]';

  function looksLikeInstallPrompt(el) {
    if (!el.querySelector?.(STORE_LINK_SEL)) return false;
    // the real store pages are excluded from guarding, so anything reaching here
    // is a third-party page embedding an install call-to-action
    return true;
  }

  // Cheap structural pre-filter — only things shaped like a dialog get their text
  // read, so this never walks every div on the page.
  const MODAL_SEL = [
    '[class*="modal"]', '[class*="popup"]', '[class*="dialog"]', '[class*="mdl"]',
    '[class*="overlay"]', '[class*="backdrop"]', '[class*="lightbox"]',
    '[id*="modal"]', '[id*="popup"]', '[role="dialog"]', '[role="alertdialog"]',
    'dialog'
  ].join(',');

  // Scam modals lock scrolling so the page can't be used until you engage.
  function restoreScrolling() {
    for (const el of [document.documentElement, document.body]) {
      if (!el) continue;
      const s = el.style;
      if (s.overflow === 'hidden') s.removeProperty('overflow');
      if (s.position === 'fixed') s.removeProperty('position');
      if (s.height === '100%' || s.height === '100vh') s.removeProperty('height');
      el.classList.remove(
        'modal-open', 'no-scroll', 'noscroll', 'overflow-hidden',
        'scroll-lock', 'stop-scrolling', 'popup-open'
      );
    }
  }

  // Walk up while the parent exists only to hold this dialog, so the dimmed
  // backdrop goes with it instead of being left behind over the page.
  function outermostWrapper(el) {
    let node = el;
    while (
      node.parentElement &&
      node.parentElement !== document.body &&
      node.parentElement !== document.documentElement &&
      node.parentElement.childElementCount === 1
    ) {
      node = node.parentElement;
    }
    return node;
  }

  function killScamModals(root = document) {
    let nodes;
    try { nodes = root.querySelectorAll?.(MODAL_SEL); } catch { return 0; }
    if (!nodes?.length) return 0;

    let killed = 0;
    for (const el of nodes) {
      if (!el.isConnected || isProtected(el)) continue;

      // read a bounded slice — some wrappers contain the whole page
      const text = (el.textContent || '').slice(0, 600);
      if (!SCAM_TEXT.test(text) && !looksLikeInstallPrompt(el)) continue;

      const target = outermostWrapper(el);
      if (isProtected(target)) continue;

      // take the dimming layer with it
      const backdrop = target.previousElementSibling;
      if (backdrop && /backdrop|overlay|mask|dim/i.test(backdrop.className || '')) {
        backdrop.remove();
      }

      target.remove();
      killed++;
    }

    if (killed) {
      restoreScrolling();
      count('ad', killed);
    }
    return killed;
  }

  // Second pass keyed on the install link rather than the container's class, for
  // prompts whose markup doesn't look like a dialog at all (the "All-In-One
  // Adblocker" one uses generic wrapper classes). One attribute query, so cheap.
  function killInstallPrompts(root = document) {
    let links;
    try { links = root.querySelectorAll?.(STORE_LINK_SEL); } catch { return 0; }
    if (!links?.length) return 0;

    let killed = 0;
    for (const link of links) {
      if (!link.isConnected) continue;

      // climb to the panel that holds the prompt: the nearest positioned box, or
      // a wrapper that is clearly a card rather than the whole page
      let panel = link;
      for (let i = 0; i < 8 && panel.parentElement; i++) {
        const parent = panel.parentElement;
        if (parent === document.body || parent === document.documentElement) break;
        panel = parent;
        let style;
        try { style = getComputedStyle(panel); } catch { break; }
        if (style.position === 'fixed' || style.position === 'absolute') break;
      }

      if (isProtected(panel) || panel === document.body) continue;

      panel.remove();
      killed++;
    }

    if (killed) {
      restoreScrolling();
      count('ad', killed);
    }
    return killed;
  }

  function scrub(root = document) {
    // Big mainstream sites get only your own hides, never the ad guesses: they
    // end up "guarded" when you use Hide an element on them, and their markup is
    // too large and too unusual for heuristics written for anime mirrors.
    if (MAINSTREAM) return;
    let removed = 0;

    killScamModals(root);
    killInstallPrompts(root);

    root.querySelectorAll?.('iframe').forEach((f) => {
      if (isAdIframe(f)) { f.remove(); removed++; }
    });

    // One combined query instead of one per selector — the browser matches these
    // in a single pass, and this used to be 15 separate full-document walks.
    let nodes;
    try { nodes = root.querySelectorAll?.(AD_SELECTOR); } catch { nodes = null; }
    nodes?.forEach((n) => {
      if (isProtected(n)) return;
      // substring selectors hit "thread-container", "uploads/…": confirm it
      if (n.tagName !== 'INS' && n.tagName !== 'A' && !namesAd(n) && !isAdIframe(n)) return;
      n.remove();
      removed++;
    });

    // <a> elements the site paints over the video. getBoundingClientRect forces
    // layout, so skip anchors already judged and any that obviously can't be a
    // full-page trap (they have text, or they aren't positioned).
    root.querySelectorAll?.('a[href]').forEach((a) => {
      if (judged.has(a) || isProtected(a)) return;
      judged.add(a);
      if (a.textContent.trim()) return;
      const r = a.getBoundingClientRect?.();
      if (!r) return;
      if (r.width >= innerWidth * 0.75 && r.height >= innerHeight * 0.6) {
        a.remove();
        removed++;
      }
    });

    // Collapse the empty boxes left behind, so the page doesn't keep a gap where
    // the banner used to be.
    //
    // This is the most expensive pass in the file: `[class*="ad"]` matches a lot
    // on a busy page, and getBoundingClientRect on each match forces layout. The
    // cheap tests therefore come first, and anything measured once is remembered
    // — an element that was not a collapsed ad slot a moment ago still isn't.
    // `[class*="ad"]` alone matches "loaded", "header", "shadow", "thread" — on
    // YouTube that hid every thumbnail (yt-core-image--loaded is an empty <img>).
    // So the class/id must really name an ad, and media elements are never slots.
    root.querySelectorAll?.('[class*="ad"], [id*="ad"]').forEach((el) => {
      if (collapsed.has(el) || isProtected(el)) return;
      if (el.matches(MEDIA_SEL) || !namesAd(el)) return;
      if (el.childElementCount || el.textContent.trim()) return;
      collapsed.add(el);
      const r = el.getBoundingClientRect?.();
      if (!r || r.height < 40 || r.height > 800) return;
      el.style.setProperty('display', 'none', 'important');
    });

    if (removed) count('ad', removed);
  }

  // Running the full selector sweep per inserted node is what made this heavy on
  // ad-dense pages. Iframes are cheap to judge, so handle those immediately and
  // coalesce everything else into one sweep per idle slot.
  let sweepScheduled = false;

  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 200));

  let lastSweep = 0;

  function scheduleSweep() {
    if (sweepScheduled) return;
    sweepScheduled = true;

    // Ad frames mutate continuously; without a floor between sweeps a busy page
    // can spend every idle slot re-scanning itself.
    const wait = Math.max(0, 400 - (Date.now() - lastSweep));
    setTimeout(() => {
      idle(() => {
        sweepScheduled = false;
        lastSweep = Date.now();
        scrub(document);
        maybeSmooth();
      }, { timeout: 1000 });
    }, wait);
  }

  const observer = new MutationObserver((records) => {
    let needSweep = false;
    for (const rec of records) {
      for (const node of rec.addedNodes) {
        if (node.nodeType !== 1) continue;

        if (node.tagName === 'IFRAME') {
          if (isAdIframe(node)) {
            node.remove();
            count('ad');
          }
          continue;
        }

        // A scam modal locks scrolling the moment it lands, so it cannot wait for
        // the throttled sweep — check dialog-shaped nodes inline.
        try {
          if (node.matches?.(MODAL_SEL) || node.querySelector?.(MODAL_SEL)) {
            killScamModals(node.parentNode || document);
          }
          if (node.matches?.(STORE_LINK_SEL) || node.querySelector?.(STORE_LINK_SEL)) {
            killInstallPrompts(node.parentNode || document);
          }
        } catch { /* detached node */ }

        needSweep = true;
      }
    }
    if (needSweep) scheduleSweep();
  });

  // ---------------------------------------------------------------- smoother pages
  //
  // A frosted-glass bar (backdrop-filter: blur) over a playing video makes the
  // GPU re-blur that strip on every frame. On aniflix that one header took the
  // page from ~57 fps to ~47, and far lower on a busy PC. The blur is swapped
  // for the bar's own colour made nearly opaque: it looks the same, costs nothing.
  let smooth = true;
  const smoothedList = [];
  const smoothedSet = new WeakSet();
  let lastSmooth = 0;

  // Any CSS colour (rgb, oklab, color(...)) to [r, g, b, alpha] via one canvas pixel.
  let px = null;
  const rgbaOf = (color) => {
    try {
      px = px || document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      px.clearRect(0, 0, 1, 1);
      px.fillStyle = '#000';
      px.fillStyle = color;
      px.fillRect(0, 0, 1, 1);
      const d = px.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    } catch { return [0, 0, 0, 1]; }
  };

  function smoothPass() {
    if (!smooth || !document.body) return;
    lastSmooth = Date.now();
    for (const el of document.body.getElementsByTagName('*')) {
      if (smoothedSet.has(el)) continue;
      let st;
      try { st = getComputedStyle(el); } catch { continue; }
      const bf = st.backdropFilter || st.webkitBackdropFilter;
      if (!bf || !bf.includes('blur')) continue;
      smoothedSet.add(el);
      const prev = ['backdrop-filter', '-webkit-backdrop-filter', 'background-color']
        .map((p) => [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)]);
      smoothedList.push([el, prev]);
      el.style.setProperty('backdrop-filter', 'none', 'important');
      el.style.setProperty('-webkit-backdrop-filter', 'none', 'important');
      // A dark see-through bar gets nearly solid so text scrolling under it
      // stays hidden, as the blur did. Light glass (a search box at 10% white)
      // only loses the blur: making it solid would turn it white.
      const [r, g, b, a] = rgbaOf(st.backgroundColor);
      const dark = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.35;
      if (dark && a >= 0.3 && a < 0.92) {
        el.style.setProperty('background-color', `rgba(${r}, ${g}, ${b}, 0.92)`, 'important');
      }
    }
  }

  function unsmooth() {
    for (const [el, prev] of smoothedList.splice(0)) {
      smoothedSet.delete(el);
      for (const [p, v, pri] of prev) {
        if (v) el.style.setProperty(p, v, pri); else el.style.removeProperty(p);
      }
    }
  }

  // New bars arrive with the page's own updates; a full pass is a few ms, so
  // it rides along with the sweep at most every 3 s.
  const maybeSmooth = () => { if (smooth && Date.now() - lastSmooth > 3000) smoothPass(); };
  // Headers often turn glassy only once you scroll (a class change, no new
  // nodes), so look again while scrolling, at most once a second.
  let lastScrollSmooth = 0;
  window.addEventListener('scroll', () => {
    if (!smooth || Date.now() - lastScrollSmooth < 1000) return;
    lastScrollSmooth = Date.now();
    setTimeout(smoothPass, 250);   // after the page's own scroll handler swapped classes
  }, { passive: true, capture: true });

  try {
    chrome.storage.local.get('smoothPages', ({ smoothPages }) => {
      smooth = smoothPages !== false;
      if (smooth) smoothPass();
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.smoothPages) return;
      smooth = changes.smoothPages.newValue !== false;
      if (smooth) smoothPass(); else unsmooth();
    });
  } catch { /* context invalidated */ }

  function start() {
    if (!document.documentElement) return;
    observer.observe(document.documentElement, { childList: true, subtree: true });
    scrub(document);
  }

  start();
  document.addEventListener('DOMContentLoaded', () => { scrub(document); smoothPass(); });
  window.addEventListener('load', () => setTimeout(() => { scrub(document); smoothPass(); }, 500));
})();
