// Antiview - service worker
// Responsibilities:
//   1. keep the list of "guarded" sites in sync with dynamically registered content scripts
//   2. kill any tab/window a guarded site manages to open anyway (backstop for popunders)
//   3. keep per-site block counters for the toolbar badge

import {
  AD_SHAPES,
  DEFAULT_SITES,
  GLOBAL_EXCLUDES,
  PLAYER_HOSTS,
  registrableDomain,
  hostMatchesList,
  mirrorOf,
  matchPatternsFor
} from './src/shared.js';

const GUARD_SCRIPT_ID = 'antiview-popup-guard';
const CLEANER_SCRIPT_ID = 'antiview-cleaner';
const PLAYER_SCRIPT_ID = 'antiview-player';
const SCOUT_SCRIPT_ID = 'antiview-scout';
const YOUTUBE_SCRIPT_ID = 'antiview-youtube';
const YOUTUBE_MAIN_SCRIPT_ID = 'antiview-youtube-main';
// YouTube blocks the video ("Video playback is blocked") the moment a script
// takes the ads out of its data, jumps an ad, speeds it up or clicks Skip
// (8-9 Dec 2026). So Antiview only mutes the ad through the player's own mute
// and presses Skip with a real click (ytSkip below). False = nothing on YouTube.
const YOUTUBE_READY = true;

const defaults = {
  enabled: true,
  strictMode: false,      // block EVERY new tab from a guarded site, even same-site
  guardEverywhere: false, // guard all sites except GLOBAL_EXCLUDES (beats mirror churn)
  purgeHistory: false,    // remove blocked popup URLs from browsing history
  autoMirror: true,       // guard hianime.nz on sight because hianime.to is guarded
  scout: true,            // offer to guard unrecognised streaming sites, in page
  ytAds: true,            // skip YouTube video ads and hide its ad boxes
  sites: DEFAULT_SITES,
  allowDomains: [],       // extra domains a guarded site may open tabs to
  blockDomains: [],       // domains YOU blocked: never loaded, never opened as a tab
  autoBlock: true,        // 3rd popup from one domain adds it to blockDomains
  userHides: {},          // { [domain]: [css selector, ...] } from the picker
  scoutDismissed: [],     // domains where the offer was declined — never ask again
  stats: {}               // { [domain]: { ads: n, popups: n } }
};

async function getState() {
  const stored = await chrome.storage.local.get(defaults);
  return { ...defaults, ...stored };
}

// ---------------------------------------------------------------- content scripts

async function doSyncContentScripts() {
  const { enabled, sites, guardEverywhere, scout, ...state } = await getState();
  const ytAds = YOUTUBE_READY && state.ytAds;

  let matches = [];
  let excludeMatches;
  if (enabled) {
    if (guardEverywhere) {
      matches = ['*://*/*'];
      excludeMatches = matchPatternsFor(GLOBAL_EXCLUDES);
    } else {
      // player hosts included so the scripts also run *inside* the embed iframe,
      // where the actual <video> lives
      matches = matchPatternsFor([...sites, ...PLAYER_HOSTS]);
    }
    // sites you paused for a few minutes run without any of the scripts
    const paused = activePaused(await loadPaused());
    if (paused.length) excludeMatches = [...(excludeMatches || []), ...matchPatternsFor(paused)];
  }

  // The scout is the one script that runs outside the guarded set — that is the
  // whole point of it, since it exists to notice sites that aren't guarded yet.
  // It gets its own match list and its own on/off switch.
  const scoutMatches = enabled && scout ? ['*://*/*'] : [];
  const scoutExcludes = matchPatternsFor(GLOBAL_EXCLUDES);

  const specs = [
    {
      // MAIN world so it can replace window.open before the page's own scripts run
      id: GUARD_SCRIPT_ID,
      js: ['src/popup-guard.js'],
      matches,
      allFrames: true,
      matchOriginAsFallback: true,
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
      ...(excludeMatches?.length ? { excludeMatches } : {})
    },
    {
      // ISOLATED world: DOM cleanup + talks to the service worker
      id: CLEANER_SCRIPT_ID,
      js: ['src/cleaner.js'],
      matches,
      allFrames: true,
      runAt: 'document_start',
      world: 'ISOLATED',
      persistAcrossSessions: true,
      ...(excludeMatches?.length ? { excludeMatches } : {})
    },
    {
      // player enhancements: hotkeys, resume, cinema mode. Runs in every frame —
      // the one holding the <video> is usually a cross-origin embed iframe.
      id: PLAYER_SCRIPT_ID,
      js: ['src/player.js'],
      matches,
      allFrames: true,
      runAt: 'document_idle',
      world: 'ISOLATED',
      persistAcrossSessions: true,
      ...(excludeMatches?.length ? { excludeMatches } : {})
    },
    {
      // Every site, top frame only, and it bails on the worker's first answer.
      id: SCOUT_SCRIPT_ID,
      js: ['src/scout.js'],
      matches: scoutMatches,
      allFrames: false,
      runAt: 'document_idle',
      world: 'ISOLATED',
      persistAcrossSessions: true,
      ...(scoutMatches.length ? { excludeMatches: scoutExcludes } : {})
    },
    {
      // YouTube is never guarded (the cleaner hid its thumbnails), so its
      // ads get a small script of their own. All frames: covers embeds too.
      id: YOUTUBE_SCRIPT_ID,
      js: ['src/youtube.js'],
      matches: enabled && ytAds ? ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'] : [],
      allFrames: true,
      runAt: 'document_start',
      world: 'ISOLATED',
      persistAcrossSessions: true
    },
    {
      // takes the ads out of YouTube's video data before the player sees them
      id: YOUTUBE_MAIN_SCRIPT_ID,
      js: ['src/youtube-main.js'],
      matches: enabled && ytAds ? ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'] : [],
      allFrames: true,
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true
    }
  ];

  let existing = [];
  try {
    existing = await chrome.scripting.getRegisteredContentScripts();
  } catch { /* treat as none registered */ }
  const known = new Set(existing.map((s) => s.id));

  // A spec with no matches is a spec that should not be registered at all —
  // registerContentScripts rejects an empty match list, so those are dropped
  // instead. Done per spec, because the scout can be off while the guards are on.
  const drop = specs.filter((s) => !s.matches.length).map((s) => s.id).filter((id) => known.has(id));
  if (drop.length) {
    try { await chrome.scripting.unregisterContentScripts({ ids: drop }); } catch { /* raced */ }
  }

  for (const spec of specs) {
    if (!spec.matches.length) continue;
    try {
      if (known.has(spec.id)) {
        // update, not unregister+register: no window where a concurrent call
        // can slip in and re-create the same id
        await chrome.scripting.updateContentScripts([spec]);
      } else {
        await chrome.scripting.registerContentScripts([spec]);
      }
    } catch (err) {
      // Another sync won the race and registered it first -> just update.
      if (String(err?.message || err).includes('Duplicate script ID')) {
        try { await chrome.scripting.updateContentScripts([spec]); } catch { /* give up */ }
      } else {
        console.warn('[Antiview] could not sync', spec.id, err);
        chrome.storage.local.set({ lastSyncError: `${spec.id}: ${err?.message || err}` }).catch(() => {});
      }
    }
  }
}

// ---------------------------------------------------------------- allow rules

// The heuristic regexes match URL *shape*, and plenty of legitimate video hosts
// share that shape (lulustream.com/aBc123XY is a real embed, and matches the
// "random domain + generated token" rule exactly). Without this, switching to
// "Server 2" would silently fail with the video never loading.
//
// So: every guarded site, every known player/embed host, and anything the user
// allowed gets an explicit `allow` rule at a priority above every block rule.
// These are dynamic rules, so user-added mirrors are covered automatically.
const ALLOW_PRIORITY = 1000;
// Above the allow rules: a domain you blocked by hand wins over everything,
// including the player carve-out. You asked for it to go away, so it goes away.
const USER_BLOCK_PRIORITY = 2000;

const cleanDomain = (d) =>
  String(d).trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^\*\./, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '');

async function syncAllowRules() {
  const { sites, allowDomains, blockDomains } = await getState();

  const blocked = [...new Set(blockDomains.map(cleanDomain))].filter((d) => d.includes('.'));

  const domains = [...new Set([...sites, ...PLAYER_HOSTS, ...allowDomains])]
    .map(cleanDomain)
    .filter((d) => d.includes('.') && !blocked.includes(d));

  const rules = domains.map((domain, i) => ({
    id: i + 1,
    priority: ALLOW_PRIORITY,
    action: { type: 'allow' },
    condition: {
      urlFilter: `||${domain}^`,
      resourceTypes: [
        'main_frame', 'sub_frame', 'script', 'image', 'xmlhttprequest',
        'stylesheet', 'object', 'ping', 'media', 'websocket', 'font', 'other'
      ]
    }
  }));

  // YouTube shows its "ad blockers are not allowed" wall the moment one of its
  // ad requests (doubleclick and the like) fails. So nothing it asks for is
  // blocked; its ads play muted and Skip is pressed for you (see YOUTUBE_READY).
  rules.push({
    id: rules.length + 1,
    priority: ALLOW_PRIORITY,
    action: { type: 'allow' },
    condition: { initiatorDomains: ['youtube.com', 'youtube-nocookie.com'] }
  });

  // Everything, on every site: the whole point is that it never comes back.
  for (const domain of blocked) {
    rules.push({
      id: rules.length + 1,
      priority: USER_BLOCK_PRIORITY,
      action: { type: 'block' },
      condition: { urlFilter: `||${domain}^` }
    });
  }

  // Everything up to here has to work; what follows is extra blocking that may
  // be dropped if Chrome refuses it.
  const core = [...rules];

  // ad scripts recognised by the shape of their address, on guarded sites only
  const guarded = [...new Set(sites.map(cleanDomain))].filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
  for (const { regex, types } of guarded.length ? AD_SHAPES : []) {
    // one refused regex would take every rule in the update down with it
    const ok = await chrome.declarativeNetRequest.isRegexSupported({ regex, isCaseSensitive: false });
    if (!ok.isSupported) {
      console.warn('[Antiview] ad shape refused', regex, ok.reason);
      continue;
    }
    rules.push({
      id: rules.length + 1,
      priority: 2,
      action: { type: 'block' },
      condition: {
        regexFilter: regex,
        isUrlFilterCaseSensitive: false,
        initiatorDomains: guarded,
        domainType: 'thirdParty',
        resourceTypes: types
      }
    });
  }

  // ~3,500 ad and tracker hosts from Peter Lowe's list (rules/hosts-pgl.txt,
  // the list uBlock Origin enables by default), as ONE rule: requestDomains
  // covers each host and its subdomains. The allow rules above still win.
  const hosts = await loadHostList();
  if (hosts.length) {
    rules.push({
      id: rules.length + 1,
      priority: 1,
      action: { type: 'block' },
      condition: {
        requestDomains: hosts,
        resourceTypes: [
          'main_frame', 'sub_frame', 'script', 'image', 'xmlhttprequest',
          'stylesheet', 'object', 'ping', 'media', 'websocket', 'other'
        ]
      }
    });
  }

  try {
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: existing.map((r) => r.id),
      addRules: rules
    });
  } catch (err) {
    console.warn('[Antiview] could not sync allow rules', err);
    // Never let the extra blocking cost the allow rules that keep players working.
    if (rules.length > core.length) {
      try {
        const existing = await chrome.declarativeNetRequest.getDynamicRules();
        await chrome.declarativeNetRequest.updateDynamicRules({
          removeRuleIds: existing.map((r) => r.id),
          addRules: core
        });
      } catch { /* nothing more to try */ }
    }
  }
}

// Serialise every caller onto one chain so two syncs can never interleave.
let syncChain = Promise.resolve();
function syncContentScripts() {
  syncChain = syncChain
    .catch(() => {})
    .then(() => doSyncContentScripts())
    // written down for troubleshooting: what is registered after each sync
    .then(async () => {
      const ids = (await chrome.scripting.getRegisteredContentScripts()).map((s) => `${s.id}:${s.matches?.length || 0}`);
      await chrome.storage.local.set({ lastSync: `${new Date().toISOString()} ${ids.join(' ')}` });
    }, async (err) => {
      await chrome.storage.local.set({ lastSync: `${new Date().toISOString()} FAILED ${err?.message || err}` });
      throw err;
    });
  return syncChain;
}

// Chrome can lose the registered scripts when a new version loads as the
// browser starts (9 Dec 2026: the YouTube scripts stayed missing until the
// next sync). So check, soon after each start and then every minute, that
// every script that should be there is, and register again if one is not.
async function ensureScripts() {
  const { enabled, scout, ytAds } = await getState();
  if (!enabled) return;
  const want = [GUARD_SCRIPT_ID, CLEANER_SCRIPT_ID, PLAYER_SCRIPT_ID];
  if (scout) want.push(SCOUT_SCRIPT_ID);
  if (YOUTUBE_READY && ytAds) want.push(YOUTUBE_SCRIPT_ID, YOUTUBE_MAIN_SCRIPT_ID);
  let have;
  try {
    have = new Set((await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id));
  } catch { return; }
  if (want.some((id) => !have.has(id))) await syncContentScripts();
}
setTimeout(ensureScripts, 5000);
setTimeout(ensureScripts, 20000);

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(null);
  await chrome.storage.local.set({ ...defaults, ...current });
  await syncContentScripts();
  await syncAllowRules();
  reinjectOpenTabs();
});

// The self-restart doesn't always come with onInstalled, and then a script
// added in the new version (youtube.js in 1.9.16) is never registered. So the
// first time each version's worker starts, do the install work anyway.
(async () => {
  const version = chrome.runtime.getManifest().version;
  const { setUpFor } = await chrome.storage.local.get('setUpFor');
  if (setUpFor === version) return;
  await chrome.storage.local.set({ setUpFor: version });
  const current = await chrome.storage.local.get(null);
  await chrome.storage.local.set({ ...defaults, ...current });
  await syncContentScripts();
  await syncAllowRules();
  reinjectOpenTabs();
})();

chrome.runtime.onStartup.addListener(() => {
  syncContentScripts();
  syncAllowRules();
  autoUpdateOnStartup();
});

// Install a waiting update when the browser starts: nothing is playing yet, so
// the extension restarting costs nothing. Needs the helper update.cmd set up;
// without it this quietly does nothing and the Update button stays.
async function autoUpdateOnStartup() {
  await checkForUpdate();
  const { updateReady } = await chrome.storage.local.get('updateReady');
  if (updateReady) installUpdate();
}

// ---------------------------------------------------------------- pause
//
// "Pause on this site for 5 minutes": for a login or download that really needs
// a popup. The scripts are unregistered for that site and the tab backstop
// ignores it; an alarm puts everything back when the time is up.
let pausedCache = {};
const activePaused = (p) => Object.keys(p || {}).filter((d) => p[d] > Date.now());

async function loadPaused() {
  const { pausedSites = {} } = await chrome.storage.local.get('pausedSites');
  pausedCache = pausedSites;
  return pausedSites;
}
loadPaused();

async function pauseSite(domain, minutes) {
  const pausedSites = await loadPaused();
  for (const d of Object.keys(pausedSites)) if (pausedSites[d] <= Date.now()) delete pausedSites[d];
  if (minutes > 0) pausedSites[domain] = Date.now() + minutes * 60000;
  else delete pausedSites[domain];
  pausedCache = pausedSites;
  await chrome.storage.local.set({ pausedSites });
  if (minutes > 0) chrome.alarms.create('antiview-unpause', { when: pausedSites[domain] + 500 });
}

chrome.alarms?.onAlarm.addListener(async (a) => {
  if (a.name !== 'antiview-unpause') return;
  const pausedSites = await loadPaused();
  for (const d of Object.keys(pausedSites)) if (pausedSites[d] <= Date.now()) delete pausedSites[d];
  await chrome.storage.local.set({ pausedSites });
  const next = Math.min(...Object.values(pausedSites));
  if (Number.isFinite(next)) chrome.alarms.create('antiview-unpause', { when: next + 500 });
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.pausedSites) {
    pausedCache = changes.pausedSites.newValue || {};
    guardedTabs.clear();
    syncContentScripts();
  }
  if (changes.sites || changes.enabled || changes.guardEverywhere || changes.scout || changes.ytAds) {
    guardedTabs.clear();
    syncContentScripts();
  }
  if (changes.sites || changes.allowDomains || changes.blockDomains) syncAllowRules();
});

// ---------------------------------------------------------------- tab backstop

const guardedTabs = new Map();   // tabId -> registrable domain of a guarded page
// "What did I block" list for the popup. In storage.session so it survives the
// service worker being evicted between the block and the popup being opened.
async function recordClosed(entry) {
  try {
    const { recentlyClosed = [] } = await chrome.storage.session.get('recentlyClosed');
    recentlyClosed.unshift(entry);
    recentlyClosed.splice(20);
    await chrome.storage.session.set({ recentlyClosed });
  } catch { /* session storage unavailable */ }
}

// Last click inside a guarded page: { tabId, at }. Lets us attribute an
// opener-less popup (rel="noopener") back to the page that spawned it.
// Kept in storage.session, not a variable: the service worker is evicted after
// ~30s idle and every in-memory value dies with it.
async function setGesture(tabId) {
  try {
    await chrome.storage.session.set({ lastGesture: { tabId, at: Date.now() } });
  } catch { /* session storage unavailable */ }
}

async function getGesture() {
  try {
    const { lastGesture } = await chrome.storage.session.get('lastGesture');
    return lastGesture || null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- page activity
//
// The one thing every popunder has in common: the *page* produced it, so the page
// was doing something a few milliseconds earlier — a click landed on it, or the
// MAIN-world guard just trapped a window.open. A link handed to Chrome by another
// app (Discord, mail, a PDF) arrives while the guarded tab has been sitting idle,
// which is why it must never be attributed to that tab.
const ACTIVITY_TTL = 2500;

async function noteActivity(tabId) {
  if (tabId === undefined || tabId === null) return;
  try {
    const { pageActivity = {} } = await chrome.storage.session.get('pageActivity');
    const now = Date.now();
    for (const [id, at] of Object.entries(pageActivity)) {
      if (now - at > ACTIVITY_TTL * 4) delete pageActivity[id];
    }
    pageActivity[tabId] = now;
    await chrome.storage.session.set({ pageActivity });
  } catch { /* session storage unavailable */ }
}

async function wasActive(tabId) {
  if (tabId === undefined || tabId === null) return false;
  try {
    const { pageActivity = {} } = await chrome.storage.session.get('pageActivity');
    const at = pageActivity[tabId];
    return at !== undefined && Date.now() - at <= ACTIVITY_TTL;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- user intent
//
// Tabs the user explicitly asked for: ctrl/cmd-click, middle-click, or a
// right-click that preceded "Open link in new tab". These must never be closed —
// a popunder is defined by the user NOT having asked for it, so an explicit
// request is the cleanest signal there is that a tab is wanted.
const INTENT_TTL = 30000;   // right-click -> menu -> click takes a few seconds

async function recordIntent(url) {
  if (!url) return;
  try {
    const { intents = [] } = await chrome.storage.session.get('intents');
    const now = Date.now();
    const fresh = intents.filter((i) => now - i.at < INTENT_TTL);
    fresh.unshift({ url, at: now });
    fresh.splice(20);
    // `lastUserOpen` is the URL-free version of the same fact. Matching on URL
    // fails whenever the site rewrites the href between the mousedown and the
    // navigation (tracking params, redirect wrappers), and a middle-click is
    // unambiguous on its own: the user asked for a tab a moment ago, so the very
    // next tab to appear is theirs whatever address it ends up at.
    await chrome.storage.session.set({ intents: fresh, lastUserOpen: now });
  } catch { /* session storage unavailable */ }
}

// Did the user ask for a new tab in the last couple of seconds?
const USER_OPEN_TTL = 2500;
async function userAskedRecently() {
  try {
    const { lastUserOpen } = await chrome.storage.session.get('lastUserOpen');
    return !!lastUserOpen && Date.now() - lastUserOpen <= USER_OPEN_TTL;
  } catch {
    return false;
  }
}

// Consumes a matching intent. Exact URL first, then same registrable domain —
// sites rewrite hrefs on click (tracking params, redirect wrappers) often enough
// that exact matching alone would still block the user's own clicks.
async function claimIntent(targetUrl) {
  if (!targetUrl) return false;
  try {
    const { intents = [] } = await chrome.storage.session.get('intents');
    if (!intents.length) return false;

    const now = Date.now();
    let targetDomain = '';
    try { targetDomain = registrableDomain(new URL(targetUrl).hostname); } catch { /* ignore */ }

    const idx = intents.findIndex((i) => {
      if (now - i.at > INTENT_TTL) return false;
      if (i.url === targetUrl) return true;
      try {
        return !!targetDomain && registrableDomain(new URL(i.url).hostname) === targetDomain;
      } catch {
        return false;
      }
    });
    if (idx === -1) return false;

    intents.splice(idx, 1);
    await chrome.storage.session.set({ intents });
    return true;
  } catch {
    return false;
  }
}

// Live lookup: is this tab currently on a guarded site? Returns its domain.
async function domainOfTab(tabId) {
  if (tabId === undefined || tabId === null) return null;
  let tab;
  try { tab = await chrome.tabs.get(tabId); } catch { return null; }
  const url = tab?.url || tab?.pendingUrl || '';
  let host;
  try { host = new URL(url).hostname; } catch { return null; }
  const { enabled, sites, guardEverywhere } = await getState();
  if (!enabled) return null;
  return isGuarded(host, sites, guardEverywhere) ? registrableDomain(host) : null;
}

function isGuarded(host, sites, guardEverywhere = false) {
  if (!host) return false;
  if (hostMatchesList(host, activePaused(pausedCache))) return false;
  if (guardEverywhere) return !hostMatchesList(host, GLOBAL_EXCLUDES);
  return hostMatchesList(host, sites);
}

// ---------------------------------------------------------------- adding sites

async function addSite(domain) {
  if (!domain || !domain.includes('.')) return false;
  const { sites } = await getState();
  if (hostMatchesList(domain, sites)) return false;
  await chrome.storage.local.set({ sites: [...sites, domain] });
  return true;
}

// A one-shot message for the scout to show on its next run in this tab.
async function setNotice(tabId, notice) {
  try {
    const { notices = {} } = await chrome.storage.session.get('notices');
    notices[tabId] = { ...notice, at: Date.now() };
    for (const [id, n] of Object.entries(notices)) {
      if (Date.now() - n.at > 60000) delete notices[id];
    }
    await chrome.storage.session.set({ notices });
  } catch { /* session storage unavailable */ }
}

async function takeNotice(tabId) {
  try {
    const { notices = {} } = await chrome.storage.session.get('notices');
    const notice = notices[tabId];
    if (!notice) return null;
    delete notices[tabId];
    await chrome.storage.session.set({ notices });
    return Date.now() - notice.at < 30000 ? notice : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- mirror guard
//
// These sites rotate TLDs weekly, and every rotation used to mean the blocking
// silently stopped working until the new domain was added by hand. A host whose
// label matches a site already being guarded is almost certainly the same site
// at a new address, so it is guarded on sight.
//
// The content scripts want document_start to do their best work, so strictly
// this wants a reload — but reloading the page somebody just opened is rude.
// Instead the scripts are injected into the live page straight away, which is
// enough for anything the page does from here on, and the scout offers a reload.

async function autoGuardMirror(tabId, url) {
  const { enabled, autoMirror, sites, guardEverywhere } = await getState();
  if (!enabled || !autoMirror || guardEverywhere) return;

  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return; }
  if (isGuarded(host, sites) || hostMatchesList(host, GLOBAL_EXCLUDES)) return;
  if (hostMatchesList(host, activePaused(pausedCache))) return;   // paused, not new

  const parent = mirrorOf(host, sites);
  if (!parent) return;

  const domain = registrableDomain(host);
  if (!(await addSite(domain))) return;

  // Inject now so the current page is covered without a reload.
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['src/popup-guard.js'],
      world: 'MAIN'
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ['src/cleaner.js', 'src/player.js']
    });
  } catch { /* page already gone, or a URL we may not touch */ }

  await setNotice(tabId, {
    title: `Now guarding ${domain}`,
    body: `recognised as a mirror of ${parent}`,
    offerReload: true
  });
}

chrome.webNavigation.onCommitted.addListener((details) => {
  if (!/^https?:/i.test(details.url)) return;
  if (details.frameId === 0) autoGuardMirror(details.tabId, details.url);
  else injectIntoFrame(details.tabId, details.frameId, details.url);
});

// The <video> almost always lives in an embed iframe, and embed hosts rotate
// faster than PLAYER_HOSTS can be kept up to date. A frame on a host the static
// registration doesn't cover used to get no scripts at all: hotkeys were dead,
// resume never fired, and the embed's own popunders ran unguarded. So every
// subframe of a guarded tab gets the scripts here, the moment it commits.
async function injectIntoFrame(tabId, frameId, url) {
  let host;
  try { host = new URL(url).hostname; } catch { return; }

  const { enabled, sites, guardEverywhere } = await getState();
  if (!enabled || guardEverywhere) return;               // everywhere = already registered
  if (hostMatchesList(host, [...sites, ...PLAYER_HOSTS])) return;   // ditto
  if (!(await domainOfTab(tabId))) return;               // tab isn't a guarded site

  const target = { tabId, frameIds: [frameId] };
  try {
    // Each script bails on a second run, so a race with the static registration is harmless.
    await chrome.scripting.executeScript({
      target, files: ['src/popup-guard.js'], world: 'MAIN', injectImmediately: true
    });
    await chrome.scripting.executeScript({
      target, files: ['src/cleaner.js', 'src/player.js'], injectImmediately: true
    });
  } catch { /* frame navigated away, or about:/chrome: content */ }
}

async function noteTab(tabId, url) {
  const { enabled, sites, guardEverywhere } = await getState();
  if (!enabled || !url) return;
  let host;
  try { host = new URL(url).hostname; } catch { return; }
  if (isGuarded(host, sites, guardEverywhere)) guardedTabs.set(tabId, registrableDomain(host));
  else guardedTabs.delete(tabId);
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status === 'loading') noteTab(tabId, tab.url || info.url);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  guardedTabs.delete(tabId);
  forgetWatchedTab(tabId);
});

const DAILY_KEEP = 30;   // days of history for the stats page

const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function bump(domain, kind, delta = 1) {
  const { stats } = await getState();
  const entry = stats[domain] || { ads: 0, popups: 0 };
  entry[kind] += delta;
  stats[domain] = entry;

  // Per-day buckets, so the stats page can show "this week" and not just all-time.
  const { statsDaily = {} } = await chrome.storage.local.get('statsDaily');
  const today = dayKey();
  const day = statsDaily[today] || (statsDaily[today] = {});
  const d = day[domain] || (day[domain] = { ads: 0, popups: 0 });
  d[kind] += delta;
  for (const k of Object.keys(statsDaily).sort().slice(0, -DAILY_KEEP)) delete statsDaily[k];

  await chrome.storage.local.set({ stats, statsDaily });
}

async function handleNewTab(tab) {
  const { enabled, strictMode, allowDomains, blockDomains } = await getState();
  if (!enabled) return;

  // A domain on your blocklist is closed on sight — no opener, no gesture, no
  // activity check. Those checks exist to avoid closing a tab you wanted, and
  // this is the one case where you have already said you never want it.
  if (blockDomains.length) {
    const url = tab.pendingUrl || tab.url || '';
    let host = '';
    try { host = new URL(url).hostname; } catch { /* about:blank */ }
    if (host && hostMatchesList(host, blockDomains)) {
      await markBlocked(tab.id);
      try {
        await chrome.tabs.remove(tab.id);
        await recordClosed({ url, from: registrableDomain(host), why: 'blocklist', at: Date.now() });
        await purge(url);
      } catch { /* tab already gone */ }
      return;
    }
  }

  let openerId = tab.openerTabId;
  let why = 'opener';

  // Resolve the opener by asking Chrome, NOT from the in-memory map: this service
  // worker is torn down after ~30s idle and restarted to handle this very event,
  // so any Map populated by earlier listeners is empty by the time we get here.
  let openerDomain = openerId === undefined ? null : await domainOfTab(openerId);

  // window.open(url, '_blank', 'noopener') and rel="noopener" produce a tab with
  // NO openerTabId at all. Fall back to the last guarded tab the user clicked in.
  if (!openerDomain) {
    const gesture = await getGesture();
    if (gesture && Date.now() - gesture.at < 1500) {
      openerId = gesture.tabId;
      openerDomain = await domainOfTab(gesture.tabId);
      why = 'gesture';
    }
  }

  // NOTE: there used to be a "the active tab is probably the source" fallback here.
  // It attributed every user-opened tab (Ctrl+T, bookmark, omnibox) to whatever
  // page happened to be in front, and closed it. An untraceable tab is not a
  // popunder — without an opener or a fresh gesture we leave it alone.

  if (!openerDomain) return;                    // not traceable to a guarded site

  // The guarded page must actually have been doing something. Without this, a
  // link handed to Chrome by another app (Discord, mail, a PDF) gets pinned on
  // whatever tab Chrome happened to have open and closed on the spot — and
  // Chrome sets openerTabId on those, so the opener check alone doesn't save us.
  if (!(await wasActive(openerId))) return;

  const target = tab.pendingUrl || tab.url || '';

  // Never touch a tab the user opened themselves (Ctrl+T, bookmark, new-tab page).
  if (!/^https?:/i.test(target)) return;

  // Explicitly requested by the user (ctrl/middle-click, open-in-new-tab).
  // Checked before strict mode, because strict is about unsolicited tabs — it was
  // never meant to stop the user from opening a link.
  //
  // The intent travels page -> content script -> service worker -> session
  // storage while Chrome is already creating the tab, and the worker may have
  // been asleep when the message arrived, so it can land well after us. Poll for
  // a second rather than closing a tab the user asked for: a popunder closing a
  // second late is invisible, a wanted tab closing is not.
  let targetDomain = '';
  try { targetDomain = registrableDomain(new URL(target).hostname); } catch { /* about:blank */ }

  // A same-site tab whose query carries another site's address is a tabunder
  // relay (the copy that hijacks your original tab), not an episode you opened.
  const relay = (() => {
    try {
      for (const v of new URL(target).searchParams.values()) {
        const h = /^https?:\/\//i.test(v) ? new URL(v).hostname : '';
        if (h && registrableDomain(h) !== openerDomain) return true;
      }
    } catch { /* not a URL */ }
    return false;
  })();
  const sameSite = targetDomain && targetDomain === openerDomain && !relay;
  const allowed = allowDomains.includes(targetDomain);

  // Same-site and allowed tabs are left alone, so don't make them wait either.
  if (!strictMode && (sameSite || allowed)) return;

  // A domain we already closed a popup for, or a known ad network, is not a
  // link you ctrl-clicked: close it now instead of waiting out the intent poll.
  // That wait is what made popups visibly open and then close.
  const { popupCounts = {} } = await chrome.storage.local.get('popupCounts');
  const known = !!popupCounts[targetDomain] || AD_HOST_RE.test(targetDomain);
  if (!known) {
    for (let i = 0; i < 4; i++) {
      if (await claimIntent(target)) return;
      if (await userAskedRecently()) return;
      if (i < 3) await new Promise((r) => setTimeout(r, 120));
    }
  } else if (await claimIntent(target)) {
    return;
  }

  await markBlocked(tab.id);
  try {
    await chrome.tabs.remove(tab.id);
    // `why` is kept so a wrongly-closed tab can be traced to the rule that did it.
    await recordClosed({ url: target || 'about:blank', from: openerDomain, why, at: Date.now() });
    await bump(openerDomain, 'popups');
    await refreshBadge(openerId);
    await purge(target);
    await countOffender(targetDomain);
  } catch { /* tab already gone */ }
}

// The third popup from the same domain puts it on your blocklist by itself, so
// you never have to dig through the list for it. Never a guarded site, a player
// host or an allowed domain; undo it with × under "Never show again".
const AUTO_BLOCK_AT = 3;
const AD_HOST_RE = /(doubleclick|googlesyndication|adnxs|adsterra|exoclick|exosrv|exdynsrv|realsrv|juicyads|popads|popcash|propeller|propu\.sh|hilltopads|clickadu|admaven|ad-maven|mgid|revcontent|onclick|zeroredirect|trafficjunky|adcash|yllix|monetag|bidgear|galaksion|tsyndicate|trafficstars)/i;

// "This tab is an ad": block its site everywhere and close it. From the popup
// button or Alt+Shift+B. Refuses guarded sites and the safe list, so a slip of
// the shortcut can't block the anime site itself or Google.
async function blockTab(tabId) {
  let tab;
  try { tab = tabId == null ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0] : await chrome.tabs.get(tabId); } catch { return false; }
  let host;
  try { host = new URL(tab.url || tab.pendingUrl).hostname; } catch { return false; }
  const domain = cleanDomain(registrableDomain(host));
  const { blockDomains, allowDomains, sites } = await getState();
  if (!domain.includes('.') || hostMatchesList(host, [...sites, ...GLOBAL_EXCLUDES])) return false;
  if (!blockDomains.includes(domain)) {
    await chrome.storage.local.set({
      blockDomains: [...blockDomains, domain],
      allowDomains: allowDomains.filter((d) => cleanDomain(d) !== domain)
    });
  }
  await recordClosed({ url: tab.url, from: 'you', why: 'blocklist', at: Date.now() });
  try { await chrome.tabs.remove(tab.id); } catch { /* gone */ }
  return true;
}

chrome.commands?.onCommand.addListener((cmd) => {
  if (cmd === 'block-this-tab') blockTab(null);
});

// Link-tracking hosts whose blocking breaks links you click (mails, watch
// history), not ads.
const HOST_LIST_SKIP = new Set([
  'click.discord.com', 'click.email.microsoftemail.com', 'click.redditmail.com',
  'c.apple.com', 'video-stats.video.google.com'
]);
let hostListCache = null;

async function loadHostList() {
  if (hostListCache) return hostListCache;
  try {
    const text = await (await fetch(chrome.runtime.getURL('rules/hosts-pgl.txt'))).text();
    hostListCache = [...new Set(text.split(/\r?\n/).map((l) => l.trim().toLowerCase()))]
      .filter((h) => h && !h.startsWith('#') && h.includes('.') && !HOST_LIST_SKIP.has(h));
  } catch {
    hostListCache = [];
  }
  return hostListCache;
}

async function countOffender(domain) {
  if (!domain || !domain.includes('.')) return;
  const { popupCounts = {} } = await chrome.storage.local.get('popupCounts');
  popupCounts[domain] = (popupCounts[domain] || 0) + 1;
  await chrome.storage.local.set({ popupCounts });

  const { autoBlock, blockDomains, allowDomains, sites } = await getState();
  if (!autoBlock || popupCounts[domain] < AUTO_BLOCK_AT) return;
  if (blockDomains.includes(domain) || allowDomains.includes(domain)) return;
  if (hostMatchesList(domain, [...sites, ...PLAYER_HOSTS, ...GLOBAL_EXCLUDES])) return;
  await chrome.storage.local.set({ blockDomains: [...blockDomains, domain] });
}

// Tabs opened *by script* with no URL yet (window.open('') / 'about:blank', then
// navigated a tick later). Only these are eligible for the pre-commit backstop.
// A tab the user made with Ctrl+T starts on chrome://newtab and is never watched,
// so typing an address into it can no longer get the tab closed.
const WATCH_TTL = 5000;

async function watchNewTab(tab) {
  const initial = tab.pendingUrl || tab.url || '';
  if (initial && initial !== 'about:blank') return;   // has a URL, or is the new-tab page
  try {
    const { watchedTabs = {} } = await chrome.storage.session.get('watchedTabs');
    const now = Date.now();
    for (const [id, at] of Object.entries(watchedTabs)) {
      if (now - at > WATCH_TTL) delete watchedTabs[id];
    }
    watchedTabs[tab.id] = now;
    await chrome.storage.session.set({ watchedTabs });
  } catch { /* session storage unavailable */ }
}

async function claimWatchedTab(tabId) {
  try {
    const { watchedTabs = {} } = await chrome.storage.session.get('watchedTabs');
    const at = watchedTabs[tabId];
    if (at === undefined) return false;
    delete watchedTabs[tabId];
    await chrome.storage.session.set({ watchedTabs });
    return Date.now() - at <= WATCH_TTL;
  } catch {
    return false;
  }
}

async function forgetWatchedTab(tabId) {
  try {
    const { watchedTabs = {} } = await chrome.storage.session.get('watchedTabs');
    if (watchedTabs[tabId] === undefined) return;
    delete watchedTabs[tabId];
    await chrome.storage.session.set({ watchedTabs });
  } catch { /* session storage unavailable */ }
}

chrome.tabs.onCreated.addListener(async (tab) => {
  await watchNewTab(tab);
  await handleNewTab(tab);
});

// A tab opened from inside an embedded frame — on most sites the play button
// lives in a cross-origin player iframe. Our scripts only run in frames of
// guarded sites, so a click in there leaves no gesture or activity behind and
// the check above let the popunder live (seen on aniwatch.one, 30 Nov). Chrome
// itself names the tab and frame that opened it, and a link from another app
// never has a source frame, so that is proof enough the page did it.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
  if (!d.sourceFrameId) return;                       // top frame: onCreated has it
  if (!(await domainOfTab(d.sourceTabId))) return;    // not a guarded page
  let target = '';
  try { target = registrableDomain(new URL(d.url).hostname); } catch { /* about:blank */ }
  // A frame opening its own site (a comments widget's sign-in) is not an ad.
  try {
    const frame = await chrome.webNavigation.getFrame({ tabId: d.sourceTabId, frameId: d.sourceFrameId });
    if (target && registrableDomain(new URL(frame.url).hostname) === target) return;
  } catch { /* frame gone */ }
  await noteActivity(d.sourceTabId);
  try {
    const tab = await chrome.tabs.get(d.tabId);
    await handleNewTab({ ...tab, openerTabId: d.sourceTabId, pendingUrl: d.url });
  } catch { /* tab already gone */ }
});

// A popunder usually lands on a redirector, which then hops to the real payload.
// tabs.onCreated only sees the first URL, so watch the hops too: any navigation
// in a tab we already condemned gets closed and purged as well.
async function markBlocked(tabId) {
  try {
    const { blockedTabs = {} } = await chrome.storage.session.get('blockedTabs');
    blockedTabs[tabId] = Date.now();
    // drop entries older than a minute so this can't grow forever
    for (const [id, at] of Object.entries(blockedTabs)) {
      if (Date.now() - at > 60000) delete blockedTabs[id];
    }
    await chrome.storage.session.set({ blockedTabs });
  } catch { /* session storage unavailable */ }
}

async function wasBlocked(tabId) {
  try {
    const { blockedTabs = {} } = await chrome.storage.session.get('blockedTabs');
    const at = blockedTabs[tabId];
    // tab ids get recycled: an expired entry must not condemn a fresh tab
    return at !== undefined && Date.now() - at <= 60000;
  } catch {
    return false;
  }
}

chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  if (details.frameId !== 0) return;

  // hop inside a tab we already condemned
  if (await wasBlocked(details.tabId)) {
    await purge(details.url);
    try { await chrome.tabs.remove(details.tabId); } catch { /* gone */ }
    return;
  }

  // Catch a script-opened tab before it commits, so it never reaches history.
  // Strictly limited to the FIRST navigation of a tab that was created blank:
  // anything else is the user driving their own browser (omnibox, link click,
  // bookmark) and must never be touched.
  if (!(await claimWatchedTab(details.tabId))) return;

  try {
    const tab = await chrome.tabs.get(details.tabId);
    await handleNewTab({ ...tab, pendingUrl: details.url });
  } catch { /* tab vanished */ }
});

// A tab that finished loading is a real tab now, not a pending popunder.
chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId === 0) forgetWatchedTab(d.tabId);
});

// Removes a blocked URL from history. Opt-in: needs the optional "history"
// permission, which the popup asks for only when the user turns the toggle on.
async function purge(url) {
  if (!url || url === 'about:blank') return;
  const { purgeHistory } = await getState();
  if (!purgeHistory) return;
  if (!(await chrome.permissions.contains({ permissions: ['history'] }))) return;
  try {
    await chrome.history.deleteUrl({ url });
  } catch { /* not in history yet */ }
}

// window.open("...", "_blank") that ends up as a whole new window
chrome.windows.onCreated?.addListener(async (win) => {
  const { enabled } = await getState();
  if (!enabled || win.type !== 'popup') return;
  const tabs = await chrome.tabs.query({ windowId: win.id });
  for (const t of tabs) handleNewTab(t);
});

// ---------------------------------------------------------------- badge + messaging

async function refreshBadge(tabId) {
  const { updateReady } = await chrome.storage.local.get('updateReady');
  const domain = guardedTabs.get(tabId) || await domainOfTab(tabId);
  let total = 0;
  if (domain) {
    const { stats } = await getState();
    const s = stats[domain] || { ads: 0, popups: 0 };
    total = s.ads + s.popups;
  }
  // The block count wins; with nothing to count, a green arrow says an update
  // is waiting in the popup.
  const text = total ? String(total) : updateReady ? '↑' : '';
  chrome.action.setBadgeBackgroundColor({ tabId, color: total ? '#0d9488' : '#34c759' });
  chrome.action.setBadgeText({ tabId, text });
}

// ---------------------------------------------------------------- update check

const REPO_MANIFEST = 'https://raw.githubusercontent.com/eyeball18/antiview/main/manifest.json';
const UPDATE_ALARM = 'antiview-update-check';

const isNewer = (a, b) => {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

async function checkForUpdate() {
  try {
    const res = await fetch(REPO_MANIFEST, { cache: 'no-store' });
    const { version } = await res.json();
    const here = chrome.runtime.getManifest().version;
    await chrome.storage.local.set({ updateReady: isNewer(version, here) ? version : null });
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) refreshBadge(tab.id);
  } catch { /* offline — try again next time */ }
}

// Every 15 minutes: look on GitHub for a new version and, if one is waiting,
// let the helper download it into this folder. The folder watch below then
// restarts the extension, and the restart puts the helpers back into open tabs.
chrome.alarms?.onAlarm.addListener(async (a) => {
  if (a.name !== UPDATE_ALARM) return;
  await checkForUpdate();
  const { updateReady } = await chrome.storage.local.get('updateReady');
  if (updateReady) installUpdate();
});
chrome.alarms?.create(UPDATE_ALARM, { delayInMinutes: 1, periodInMinutes: 15 });

// While the helper copies files in, the folder watch below must not restart
// Antiview: a restart mid-copy cut the helper off and left old and new files
// mixed, and on Edge the extension then stopped opening until reloaded by hand.
const UPDATING_FOR = 3 * 60 * 1000;
async function updateInProgress() {
  const { updatingSince = 0 } = await chrome.storage.session.get('updatingSince').catch(() => ({}));
  return Date.now() - updatingSince < UPDATING_FOR;
}

async function installUpdate() {
  if (await updateInProgress()) return;
  await chrome.storage.session.set({ updatingSince: Date.now() }).catch(() => {});
  const done = () => chrome.storage.session.remove('updatingSince').catch(() => {});
  try {
    chrome.runtime.sendNativeMessage('com.antiview.updater', { cmd: 'update' }, (res) => {
      if (chrome.runtime.lastError || !res?.ok) { done(); return; }
      setTimeout(() => chrome.runtime.reload(), 300);
    });
  } catch { done(); /* helper not installed */ }
}

// Folder watch. Antiview is loaded unpacked, so its files are read from disk:
// when manifest.json on disk carries a newer version than the one running
// (an update was copied in, by the helper or by hand), restart onto it. No
// trip to chrome://extensions.
const LOCAL_ALARM = 'antiview-local-check';
async function checkLocalFiles() {
  try {
    if (await updateInProgress()) return;   // the helper restarts us when it is done
    const res = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const { version } = await res.json();
    if (isNewer(version, chrome.runtime.getManifest().version)) chrome.runtime.reload();
  } catch { /* mid-copy: the next check reads it whole */ }
}
chrome.alarms?.onAlarm.addListener((a) => {
  if (a.name !== LOCAL_ALARM) return;
  checkLocalFiles();
  ensureScripts();
});
chrome.alarms?.create(LOCAL_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });

// After a restart the scripts in already-open tabs are cut off from the
// extension: the popup guard keeps working, but its reports, the hide list
// and the player helpers go quiet until the page is reloaded. Put fresh
// copies in. Each script checks whether the copy before it is still alive.
async function reinjectOpenTabs() {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] }); } catch { return; }
  const { enabled, ytAds } = await getState();
  if (enabled && ytAds && YOUTUBE_READY) {
    for (const tab of tabs) {
      if (!/^https?:\/\/([^/]*\.)?youtube\.com\//.test(tab.url || '')) continue;
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/youtube-main.js'], world: 'MAIN' });
        await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['src/youtube.js'] });
      } catch { /* discarded tab */ }
    }
  }
  for (const tab of tabs) {
    if (!(await domainOfTab(tab.id))) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['src/popup-guard.js'],
        world: 'MAIN'
      });
      await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ['src/cleaner.js', 'src/player.js']
      });
    } catch { /* discarded tab, or a page we may not touch */ }
  }
}

// ---------------------------------------------------------------- YouTube Skip
// YouTube blocks the video when a script clicks its Skip button, but takes a
// real click (both tested 9 Dec 2026). An extension can only click for real
// through Chrome's debugger, so Antiview attaches for the moment of the click
// and lets go at once. Chrome shows "Antiview started debugging this browser"
// meanwhile.
const YT_SKIP_BUTTON = '.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button';
const ytSkipping = new Set();

const within = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))
]);

async function ytSkip(tabId) {
  if (ytSkipping.has(tabId)) return 'busy';
  ytSkipping.add(tabId);
  const target = { tabId };
  const send = (method, params) => within(chrome.debugger.sendCommand(target, method, params), 2000);
  try {
    await within(chrome.debugger.attach(target, '1.3'), 2000);
    // Chrome's bar can push the page about as it appears: let it settle, then
    // find the button where it is now
    await new Promise((r) => setTimeout(r, 250));
    const found = await send('Runtime.evaluate', {
      expression: `(() => {
        const player = document.getElementById('movie_player');
        if (!player || !player.classList.contains('ad-showing') && !player.classList.contains('ad-interrupting')) return null;
        const b = player.querySelector(${JSON.stringify(YT_SKIP_BUTTON)});
        if (!b || !b.offsetParent) return null;
        const r = b.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return hit && b.contains(hit) ? [x, y] : null;
      })()`,
      returnByValue: true
    });
    const xy = found?.result?.value;
    // gone already, or something over it: never click blind, as a click on
    // the ad itself opens the advertiser's site
    if (!Array.isArray(xy)) return 'gone';
    const [x, y] = xy;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    return 'clicked';
  } catch (e) {
    return `failed: ${String(e?.message || e).slice(0, 80)}`;
  } finally {
    // also when attaching timed out: it may still have gone through
    await chrome.debugger.detach(target).catch(() => {});
    ytSkipping.delete(tabId);
  }
}

chrome.tabs.onActivated.addListener(({ tabId }) => refreshBadge(tabId));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'antiview:blocked': {
        const host = sender.tab?.url ? new URL(sender.tab.url).hostname : null;
        // A trapped window.open is the loudest possible "this page is trying to
        // spawn a tab right now" signal, so it counts as activity.
        if (msg.kind === 'popup') await noteActivity(sender.tab?.id);
        if (host) {
          await bump(registrableDomain(host), msg.kind === 'popup' ? 'popups' : 'ads', msg.count || 1);
          if (sender.tab?.id !== undefined) await refreshBadge(sender.tab.id);
        }
        sendResponse({ ok: true });
        break;
      }
      case 'antiview:intent': {
        await recordIntent(msg.url);
        sendResponse({ ok: true });
        break;
      }
      case 'antiview:gesture': {
        const tabId = sender.tab?.id;
        // The content script only runs on guarded pages, so a message from it is
        // proof enough — no need to re-check, and no in-memory state involved.
        if (tabId !== undefined) {
          await setGesture(tabId);
          await noteActivity(tabId);
        }
        sendResponse({ ok: true });
        break;
      }
      // ---------------------------------------------------------- scout
      //
      // Answered for every page the scout runs on, so it is deliberately cheap
      // and says "none" as early as it can.
      case 'antiview:scout': {
        const tabId = sender.tab?.id;
        const host = String(msg.host || '').toLowerCase();

        const notice = tabId === undefined ? null : await takeNotice(tabId);
        if (notice) { sendResponse({ action: 'notice', notice }); break; }

        const { enabled, scout, sites, guardEverywhere, scoutDismissed } = await getState();
        if (!enabled || !scout || guardEverywhere) { sendResponse({ action: 'none' }); break; }
        if (isGuarded(host, sites)) { sendResponse({ action: 'none' }); break; }
        if (hostMatchesList(host, GLOBAL_EXCLUDES)) { sendResponse({ action: 'none' }); break; }
        if (hostMatchesList(host, scoutDismissed)) { sendResponse({ action: 'none' }); break; }

        sendResponse({ action: 'detect' });
        break;
      }

      // The page does look like a streaming site. Second check of the same state,
      // because the first answer was given seconds ago and the lists may have
      // changed since — the mirror guard in particular may have added this site.
      case 'antiview:scout-detected': {
        const host = String(msg.host || '').toLowerCase();
        const { enabled, scout, sites, scoutDismissed } = await getState();

        if (!enabled || !scout || isGuarded(host, sites) || hostMatchesList(host, scoutDismissed)) {
          sendResponse({ action: 'stop' });
          break;
        }
        sendResponse({ action: 'offer', mirrorOf: mirrorOf(host, sites) });
        break;
      }

      case 'antiview:guard-here': {
        const host = sender.tab?.url ? new URL(sender.tab.url).hostname : '';
        const added = await addSite(registrableDomain(host));
        if (added && msg.reload && sender.tab?.id !== undefined) {
          // Asked for explicitly, so a reload is expected — and it gets the
          // document_start scripts in, which is the difference between blocking
          // most things and blocking everything.
          try { await chrome.tabs.reload(sender.tab.id); } catch { /* gone */ }
        }
        sendResponse({ ok: added });
        break;
      }

      case 'antiview:scout-dismiss': {
        const host = sender.tab?.url ? new URL(sender.tab.url).hostname : '';
        const domain = registrableDomain(host);
        const { scoutDismissed } = await getState();
        if (domain && !scoutDismissed.includes(domain)) {
          await chrome.storage.local.set({ scoutDismissed: [...scoutDismissed, domain] });
        }
        sendResponse({ ok: true });
        break;
      }

      // ---------------------------------------------------------- element picker

      case 'antiview:hide-add': {
        const host = sender.tab?.url ? new URL(sender.tab.url).hostname : '';
        const domain = registrableDomain(host);
        if (!domain || !msg.selector) { sendResponse({ ok: false }); break; }

        const { userHides } = await getState();
        const list = userHides[domain] || [];
        if (!list.includes(msg.selector)) {
          userHides[domain] = [...list, msg.selector];
          await chrome.storage.local.set({ userHides });
        }
        sendResponse({ ok: true, count: userHides[domain].length });
        break;
      }

      case 'antiview:hide-remove': {
        const host = sender.tab?.url ? new URL(sender.tab.url).hostname : '';
        const domain = msg.domain || registrableDomain(host);
        const { userHides } = await getState();
        const list = userHides[domain] || [];
        const next = list.filter((s) => s !== msg.selector);
        if (next.length) userHides[domain] = next;
        else delete userHides[domain];
        await chrome.storage.local.set({ userHides });
        sendResponse({ ok: true, count: next.length });
        break;
      }

      // Sent by the popup. The picker is injected on demand rather than shipped
      // in every page — it is only ever wanted for a few seconds at a time.
      case 'antiview:start-picker': {
        const tabId = msg.tabId;
        if (tabId === undefined) { sendResponse({ ok: false }); break; }
        try {
          await chrome.scripting.executeScript({
            target: { tabId },
            files: ['src/picker.js']
          });
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: String(err?.message || err) });
        }
        break;
      }

      case 'antiview:picker-done':
        sendResponse({ ok: true });
        break;

      // "Never show me this again", from the recently-closed list or by hand.
      case 'antiview:block-domain': {
        const domain = cleanDomain(msg.domain || '');
        if (!domain.includes('.')) { sendResponse({ ok: false }); break; }
        const { blockDomains, allowDomains } = await getState();
        if (!blockDomains.includes(domain)) {
          await chrome.storage.local.set({
            blockDomains: [...blockDomains, domain],
            // A domain cannot be both allowed and blocked; the newer answer wins.
            allowDomains: allowDomains.filter((d) => cleanDomain(d) !== domain)
          });
        }
        sendResponse({ ok: true, domain });
        break;
      }

      case 'antiview:pause': {
        await pauseSite(cleanDomain(msg.domain || ''), msg.minutes || 0);
        sendResponse({ ok: true });
        break;
      }

      case 'antiview:block-tab': {
        sendResponse({ ok: await blockTab(msg.tabId) });
        break;
      }

      case 'antiview:unblock-domain': {
        const domain = cleanDomain(msg.domain || '');
        const { blockDomains } = await getState();
        await chrome.storage.local.set({
          blockDomains: blockDomains.filter((d) => cleanDomain(d) !== domain)
        });
        sendResponse({ ok: true });
        break;
      }

      // One-click update: the helper in updater/ downloads and copies the new
      // files, then a reload picks them up. Done here rather than in the popup,
      // which closes the moment you click anywhere else.
      case 'antiview:self-update': {
        const done = () => chrome.storage.session.remove('updatingSince').catch(() => {});
        chrome.storage.session.set({ updatingSince: Date.now() }).catch(() => {}).then(() => {
          chrome.runtime.sendNativeMessage('com.antiview.updater', { cmd: 'update' }, (res) => {
            const err = chrome.runtime.lastError;
            if (err) { done(); sendResponse({ ok: false, setup: true, error: err.message }); return; }
            sendResponse(res || { ok: false, error: 'no reply' });
            if (res?.ok) setTimeout(() => chrome.runtime.reload(), 300);
            else done();
          });
        });
        return true;
      }

      case 'antiview:recent': {
        const { recentlyClosed = [] } = await chrome.storage.session.get('recentlyClosed');
        sendResponse({ recent: recentlyClosed });
        break;
      }
      case 'antiview:resync':
        await syncContentScripts();
        sendResponse({ ok: true });
        break;
      case 'antiview:yt-skip': {
        const { enabled, ytAds } = await getState();
        const tabId = sender.tab?.id;
        const ok = YOUTUBE_READY && enabled && ytAds && sender.frameId === 0 && tabId != null &&
          /^https:\/\/(www\.)?youtube\.com\//.test(sender.tab?.url || '');
        sendResponse({ result: ok ? await ytSkip(tabId) : 'off' });
        break;
      }
      default:
        sendResponse({ ok: false });
    }
  })();
  return true;   // async response
});
