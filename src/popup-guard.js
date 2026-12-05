/**
 * Antiview - popup / popunder guard.
 *
 * Injected at document_start into the page's MAIN world, so every trap below is
 * installed before any of the site's own scripts get a chance to run.
 *
 * Streaming sites monetise clicks with a handful of tricks. Each one gets a trap:
 *   1. window.open()                     -> returns a harmless fake window
 *   2. <a target="_blank"> off-site      -> click swallowed
 *   3. anchor.click() from script        -> ignored (untrusted click)
 *   4. synthetic MouseEvent dispatch     -> ignored
 *   5. <form target="_blank">            -> retargeted to _self / blocked
 *   6. invisible full-screen overlays    -> clicks pass through, node removed
 *   7. beforeunload nag on leaving       -> suppressed
 *   8. top-frame location hijack by ads  -> cross-frame writes blocked
 */

(() => {
  if (window.__antiviewGuard) return;
  window.__antiviewGuard = true;

  const SAME = (() => {
    const parts = location.hostname.toLowerCase().replace(/^www\./, '').split('.');
    return parts.length > 2 ? parts.slice(-2).join('.') : parts.join('.');
  })();

  const report = (kind, detail) => {
    try {
      window.postMessage({ __antiview: true, kind, detail: String(detail || '').slice(0, 300) }, '*');
    } catch { /* ignore */ }
  };

  // "Tabunder": the ad script opens a copy of this same site in a new tab with
  // the ad's address in the query (aniwaves: ?step1=…&step2=…), and that copy
  // then points window.opener — your original tab — at the ad. A guarded page
  // never needs its opener, so cut it before any site script runs.
  if (window === window.top && window.opener) {
    try { Object.defineProperty(window, 'opener', { value: null, configurable: false }); }
    catch { try { window.opener = null; } catch { /* locked */ } }
    report('popup', 'opener cut');
  }

  // The user deliberately asking for a new tab — ctrl/cmd-click, middle-click, or
  // right-click (which precedes "Open link in new tab"). The URL is handed to the
  // service worker so the tab backstop lets that exact navigation through.
  // Without this, the guard blocks the user's own clicks, which is indefensible:
  // a popunder is defined by the user NOT having asked for it.
  const reportIntent = (url) => {
    if (!url) return;
    try {
      window.postMessage({ __antiviewIntent: String(url).slice(0, 500) }, '*');
    } catch { /* ignore */ }
  };

  const hasModifier = (e) => e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1;

  const sameSite = (url) => {
    try {
      const host = new URL(url, location.href).hostname.toLowerCase().replace(/^www\./, '');
      return host === SAME || host.endsWith('.' + SAME);
    } catch {
      return false;
    }
  };

  // A user gesture is "fresh" for 1s after a real trusted click on a same-site link.
  let gestureUntil = 0;
  const gestureAlive = () => Date.now() < gestureUntil;

  // Same site, but still the ad (aniwaves' ad script, 5 Dec):
  //  - a "relay": this site with the ad's address in its query (?step1=…)
  //  - a copy of the page you're on: the "tabunder" opens it in a new tab, then
  //    sends your original tab to the ad. You never need a script for that.
  const isRelay = (url) => {
    try {
      for (const v of new URL(url, location.href).searchParams.values()) {
        if (/^https?:\/\//i.test(v) && !sameSite(v)) return true;
      }
    } catch { /* not a URL */ }
    return false;
  };
  const isThisPage = (url) => {
    try {
      const u = new URL(url, location.href);
      return u.origin === location.origin && u.pathname === location.pathname && u.search === location.search;
    } catch {
      return false;
    }
  };
  const fineToOpen = (url) => sameSite(url) && gestureAlive() && !isRelay(url) && !isThisPage(url);

  // ---------------------------------------------------------------- 1. window.open

  // Ad scripts often chain off the return value (w.document.write(...), w.focus()).
  // Handing back null makes them throw, which can break the player, so we hand back
  // a stub that silently absorbs everything.
  function fakeWindow() {
    const noop = () => {};
    const stub = {
      closed: true, opener: null, name: '', length: 0,
      close: noop, focus: noop, blur: noop, print: noop, stop: noop,
      alert: noop, confirm: () => false, prompt: () => null,
      moveTo: noop, moveBy: noop, resizeTo: noop, resizeBy: noop,
      scrollTo: noop, scrollBy: noop, postMessage: noop,
      addEventListener: noop, removeEventListener: noop,
      location: { href: 'about:blank', assign: noop, replace: noop, reload: noop, toString: () => 'about:blank' },
      document: {
        write: noop, writeln: noop, open: noop, close: noop,
        body: null, documentElement: null,
        createElement: () => ({ style: {}, setAttribute: noop, appendChild: noop }),
        getElementById: () => null, querySelector: () => null
      }
    };
    stub.window = stub;
    stub.self = stub;
    stub.top = stub;
    stub.parent = stub;
    return stub;
  }

  const nativeOpen = window.open;
  const guardedOpen = function (url, target, features) {
    // Allow only same-site navigations that follow a real user click.
    if (url && fineToOpen(url)) {
      return nativeOpen.call(window, url, target, features);
    }
    report('popup', url || '(blank)');
    return fakeWindow();
  };

  try {
    Object.defineProperty(window, 'open', {
      configurable: false,
      enumerable: true,
      writable: false,
      value: guardedOpen
    });
  } catch {
    window.open = guardedOpen;
  }

  // A blank iframe made through innerHTML never passes createElement, and its
  // contentWindow.open is a clean, unguarded one. Poison it on first access.
  try {
    const cwDesc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow');
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      enumerable: cwDesc.enumerable,
      get() {
        const w = cwDesc.get.call(this);
        try {
          if (w && !w.__antiviewGuard) { w.__antiviewGuard = true; w.open = guardedOpen; }
        } catch { /* cross-origin */ }
        return w;
      }
    });
  } catch { /* locked */ }

  // Some scripts grab a pristine window.open out of a fresh iframe. Poison that too.
  const nativeCreateElement = Document.prototype.createElement;
  Document.prototype.createElement = function (tag, ...rest) {
    const el = nativeCreateElement.call(this, tag, ...rest);
    if (String(tag).toLowerCase() === 'iframe') {
      queueMicrotask(() => {
        try {
          if (el.contentWindow && !el.contentWindow.__antiviewGuard) {
            el.contentWindow.__antiviewGuard = true;
            el.contentWindow.open = guardedOpen;
          }
        } catch { /* cross-origin, nothing to do */ }
      });
    }
    return el;
  };

  // ---------------------------------------------------------------- 2/3/4. clicks

  const nativeClickRef = HTMLElement.prototype.click;
  const isTrustedUserClick =(e) => e.isTrusted && e.button === 0 && !e.__antiviewSynthetic;

  window.addEventListener('click', (e) => {
    const anchor = e.target?.closest?.('a[href]');

    if (!e.isTrusted) {
      // Script-dispatched click: never allowed to navigate anywhere new.
      if (anchor && (anchor.target === '_blank' || !sameSite(anchor.href))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        report('popup', anchor.href);
      }
      return;
    }

    if (isTrustedUserClick(e)) gestureUntil = Date.now() + 1000;

    if (!anchor) return;

    // ctrl/cmd/shift-click or middle-click on a real link: that is the user
    // opening it themselves. Let it through untouched.
    if (hasModifier(e)) {
      reportIntent(anchor.href);
      return;
    }

    if (anchor.target && anchor.target !== '_self') {
      if (sameSite(anchor.href)) {
        // Genuine "open episode in new tab" - keep it, the background allows same-site.
        return;
      }
      // A trusted left-click that landed inside a normal-sized, visible link is the
      // user following a link, full stop — target="_blank" to another site is how
      // half the web works. Popunders don't look like this: they ride an invisible
      // or viewport-sized anchor, or they come from script (handled above).
      // Inside an embedded player frame, a link to another site in a new tab
      // is the ad, not navigation — players have nothing else to link to.
      if (window !== window.top) {
        e.preventDefault();
        e.stopImmediatePropagation();
        report('popup', anchor.href);
        return;
      }
      if (isRealLinkClick(anchor, e)) {
        reportIntent(anchor.href);
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      report('popup', anchor.href);
      return;
    }

    // Full-page invisible anchor stretched over the player.
    if (!sameSite(anchor.href) && coversViewport(anchor)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      report('popup', anchor.href);
    }
  }, true);

  // Popunders frequently fire on mousedown/pointerdown instead of click.
  for (const type of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'touchstart']) {
    window.addEventListener(type, (e) => {
      const anchor = e.target?.closest?.('a[href]');
      if (!e.isTrusted) {
        e.stopImmediatePropagation();
        return;
      }
      // middle-click / modifier-click is the user opening a tab on purpose
      if (anchor && hasModifier(e)) {
        reportIntent(anchor.href);
        return;
      }
      if (anchor && !sameSite(anchor.href) && coversViewport(anchor)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        report('popup', anchor.href);
      }
    }, true);
  }

  // ---------------------------------------------------------------- 4b. click-through
  //
  // An invisible layer laid over the page (often only over the player or the
  // episode list, so the full-page check never sees it) eats the first click and
  // opens a popup. Detect it under the pointer on pointerdown, before any page
  // handler runs, take it out of the way, and hand the click to what's really
  // underneath — so the click you made does what you meant, the first time.
  function effectiveOpacity(el) {
    let o = 1;
    for (let n = el; n && n.nodeType === 1 && o > 0.01; n = n.parentElement) {
      try { o *= parseFloat(getComputedStyle(n).opacity) || 0; } catch { break; }
    }
    return o;
  }

  function looksEmpty(el, st) {
    if (el.textContent.trim()) return false;
    if (el.querySelector('img[src], video, canvas, svg, picture, iframe')) return false;
    if (st.backgroundImage && st.backgroundImage !== 'none') return false;
    const bg = st.backgroundColor;
    return !bg || bg === 'transparent' || /rgba\([^)]*,\s*0(\.0+)?\)$/.test(bg);
  }

  function findTrap(target) {
    let el = target instanceof Element ? target : null;
    for (let i = 0; el && i < 4; i++, el = el.parentElement) {
      if (el === document.body || el === document.documentElement) return null;
      let st;
      try { st = getComputedStyle(el); } catch { return null; }
      if (st.position !== 'absolute' && st.position !== 'fixed') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 60) continue;
      const a = el.closest('a[href]') || el.querySelector('a[href]');
      const offsite = a && !sameSite(a.href);
      const invisible = effectiveOpacity(el) < 0.15;
      const empty = looksEmpty(el, st);
      // Ad scripts append their catcher straight to <body> with a huge z-index.
      // Inside a player embed the body also holds the video, so the player
      // exemption below used to wave these through. A real player keeps its
      // click layer inside its own container, never as a top-level child.
      const z = parseInt(st.zIndex, 10) || 0;
      const topLevel = el.parentElement === document.body || el.parentElement === document.documentElement;
      if ((invisible || empty) && !a && (z >= 100000 || (topLevel && z >= 1000))) return el;
      if (belongsToPlayer(el)) return null;
      if ((offsite && (invisible || empty)) || (invisible && !a)) return el;
      if (a && !offsite) return null;          // a site's own "stretched link" card
    }
    return null;
  }

  let swallowUntil = 0;
  let passThrough = null;
  let passPoint = [0, 0];

  window.addEventListener('pointerdown', (e) => {
    if (!e.isTrusted || e.button !== 0 || hasModifier(e)) return;
    const trap = findTrap(e.target);
    if (!trap) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    trap.style.setProperty('pointer-events', 'none', 'important');
    trap.setAttribute('data-antiview-trap', '');
    report('popup', (trap.closest('a[href]') || trap.querySelector('a[href]'))?.href || 'overlay');
    const under = document.elementFromPoint(e.clientX, e.clientY);
    passThrough = under && !trap.contains(under) ? under : null;
    passPoint = [e.clientX, e.clientY];
    swallowUntil = Date.now() + 1500;
  }, true);

  // The rest of this gesture belongs to the trap: swallow it, then replay the
  // click on the real element. The pointerdown above was trusted, so the page
  // still has user activation and a play button or video starts normally.
  for (const type of ['mousedown', 'pointerup', 'mouseup', 'click']) {
    window.addEventListener(type, (e) => {
      if (!e.isTrusted || Date.now() > swallowUntil) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type !== 'click') return;
      swallowUntil = 0;
      const el = passThrough;
      passThrough = null;
      if (!el?.isConnected) return;
      try {
        if (el instanceof HTMLVideoElement) { el.paused ? el.play() : el.pause(); return; }
        gestureUntil = Date.now() + 1000;
        // Under the pointer is usually the icon, not the button: an SVG <path>
        // inside a play button. SVG has no .click(), so that used to throw and
        // the click was lost (aniwatch's "click play to verify" needed two).
        // Click the control around it; anything else gets a real click event.
        const target = el.closest('button, a[href], [role="button"], input, label, select, summary') || el;
        target.focus?.({ preventScroll: true });
        if (target instanceof HTMLElement) nativeClickRef.call(target);
        else {
          nativeDispatch.call(target, new MouseEvent('click', {
            bubbles: true, cancelable: true, composed: true, view: window,
            clientX: passPoint[0], clientY: passPoint[1]
          }));
        }
      } catch { /* element went away */ }
    }, true);
  }

  // ---------------------------------------------------------------- 4c. tab sent to the ad
  //
  // The other half of the tabunder: right after your click, the ad script sends
  // this tab to the ad (location.href = …), while the page went to a new tab.
  // A link you click is "user initiated" and passes; a script sending the page
  // to another site within 2 s of a click is the ad. Same site always passes,
  // and so does the link you clicked: some sites open every link by script
  // (aniwaves does), and that is still where you meant to go.
  let lastPress = 0;
  let lastLink = '';
  const noHash = (u) => { try { const x = new URL(u, location.href); x.hash = ''; return x.href; } catch { return ''; } };
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'keydown', 'click']) {
    window.addEventListener(type, (e) => {
      if (!e.isTrusted) return;
      lastPress = Date.now();
      const a = e.target?.closest?.('a[href]');
      if (type !== 'click' || a) lastLink = a ? noHash(a.href) : '';
    }, true);
  }
  try {
    if (window === window.top && window.navigation) {
      window.navigation.addEventListener('navigate', (e) => {
        if (!e.cancelable || e.userInitiated || e.hashChange || e.downloadRequest) return;
        if (e.navigationType !== 'push' && e.navigationType !== 'replace') return;
        const url = e.destination?.url || '';
        if (!/^https?:/i.test(url) || sameSite(url)) return;
        if (Date.now() - lastPress > 2000) return;
        if (lastLink && noHash(url) === lastLink) return;
        e.preventDefault();
        report('popup', url);
      });
    }
  } catch { /* no Navigation API: nothing to add */ }

  // Right-click on a link nearly always precedes "Open link in new tab", which
  // fires no JS event at all — so record the intent when the menu opens.
  window.addEventListener('contextmenu', (e) => {
    if (!e.isTrusted) return;
    const anchor = e.target?.closest?.('a[href]');
    if (anchor) reportIntent(anchor.href);
  }, true);

  // Is this anchor a link the user can actually see and aimed at, rather than a
  // click-catcher stretched over the page?
  function isRealLinkClick(anchor, e) {
    try {
      const r = anchor.getBoundingClientRect();
      if (!r.width || !r.height) return false;              // zero-size trap
      if (coversViewport(anchor)) return false;             // full-page click-catcher
      const st = getComputedStyle(anchor);
      if (st.visibility === 'hidden' || st.display === 'none') return false;
      if (parseFloat(st.opacity) < 0.1) return false;       // transparent overlay
      // the pointer must be inside the link's own box
      const x = e.clientX, y = e.clientY;
      if (typeof x !== 'number' || (x === 0 && y === 0)) return true;  // keyboard activation
      return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    } catch {
      return false;
    }
  }

  function coversViewport(el) {
    try {
      const r = el.getBoundingClientRect();
      return r.width >= innerWidth * 0.75 && r.height >= innerHeight * 0.6;
    } catch {
      return false;
    }
  }

  // anchor.click() straight from script
  const nativeClick = nativeClickRef;
  HTMLElement.prototype.click = function () {
    if (this instanceof HTMLAnchorElement) {
      const href = this.getAttribute('href') || '';
      const blank = this.target && this.target !== '_self';
      if (blank || !sameSite(href) || !gestureAlive()) {
        report('popup', href);
        return;
      }
    }
    return nativeClick.call(this);
  };

  // el.dispatchEvent(new MouseEvent('click', ...)) on an anchor
  const nativeDispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (event) {
    if (
      event &&
      /^(click|mousedown|mouseup|pointerdown|auxclick)$/.test(event.type) &&
      this instanceof HTMLAnchorElement
    ) {
      const href = this.getAttribute('href') || '';
      if ((this.target && this.target !== '_self') || !sameSite(href)) {
        report('popup', href);
        return false;
      }
      event.__antiviewSynthetic = true;
    }
    return nativeDispatch.call(this, event);
  };

  // ---------------------------------------------------------------- 5. forms

  // form.submit() from script fires no submit event, so the listener below
  // never sees it — ad scripts build a hidden <form target="_blank"> and call
  // it precisely for that reason.
  const nativeSubmit = HTMLFormElement.prototype.submit;
  HTMLFormElement.prototype.submit = function () {
    const t = this.getAttribute('target') || '';
    if (t && t !== '_self' && t !== '_top' && t !== '_parent') {
      // the address it would open: a GET form puts its fields in the query
      let url = this.action || location.href;
      try {
        if ((this.method || 'get').toLowerCase() === 'get') {
          const u = new URL(url, location.href);
          u.search = '';
          for (const el of this.elements) if (el.name) u.searchParams.append(el.name, el.value);
          url = u.href;
        }
      } catch { /* keep the action */ }
      if (!fineToOpen(url)) {
        report('popup', url);
        return;
      }
    }
    return nativeSubmit.call(this);
  };

  window.addEventListener('submit', (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.target && form.target !== '_self') {
      if (sameSite(form.action || location.href)) {
        form.target = '_self';
      } else {
        e.preventDefault();
        e.stopImmediatePropagation();
        report('popup', form.action);
      }
    }
  }, true);

  // ---------------------------------------------------------------- 6. overlays

  // Anything absolutely positioned, transparent-ish and covering the page is a
  // click trap. Neutralise on sight rather than waiting for the click.
  const OVERLAY_MIN_Z = 999;

  // A transparent full-size layer is ALSO how every video player implements
  // click-to-play. Removing one of those kills playback, so anything belonging to
  // a player is off limits — this check comes before any of the ad heuristics.
  function belongsToPlayer(node) {
    if (node.querySelector('video, audio')) return true;
    const root = node.closest(
      'video, [class*="player"], [id*="player"], [class*="jw-"], [class*="vjs-"], ' +
      '[class*="plyr"], [class*="art-"], [class*="shaka"], [class*="video"]'
    );
    if (root) return true;
    // sits directly on top of a video?
    const near = node.parentElement?.querySelector('video');
    return !!near;
  }

  function defuseOverlay(node) {
    if (!(node instanceof HTMLElement)) return;
    if (node.hasAttribute('data-antiview')) return;
    if (belongsToPlayer(node)) return;

    let style;
    try { style = getComputedStyle(node); } catch { return; }
    if (style.position !== 'fixed' && style.position !== 'absolute') return;
    const z = parseInt(style.zIndex, 10);
    if (!Number.isFinite(z) || z < OVERLAY_MIN_Z) return;
    if (!coversViewport(node)) return;

    const transparent = style.opacity !== '' && parseFloat(style.opacity) < 0.15;
    const empty = node.textContent.trim().length === 0 && !node.querySelector('video, canvas, img[src]');
    const isLink = node.tagName === 'A' || node.querySelector('a[href]');

    if (transparent || (empty && isLink)) {
      node.style.setProperty('pointer-events', 'none', 'important');
      node.remove();
      report('ad', node.tagName + '#' + (node.id || ''));
    }
  }

  // Ad-heavy pages insert nodes in bursts, and getComputedStyle forces layout.
  // Queue candidates and drain them once per frame instead of measuring inline.
  const pending = new Set();
  let scheduled = false;

  function drain() {
    scheduled = false;
    const batch = [...pending];
    pending.clear();
    for (const node of batch) {
      if (node.isConnected) defuseOverlay(node);
    }
  }

  function queue(node) {
    if (!(node instanceof HTMLElement)) return;
    // cheap structural filter first — only these ever act as click traps
    const tag = node.tagName;
    if (tag !== 'DIV' && tag !== 'A' && tag !== 'INS' && tag !== 'SECTION' && tag !== 'ASIDE') {
      return;
    }
    pending.add(node);
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(drain);
    }
  }

  const overlayObserver = new MutationObserver((records) => {
    for (const rec of records) {
      for (const node of rec.addedNodes) queue(node);
    }
  });

  const startObserving = () => {
    overlayObserver.observe(document.documentElement, { childList: true, subtree: true });
    document.querySelectorAll('a, div, ins').forEach(queue);
  };
  if (document.documentElement) startObserving();
  else document.addEventListener('readystatechange', startObserving, { once: true });

  // ---------------------------------------------------------------- 7. beforeunload

  const nativeAdd = EventTarget.prototype.addEventListener;
  let unloadPolicy;
  const unloadForbidden = () => {
    if (unloadPolicy === undefined) {
      try {
        const pol = document.permissionsPolicy || document.featurePolicy;
        unloadPolicy = !!pol && pol.allowsFeature('unload') === false;
      } catch { unloadPolicy = false; }
    }
    return unloadPolicy;
  };
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (type === 'beforeunload' && (this === window || this === document)) return;
    // Pages that forbid 'unload' in their permissions policy still try to add one;
    // Chrome then blames this wrapper (the frame on the stack) for the violation.
    // The listener could never run there, so dropping it changes nothing.
    if (type === 'unload' && this === window && unloadForbidden()) return;
    return nativeAdd.call(this, type, listener, options);
  };
  try {
    Object.defineProperty(window, 'onbeforeunload', {
      configurable: false,
      get: () => null,
      set: () => {}
    });
  } catch { /* already locked */ }

  // ---------------------------------------------------------------- 8. annoyances

  // Notification permission spam. These sites ask on every visit, and "Allow"
  // ends up pushing ads to the desktop. Auto-deny without ever showing the prompt.
  try {
    if (window.Notification) {
      Object.defineProperty(Notification, 'permission', {
        configurable: false,
        get: () => 'denied'
      });
      Notification.requestPermission = (cb) => {
        cb?.('denied');
        return Promise.resolve('denied');
      };
    }
  } catch { /* locked down already */ }

  // Anti-adblock nag screens. Most use one of these well-known detector objects;
  // handing back a "no blocker found" result skips the wall entirely.
  const fakeDetector = function () {
    const self = {
      onDetected: () => self,
      onNotDetected: (cb) => { setTimeout(() => { try { cb?.(); } catch {} }, 0); return self; },
      on: (detected, cb) => { if (!detected) self.onNotDetected(cb); return self; },
      check: () => { self._notDetected(); return true; },
      _notDetected: () => {},
      setOption: () => self,
      clearEvent: () => self
    };
    return self;
  };

  for (const name of ['BlockAdBlock', 'FuckAdBlock', 'blockAdBlock', 'fuckAdBlock',
                      'sniffAdBlock', 'adBlockDetected']) {
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        writable: true,
        value: fakeDetector()
      });
    } catch { /* already defined non-configurable */ }
  }

  try {
    window.canRunAds = true;
    window.isAdBlockActive = false;
    window.adblockDetected = false;
    window.google_jobrunner = function () {};
  } catch { /* ignore */ }

  // Back-button hijacking: ad scripts push dozens of history entries so Back
  // never leaves the page. Cap how many entries a page may push.
  let pushes = 0;
  const nativePush = history.pushState;
  history.pushState = function (...args) {
    if (++pushes > 40) return;              // generous for a real SPA, useless for a trap
    return nativePush.apply(this, args);
  };
  setInterval(() => { pushes = Math.max(0, pushes - 10); }, 10000);

  // Some players pause the moment the tab loses focus, which makes
  // picture-in-picture and second-monitor viewing useless. Report the page as
  // always visible. Playback state itself is untouched.
  //
  // This one is user-switchable, but MAIN-world code cannot read chrome.storage.
  // So the traps are installed unconditionally and consult a flag that the
  // ISOLATED-world script updates by postMessage. The properties stay
  // `configurable: true` and fall back to the real getters when switched off.
  let spoofVisibility = true;

  const nativeHidden = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')?.get;
  const nativeVisibility =
    Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')?.get;

  try {
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => (spoofVisibility ? false : nativeHidden?.call(document) ?? false)
    });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () =>
        spoofVisibility ? 'visible' : nativeVisibility?.call(document) ?? 'visible'
    });
    window.addEventListener('visibilitychange', (e) => {
      if (spoofVisibility) e.stopImmediatePropagation();
    }, true);
    window.addEventListener('blur', (e) => {
      if (spoofVisibility && e.target === window) e.stopImmediatePropagation();
    }, true);
  } catch { /* ignore */ }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const cfg = e.data?.__antiviewCfg;
    if (!cfg) return;
    if (typeof cfg.blockPauseOnBlur === 'boolean') spoofVisibility = cfg.blockPauseOnBlur;
  });

  // ---------------------------------------------------------------- 9. frame busting

  // Ad iframes redirecting the top window.
  if (window.top !== window.self) {
    try {
      const nativeAssign = window.top.location.assign;
      void nativeAssign;   // touching it throws on cross-origin; nothing to patch then
    } catch { /* cross-origin ad frame can't touch us anyway */ }
  }
})();
