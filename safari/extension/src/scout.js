if (typeof chrome === 'undefined' && typeof browser !== 'undefined') { var chrome = browser; }
/**
 * Antiview - scout (ISOLATED world, every site).
 *
 * The reason this exists: a new mirror appears, nothing happens on it, and the
 * only way to find out that Antiview *could* help is to remember to open the
 * popup. The scout notices a streaming page it isn't guarding and offers, once,
 * in a pill that takes itself away after ten seconds.
 *
 * It has to be cheap, because unlike every other script here it runs everywhere:
 *   - top frame only, http(s) only
 *   - one message to the worker, which answers "nothing to do" for almost every
 *     page, and the script stops there
 *   - DOM detection only happens if the worker asks for it, and is two
 *     querySelector calls plus a regex on the URL
 *   - no MutationObserver; one retry on a timer for players that load late
 */

(() => {
  if (window.__antiviewScout) return;
  window.__antiviewScout = true;

  if (window.top !== window) return;                       // top frame only
  if (!/^https?:$/.test(location.protocol)) return;

  // ---------------------------------------------------------------- detection

  // Deliberately not the shared PLAYER_HOSTS list: this is a shape test for
  // "some embed host is serving a player here", not an identity check.
  const PLAYER_IFRAME =
    /(megacloud|rapid-?cloud|rabbitstream|megaplay|vidsrc|vidlink|embed\.|multiembed|filemoon|moonplayer|streamtape|streamwish|dood|mp4upload|mixdrop|upstream|vidmoly|voe\.|vtube|lulustream|kwik|yourupload|gogo-?play|playerx|vidplay|mcloud|jwplayer|plyr|artplayer)/i;

  const WATCH_URL = /\/(watch|episode|ep-|anime|series|stream|player|movie)([/\-?#]|$)/i;

  const AD_SIGNAL =
    /(doubleclick|googlesyndication|adsterra|exoclick|exosrv|juicyads|popads|popcash|propeller|hilltopads|clickadu|admaven|monetag|galaksion|trafficstars|adcash|yllix|bidgear)/i;

  function looksLikeStreaming() {
    // A <video>, or an iframe from something that serves players.
    let hasPlayer = !!document.querySelector('video');
    if (!hasPlayer) {
      for (const f of document.querySelectorAll('iframe[src]')) {
        if (PLAYER_IFRAME.test(f.getAttribute('src') || '')) { hasPlayer = true; break; }
      }
    }
    if (!hasPlayer) return false;

    // ...plus a second signal, so a news site with one video clip is left alone.
    if (WATCH_URL.test(location.pathname)) return true;

    for (const s of document.querySelectorAll('script[src], iframe[src]')) {
      if (AD_SIGNAL.test(s.getAttribute('src') || '')) return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- the pill

  let shown = false;

  function pill({ title, body, primary, secondary, timeout = 10000 }) {
    if (shown) return;
    shown = true;

    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;z-index:2147483646;inset:auto 0 0 0;pointer-events:none;contain:layout style;';
    const shadow = host.attachShadow({ mode: 'closed' });

    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont,
            "SF Pro Text", "Segoe UI", system-ui, sans-serif; }
        .card {
          position: fixed;
          left: 50%;
          bottom: 24px;
          transform: translate(-50%, 140%);
          display: flex;
          align-items: center;
          gap: 14px;
          max-width: min(460px, calc(100vw - 32px));
          padding: 12px 14px 12px 16px;
          border-radius: 18px;
          background: rgba(28, 28, 30, .9);
          backdrop-filter: blur(24px) saturate(180%);
          box-shadow: 0 10px 40px rgba(0, 0, 0, .5);
          color: #fff;
          pointer-events: auto;
          opacity: 0;
          transition: transform .42s cubic-bezier(.32, 1.4, .5, 1), opacity .28s ease;
        }
        .card.in { transform: translate(-50%, 0); opacity: 1; }
        .mark {
          width: 10px; height: 10px; border-radius: 50%; flex: none;
          background: linear-gradient(135deg, #a855f7, #7c3aed);
          box-shadow: 0 0 10px rgba(168, 85, 247, .8);
        }
        .text { min-width: 0; }
        .t { font-size: 13.5px; font-weight: 600; letter-spacing: -.1px; }
        .b {
          font-size: 12px;
          color: rgba(255, 255, 255, .6);
          margin-top: 1px;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .acts { display: flex; gap: 8px; margin-left: auto; flex: none; }
        button {
          appearance: none; border: 0; cursor: pointer;
          border-radius: 11px; padding: 8px 14px;
          font-size: 13px; font-weight: 600; color: #fff;
          background: #0a84ff;
          transition: filter .15s ease;
        }
        button:hover { filter: brightness(1.12); }
        button.ghost { background: rgba(255, 255, 255, .14); }
      </style>
      <div class="card">
        <span class="mark"></span>
        <div class="text">
          <div class="t"></div>
          <div class="b"></div>
        </div>
        <div class="acts"></div>
      </div>
    `;

    const card = shadow.querySelector('.card');
    shadow.querySelector('.t').textContent = title;
    shadow.querySelector('.b').textContent = body;

    let timer = null;
    const close = () => {
      clearTimeout(timer);
      card.classList.remove('in');
      setTimeout(() => host.remove(), 420);
    };

    for (const action of [primary, secondary]) {
      if (!action) continue;
      const btn = document.createElement('button');
      btn.textContent = action.label;
      if (action.ghost) btn.className = 'ghost';
      btn.addEventListener('click', () => {
        close();
        try { action.run(); } catch { /* worker asleep */ }
      });
      shadow.querySelector('.acts').append(btn);
    }

    (document.body || document.documentElement).append(host);
    requestAnimationFrame(() => card.classList.add('in'));

    // Takes itself away. An offer you have to dismiss is a nag.
    if (timeout) timer = setTimeout(close, timeout);

    // Hovering means it is being read — don't yank it mid-sentence.
    card.addEventListener('mouseenter', () => clearTimeout(timer));
    card.addEventListener('mouseleave', () => {
      if (timeout) timer = setTimeout(close, 2600);
    });
  }

  // ---------------------------------------------------------------- flow

  const ask = (msg) =>
    new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (res) => resolve(res || null));
      } catch {
        resolve(null);
      }
    });

  function offerGuard(host, mirrorOf) {
    pill({
      title: mirrorOf ? `Looks like a mirror of ${mirrorOf}` : 'Block ads on this site?',
      body: host,
      primary: {
        label: 'Guard it',
        run: () => chrome.runtime.sendMessage({ type: 'antiview:guard-here', reload: true })
      },
      secondary: {
        label: 'Not this one',
        ghost: true,
        run: () => chrome.runtime.sendMessage({ type: 'antiview:scout-dismiss' })
      }
    });
  }

  function showNotice(notice) {
    pill({
      title: notice.title,
      body: notice.body || location.hostname,
      primary: notice.offerReload
        ? { label: 'Reload', run: () => location.reload() }
        : null,
      timeout: 7000
    });
  }

  (async () => {
    // One round trip. For the overwhelming majority of pages the answer is
    // "none" and this script has now finished doing anything at all.
    const first = await ask({ type: 'antiview:scout', host: location.hostname });
    if (!first || first.action === 'none') return;

    if (first.action === 'notice') {
      showNotice(first.notice);
      return;
    }

    if (first.action !== 'detect') return;

    const check = async () => {
      if (shown || !looksLikeStreaming()) return false;
      const verdict = await ask({ type: 'antiview:scout-detected', host: location.hostname });
      if (verdict?.action === 'offer') {
        offerGuard(location.hostname, verdict.mirrorOf);
        return true;
      }
      return verdict?.action === 'stop';
    };

    if (await check()) return;
    // Players are commonly injected a second or two after load.
    setTimeout(check, 2800);
  })();
})();
