if (typeof chrome === 'undefined' && typeof browser !== 'undefined') { var chrome = browser; }
/**
 * Antiview - element picker (ISOLATED world, injected on demand).
 *
 * Point at anything the blockers left behind, click it, and it stays hidden on
 * that site from then on. The selector is saved per registrable domain and
 * applied as CSS by cleaner.js on every later visit.
 *
 * Everything the picker draws lives in a shadow root on a single host element
 * with `pointer-events: none`, so the page's own CSS can't reach it, and it can
 * never pick itself.
 *
 *   move          highlight whatever is under the cursor
 *   click         hide it
 *   up / down     widen to the parent / narrow back down
 *   esc           done
 */

(() => {
  if (window.__antiviewPicker) {
    window.__antiviewPicker.restart();
    return;
  }

  const HOST_ID = 'antiview-picker-root';

  // ---------------------------------------------------------------- selectors

  // Class names and ids a framework generated are useless in a saved rule: they
  // change on the next deploy, or on the next page load. Anything that looks
  // generated is skipped in favour of structural position.
  function looksGenerated(token) {
    if (!token || token.length > 24) return true;
    if (/^[a-f0-9]{6,}$/i.test(token)) return true;          // hex blob
    if (/[a-z]{2,}[-_]?[a-f0-9]{5,}$/i.test(token)) return true;  // css-modules hash
    if ((token.match(/\d/g) || []).length >= 3) return true; // id-ish counter
    if (/^(css|sc|jsx|svelte|ng|v)-/.test(token)) return true;
    return false;
  }

  const CSS_ESCAPE = (s) => (window.CSS?.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, '\\$&'));

  function usableClasses(el) {
    return [...(el.classList || [])].filter((c) => c && !looksGenerated(c)).slice(0, 3);
  }

  function unique(selector, el) {
    try {
      const found = document.querySelectorAll(selector);
      return found.length === 1 && found[0] === el;
    } catch {
      return false;
    }
  }

  // Index among siblings of the same tag — the fallback when a node has nothing
  // stable to identify it by.
  function nthOfType(el) {
    let i = 1;
    let sib = el;
    while ((sib = sib.previousElementSibling)) {
      if (sib.tagName === el.tagName) i++;
    }
    return `${el.tagName.toLowerCase()}:nth-of-type(${i})`;
  }

  function ownSelector(el) {
    const tag = el.tagName.toLowerCase();

    if (el.id && !looksGenerated(el.id)) {
      const byId = `#${CSS_ESCAPE(el.id)}`;
      if (unique(byId, el)) return byId;
    }

    const classes = usableClasses(el);
    if (classes.length) {
      const byClass = tag + classes.map((c) => '.' + CSS_ESCAPE(c)).join('');
      if (unique(byClass, el)) return byClass;
    }

    // Ad slots are very often identified only by a data attribute.
    for (const attr of ['data-ad-slot', 'data-ad', 'data-slot', 'aria-label', 'name']) {
      const val = el.getAttribute?.(attr);
      if (!val || val.length > 40 || looksGenerated(val)) continue;
      const byAttr = `${tag}[${attr}="${CSS_ESCAPE(val)}"]`;
      if (unique(byAttr, el)) return byAttr;
    }

    return null;
  }

  // Shortest selector that matches this element and nothing else.
  function cssPath(el) {
    const direct = ownSelector(el);
    if (direct) return direct;

    const parts = [];
    let node = el;

    // A path made only of :nth-of-type steps is unique today and meaningless
    // tomorrow — `div:nth-of-type(4)` matches the fourth div under *any* parent.
    // So a path is only accepted once something names a specific place: an id, a
    // class, or <body> itself.
    let anchored = false;

    for (let depth = 0; node && node.nodeType === 1 && depth < 6; depth++) {
      if (node === document.body) { parts.unshift('body'); anchored = true; break; }
      if (node === document.documentElement) break;

      const own = ownSelector(node);
      parts.unshift(own || nthOfType(node));
      if (own) anchored = true;

      // An ancestor that is unique on its own anchors the whole path.
      if (own && own.startsWith('#')) break;

      const candidate = parts.join(' > ');
      if (anchored && unique(candidate, el)) return candidate;

      node = node.parentElement;
    }

    const path = parts.join(' > ');
    return path || nthOfType(el);
  }

  // ---------------------------------------------------------------- overlay

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;pointer-events:none;' +
    'contain:layout style size;';

  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont,
          "SF Pro Text", "Segoe UI", system-ui, sans-serif; }

      .box {
        position: fixed;
        border: 2px solid #0a84ff;
        background: rgba(10, 132, 255, .14);
        border-radius: 4px;
        transition: all .06s linear;
        display: none;
      }
      .tag {
        position: fixed;
        padding: 3px 7px;
        border-radius: 6px;
        background: #0a84ff;
        color: #fff;
        font-size: 11px;
        font-weight: 600;
        white-space: nowrap;
        max-width: 70vw;
        overflow: hidden;
        text-overflow: ellipsis;
        display: none;
      }

      .bar {
        position: fixed;
        left: 50%;
        bottom: 22px;
        transform: translateX(-50%);
        display: flex;
        align-items: center;
        gap: 12px;
        padding: 11px 16px;
        border-radius: 16px;
        background: rgba(28, 28, 30, .92);
        backdrop-filter: blur(20px) saturate(180%);
        box-shadow: 0 8px 32px rgba(0, 0, 0, .45);
        color: #fff;
        font-size: 13px;
        pointer-events: auto;
        white-space: nowrap;
      }
      .bar b { font-weight: 600; }
      .hint { color: rgba(255, 255, 255, .62); font-size: 12px; }
      kbd {
        display: inline-block;
        padding: 1px 5px;
        border-radius: 4px;
        background: rgba(255, 255, 255, .16);
        font-size: 11px;
        font-family: inherit;
      }
      button {
        appearance: none;
        border: 0;
        border-radius: 10px;
        padding: 7px 13px;
        font-size: 13px;
        font-weight: 600;
        color: #fff;
        background: #0a84ff;
        cursor: pointer;
      }
      button.ghost { background: rgba(255, 255, 255, .16); }
      .count { color: #30d158; font-variant-numeric: tabular-nums; }
    </style>
    <div class="box"  part="box"></div>
    <div class="tag"  part="tag"></div>
    <div class="bar">
      <b>Pick an ad</b>
      <span class="hint">click to hide &nbsp;·&nbsp; <kbd>↑</kbd><kbd>↓</kbd> resize &nbsp;·&nbsp; <kbd>esc</kbd> done</span>
      <span class="count" hidden></span>
      <button class="undo ghost" hidden>Undo</button>
      <button class="done">Done</button>
    </div>
  `;

  const box = shadow.querySelector('.box');
  const tag = shadow.querySelector('.tag');
  const countEl = shadow.querySelector('.count');
  const undoBtn = shadow.querySelector('.undo');

  // ---------------------------------------------------------------- state

  let target = null;       // what the box is drawn around
  let hovered = null;      // what the pointer is actually over
  let active = false;
  const hiddenNow = [];    // { el, selector, prevInline } for undo

  function rectOf(el) {
    try { return el.getBoundingClientRect(); } catch { return null; }
  }

  function draw() {
    if (!target || !target.isConnected) {
      box.style.display = 'none';
      tag.style.display = 'none';
      return;
    }
    const r = rectOf(target);
    if (!r || (!r.width && !r.height)) {
      box.style.display = 'none';
      tag.style.display = 'none';
      return;
    }

    box.style.display = 'block';
    box.style.left = `${r.left}px`;
    box.style.top = `${r.top}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;

    const label = `${target.tagName.toLowerCase()} · ${Math.round(r.width)}×${Math.round(r.height)}`;
    tag.textContent = label;
    tag.style.display = 'block';
    // above the box, or inside it when there is no room
    const above = r.top > 24;
    tag.style.left = `${Math.max(4, r.left)}px`;
    tag.style.top = above ? `${r.top - 22}px` : `${r.top + 4}px`;
  }

  // Never let the picker hide the whole page, or the video being watched.
  function pickable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.body || el === document.documentElement) return false;
    if (el.id === HOST_ID) return false;
    if (el.matches?.('video, audio')) return false;
    return true;
  }

  function onMove(e) {
    if (!active) return;
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!pickable(el) || el === hovered) return;
    hovered = el;
    target = el;
    draw();
  }

  function hide(el) {
    if (!pickable(el)) return;

    const selector = cssPath(el);
    const prevInline = el.getAttribute('style');

    // Hide immediately for feedback; the saved CSS rule is what makes it stick.
    el.style.setProperty('display', 'none', 'important');
    hiddenNow.push({ el, selector, prevInline });

    countEl.hidden = false;
    countEl.textContent = `${hiddenNow.length} hidden`;
    undoBtn.hidden = false;

    try {
      chrome.runtime.sendMessage({ type: 'antiview:hide-add', selector });
    } catch { /* worker asleep */ }

    target = null;
    hovered = null;
    draw();
  }

  function undo() {
    const last = hiddenNow.pop();
    if (!last) return;

    if (last.prevInline === null) last.el.removeAttribute('style');
    else last.el.setAttribute('style', last.prevInline);

    try {
      chrome.runtime.sendMessage({ type: 'antiview:hide-remove', selector: last.selector });
    } catch { /* worker asleep */ }

    countEl.textContent = `${hiddenNow.length} hidden`;
    countEl.hidden = hiddenNow.length === 0;
    undoBtn.hidden = hiddenNow.length === 0;
  }

  function onClick(e) {
    if (!active) return;
    // the toolbar is inside the shadow root and handles its own clicks
    if (e.composedPath?.().includes(host)) return;

    e.preventDefault();
    e.stopImmediatePropagation();
    hide(document.elementFromPoint(e.clientX, e.clientY));
  }

  function onKey(e) {
    if (!active) return;

    if (e.key === 'Escape') { e.preventDefault(); stop(); return; }

    if (e.key === 'ArrowUp' && target?.parentElement) {
      e.preventDefault();
      const parent = target.parentElement;
      if (pickable(parent)) { target = parent; draw(); }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      // back toward whatever the pointer is over
      if (hovered && hovered !== target && target?.contains(hovered)) {
        let node = hovered;
        while (node.parentElement && node.parentElement !== target) node = node.parentElement;
        if (pickable(node)) { target = node; draw(); }
      }
      return;
    }

    if (e.key === 'Enter' && target) { e.preventDefault(); hide(target); }
    if ((e.key === 'z' || e.key === 'Z') && (e.ctrlKey || e.metaKey)) { e.preventDefault(); undo(); }
  }

  // Swallow the mousedown too, or the page navigates before our click lands.
  function swallow(e) {
    if (!active) return;
    if (e.composedPath?.().includes(host)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  const LISTENERS = [
    ['mousemove', onMove, true],
    ['click', onClick, true],
    ['mousedown', swallow, true],
    ['mouseup', swallow, true],
    ['pointerdown', swallow, true],
    ['auxclick', swallow, true],
    ['keydown', onKey, true],
    ['scroll', draw, true],
    ['resize', draw, true]
  ];

  function start() {
    if (active) return;
    active = true;
    (document.body || document.documentElement).append(host);
    for (const [type, fn, capture] of LISTENERS) {
      window.addEventListener(type, fn, capture);
    }
    draw();
  }

  function stop() {
    active = false;
    for (const [type, fn, capture] of LISTENERS) {
      window.removeEventListener(type, fn, capture);
    }
    host.remove();
    target = null;
    hovered = null;
    try { chrome.runtime.sendMessage({ type: 'antiview:picker-done' }); } catch { /* ignore */ }
  }

  shadow.querySelector('.done').addEventListener('click', stop);
  undoBtn.addEventListener('click', undo);

  window.__antiviewPicker = { restart: start, stop };
  start();
})();
