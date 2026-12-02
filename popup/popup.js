import { registrableDomain, hostMatchesList, GLOBAL_EXCLUDES } from '../src/shared.js';

const $ = (id) => document.getElementById(id);

let state = null;
let currentTabId = null;
let currentHost = '';
let currentDomain = '';
let currentUrl = '';

async function load() {
  state = await chrome.storage.local.get(null);
  state.sites = state.sites || [];
  state.stats = state.stats || {};
  state.userHides = state.userHides || {};
  state.blockDomains = state.blockDomains || [];

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTabId = tab?.id ?? null;
  try {
    currentUrl = tab.url;
    currentHost = new URL(tab.url).hostname;
    currentDomain = registrableDomain(currentHost);
  } catch {
    currentHost = '';
    currentDomain = '';
  }
  render();
  renderContinue();
  renderFavs();
}

const inList = (list) => hostMatchesList(currentHost, list);

$('pauseSite').addEventListener('click', async () => {
  const until = (state.pausedSites || {})[currentDomain] || 0;
  const minutes = until > Date.now() ? 0 : 5;
  await chrome.runtime.sendMessage({ type: 'antiview:pause', domain: currentDomain, minutes });
  state.pausedSites = (await chrome.storage.local.get('pausedSites')).pausedSites || {};
  render();
  if (currentTabId !== null) chrome.tabs.reload(currentTabId);
});

$('blockTab').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'antiview:block-tab', tabId: currentTabId });
  window.close();
});

function isGuarded() {
  if (state.guardEverywhere) return !inList(GLOBAL_EXCLUDES);
  return inList(state.sites);
}

async function save(patch) {
  Object.assign(state, patch);
  await chrome.storage.local.set(patch);
  render();
}

// ------------------------------------------------------------------ rendering

function renderHero() {
  $('host').textContent = currentHost || 'no page';

  const guarded = isGuarded();
  const excluded = state.guardEverywhere && inList(GLOBAL_EXCLUDES);
  $('siteState').textContent = excluded
    ? 'Safe list — skipped'
    : guarded ? 'Protected' : 'Not protected';
  $('siteState').classList.toggle('on', guarded && !excluded);

  const btn = $('toggleSite');
  const listed = inList(state.sites);
  $('toggleSiteText').textContent = listed ? 'Stop guarding' : 'Guard this site';
  btn.classList.toggle('off', listed);
  btn.disabled = !currentDomain;
  // "Guard everywhere" already covers every site, so there is nothing to add.
  btn.hidden = state.guardEverywhere;

  // Pause: for a login or download popup the site really needs.
  const until = (state.pausedSites || {})[currentDomain] || 0;
  const pausedNow = until > Date.now();
  const pb = $('pauseSite');
  pb.hidden = !currentDomain || (!guarded && !pausedNow) || state.guardEverywhere;
  $('pauseSiteText').textContent = pausedNow
    ? `Resume · ${Math.ceil((until - Date.now()) / 60000)} min`
    : 'Pause 5 min';
  if (pausedNow) $('siteState').textContent = 'Paused';

  // On an ad tab that got through: one tap blocks it and closes it.
  $('blockTab').hidden = !currentDomain || guarded || listed ||
    inList(GLOBAL_EXCLUDES) || !/^https?:/.test(currentUrl || '');

  // One big main button, the rest small below it. Not protected: Guard is the
  // main one. Protected (or guarding everywhere): Hide element is.
  const guardFirst = !guarded && !state.guardEverywhere;
  const main = guardFirst ? btn : $('pick');
  const row = guardFirst ? [$('pick'), $('blockTab')] : [pb, btn];
  const spare = [btn, $('pick'), pb, $('blockTab')].filter((b) => b !== main && !row.includes(b));
  $('heroMain').replaceChildren(main);
  $('heroRow').replaceChildren(...row);
  $('heroSpare').replaceChildren(...spare);
  $('heroRow').hidden = row.every((b) => b.hidden);

  const s = state.stats[currentDomain] || { ads: 0, popups: 0 };
  $('adCount').textContent = s.ads;
  $('popCount').textContent = s.popups;

  $('pick').disabled = !currentDomain;
  // Saved rules are applied by the cleaner, which only runs on guarded sites —
  // so picking on an unguarded site has to add it, or the rule would do nothing
  // on the next visit. Say so rather than doing it silently.
  $('pickHint').textContent = !currentDomain
    ? 'Open a page first.'
    : guarded
      ? 'Click an ad on the page to hide it for good.'
      : !$('blockTab').hidden
        ? 'Block & close: never open this site again.'
        : `Hide element also guards ${currentDomain}.`;
}

function removeButton(title, onClick) {
  const b = document.createElement('button');
  b.className = 'rm';
  b.textContent = '×';
  b.title = title;
  b.addEventListener('click', onClick);
  return b;
}

function renderHides() {
  const hides = state.userHides[currentDomain] || [];
  $('hideCount').textContent = hides.length ? `· ${hides.length}` : '';

  const list = $('hideList');
  list.innerHTML = '';

  if (!hides.length) {
    list.innerHTML = '<li class="empty">nothing hidden on this site</li>';
    return;
  }

  for (const selector of hides) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'sel';
    label.textContent = selector;
    label.title = selector;
    li.append(label, removeButton('Show this again', async () => {
      await chrome.runtime.sendMessage({
        type: 'antiview:hide-remove',
        domain: currentDomain,
        selector
      });
      state.userHides = (await chrome.storage.local.get('userHides')).userHides || {};
      renderHides();
    }));
    list.append(li);
  }
}

function renderBlocked() {
  const blocked = state.blockDomains;
  $('blockCount').textContent = blocked.length ? `· ${blocked.length}` : '';

  const list = $('blockList');
  list.innerHTML = '';

  if (!blocked.length) {
    list.innerHTML = '<li class="empty">nothing blocked yet</li>';
    return;
  }

  for (const domain of [...blocked].sort()) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'sel';
    label.textContent = domain;
    label.title = domain;
    li.append(label, removeButton('Allow this again', async () => {
      await chrome.runtime.sendMessage({ type: 'antiview:unblock-domain', domain });
      state.blockDomains = (await chrome.storage.local.get('blockDomains')).blockDomains || [];
      renderBlocked();
    }));
    list.append(li);
  }
}

function renderSites() {
  $('siteCount').textContent = state.sites.length ? `· ${state.sites.length}` : '';

  const list = $('siteList');
  list.innerHTML = '';

  if (!state.sites.length) {
    list.innerHTML = '<li class="empty">no sites</li>';
    return;
  }

  for (const site of [...state.sites].sort()) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = site;
    li.append(label, removeButton('Remove', () =>
      save({ sites: state.sites.filter((x) => x !== site) })
    ));
    list.append(li);
  }
}

function render() {
  $('enabled').checked = state.enabled !== false;
  $('strict').checked = !!state.strictMode;
  $('everywhere').checked = !!state.guardEverywhere;
  $('purge').checked = !!state.purgeHistory;
  $('autoMirror').checked = state.autoMirror !== false;
  $('scout').checked = state.scout !== false;
  $('smoothPages').checked = state.smoothPages !== false;
  $('ytAds').checked = state.ytAds !== false;

  renderHero();
  renderHides();
  renderBlocked();
  renderSites();
}

// ------------------------------------------------------------------ panes

for (const tab of document.querySelectorAll('.seg button')) {
  tab.addEventListener('click', () => {
    for (const other of document.querySelectorAll('.seg button')) {
      other.classList.toggle('on', other === tab);
    }
    for (const pane of document.querySelectorAll('.pane')) {
      pane.classList.toggle('on', pane.id === `pane-${tab.dataset.pane}`);
    }
  });
}

// ------------------------------------------------------------------ toggles

$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
$('strict').addEventListener('change', (e) => save({ strictMode: e.target.checked }));
$('autoMirror').addEventListener('change', (e) => save({ autoMirror: e.target.checked }));
$('smoothPages').addEventListener('change', (e) => save({ smoothPages: e.target.checked }));
$('scout').addEventListener('change', (e) => save({ scout: e.target.checked }));
$('ytAds').addEventListener('change', (e) => save({ ytAds: e.target.checked }));

$('purge').addEventListener('change', async (e) => {
  if (!e.target.checked) {
    await save({ purgeHistory: false });
    return;
  }
  // must be requested straight from the click, or Chrome rejects the prompt
  let granted = false;
  try {
    granted = await chrome.permissions.request({ permissions: ['history'] });
  } catch {
    // e.g. the manifest in this loaded copy predates optional_permissions
    const el = $('diag');
    el.textContent = 'history permission unavailable — reload the extension';
    el.className = 'diag bad';
  }
  if (!granted) {
    e.target.checked = false;
    return;
  }
  await save({ purgeHistory: true });
});

$('everywhere').addEventListener('change', async (e) => {
  await save({ guardEverywhere: e.target.checked });
  if (currentTabId !== null) chrome.tabs.reload(currentTabId);
});

$('toggleSite').addEventListener('click', async () => {
  if (!currentDomain) return;
  const sites = inList(state.sites)
    ? state.sites.filter((s) => !hostMatchesList(currentHost, [s]))
    : [...state.sites, currentDomain];
  await save({ sites });
  if (currentTabId !== null) chrome.tabs.reload(currentTabId);
});

$('addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = $('addInput').value.trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/^\*\./, '').replace(/\/.*$/, '');
  $('addInput').value = '';
  if (!value.includes('.') || state.sites.includes(value)) return;
  save({ sites: [...state.sites, value] });
});

$('blockForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const value = $('blockInput').value;
  $('blockInput').value = '';
  if (!value.trim()) return;
  const res = await chrome.runtime.sendMessage({ type: 'antiview:block-domain', domain: value });
  if (!res?.ok) return;
  state.blockDomains = (await chrome.storage.local.get('blockDomains')).blockDomains || [];
  renderBlocked();
});

$('reset').addEventListener('click', () => save({ stats: {}, statsDaily: {} }));

$('openStats').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('stats/stats.html') });
});

// ------------------------------------------------------------------ backup

// What a backup carries. Counters and per-episode resume points stay behind:
// they belong to the browser they were collected in.
const LIST_KEYS = ['sites', 'blockDomains', 'allowDomains', 'scoutDismissed'];
const FLAG_KEYS = ['strictMode', 'guardEverywhere', 'autoMirror', 'scout', 'smoothPages', 'ytAds'];

$('exportBtn').addEventListener('click', async () => {
  const all = await chrome.storage.local.get([...LIST_KEYS, ...FLAG_KEYS, 'userHides', 'player', 'skipByShow']);
  const data = { antiview: 1, version: chrome.runtime.getManifest().version, ...all };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `antiview-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  $('backupHint').textContent = 'Saved to your Downloads folder.';
});

$('importBtn').addEventListener('click', () => $('importFile').click());

$('importFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data?.antiview !== 1) throw new Error('not an Antiview backup');
    const patch = mergeBackup(await chrome.storage.local.get(null), data);
    await chrome.storage.local.set(patch);
    Object.assign(state, patch);
    render();
    $('backupHint').textContent = 'Imported. Reload open anime tabs to apply everywhere.';
  } catch (err) {
    $('backupHint').textContent = `Import failed: ${err.message}`;
  }
});

// Lists are merged, never replaced, so importing on a browser that already has
// its own additions loses nothing. Switches and player settings take the file's.
function mergeBackup(current, data) {
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const patch = {};
  for (const k of LIST_KEYS) {
    if (data[k] === undefined) continue;
    patch[k] = [...new Set([...strings(current[k]), ...strings(data[k])])];
  }
  for (const k of FLAG_KEYS) if (typeof data[k] === 'boolean') patch[k] = data[k];

  if (data.userHides && typeof data.userHides === 'object') {
    const hides = { ...(current.userHides || {}) };
    for (const [domain, sels] of Object.entries(data.userHides)) {
      hides[domain] = [...new Set([...strings(hides[domain]), ...strings(sels)])];
    }
    patch.userHides = hides;
  }
  if (data.player && typeof data.player === 'object') patch.player = { ...(current.player || {}), ...data.player };
  if (data.skipByShow && typeof data.skipByShow === 'object') {
    patch.skipByShow = { ...(current.skipByShow || {}), ...data.skipByShow };
  }
  return patch;
}

// ------------------------------------------------------------------ picker

$('pick').addEventListener('click', async () => {
  if (!currentDomain || currentTabId === null) return;

  // The rule is only re-applied on guarded sites, so guarding comes first.
  if (!isGuarded() && !state.guardEverywhere) {
    await save({ sites: [...state.sites, currentDomain] });
  }

  await chrome.runtime.sendMessage({ type: 'antiview:start-picker', tabId: currentTabId });
  // The popup has to go: the picker needs the pointer on the page.
  window.close();
});

// ------------------------------------------------------------------ player options

const PLAYER_DEFAULTS = {
  hotkeys: true,
  rememberPosition: true,
  rememberVolume: true,
  skipSeconds: 85,
  seekStep: 5,
  blockPauseOnBlur: true,
  autoDub: false,
  autoNext: false,
  autoNextDelay: 6,
  autoSkip: false
};

const PLAYER_FIELDS = {
  pfHotkeys: 'hotkeys',
  pfResume: 'rememberPosition',
  pfVolume: 'rememberVolume',
  pfBlur: 'blockPauseOnBlur',
  pfAutoDub: 'autoDub',
  pfAutoNext: 'autoNext',
  pfAutoSkip: 'autoSkip'
};

async function savePlayer(patch) {
  const { player = {} } = await chrome.storage.local.get('player');
  const next = { ...PLAYER_DEFAULTS, ...player, ...patch };
  await chrome.storage.local.set({ player: next });
  return next;
}

(async () => {
  const { player = {} } = await chrome.storage.local.get('player');
  const cfg = { ...PLAYER_DEFAULTS, ...player };

  for (const [id, key] of Object.entries(PLAYER_FIELDS)) {
    const el = $(id);
    el.checked = !!cfg[key];
    el.addEventListener('change', (e) => savePlayer({ [key]: e.target.checked }));
  }

  const skip = $('pfSkip');
  skip.value = cfg.skipSeconds;
  skip.addEventListener('change', () => {
    const n = Math.max(5, Math.min(300, Number(skip.value) || PLAYER_DEFAULTS.skipSeconds));
    skip.value = n;
    savePlayer({ skipSeconds: n });
  });
})();

// Proves whether the network layer is actually live in this browser session.
// If the ruleset count is 0, the extension needs a reload on chrome://extensions.
(async () => {
  const el = $('diag');
  try {
    const sets = await chrome.declarativeNetRequest.getEnabledRulesets();
    const active = sets.includes('adnets');
    // No getMatchedRules here: it makes the browser itself list every request
    // blocked this session, thousands after a long evening of ad-heavy sites,
    // and opening the popup twice could freeze all of Edge while it did.
    if (active) {
      el.textContent = 'network rules live';
      el.className = 'diag good';
    } else {
      el.textContent = 'network rules NOT loaded — reload on chrome://extensions';
      el.className = 'diag bad';
    }
  } catch {
    el.textContent = 'could not read ruleset state';
    el.className = 'diag bad';
  }
})();

// Newest popup that isn't blocked yet, one tap away on the main screen — no
// switching to Lists and scrolling for it.
function showLastPopup(recent) {
  const box = $('lastPop');
  const item = recent.find((r) => {
    if (r.why === 'blocklist') return false;
    try {
      const d = registrableDomain(new URL(r.url).hostname);
      return d && !hostMatchesBlocked(d);
    } catch { return false; }
  });
  if (!item) { box.hidden = true; return; }
  const site = registrableDomain(new URL(item.url).hostname);
  $('lastPopHost').textContent = site;
  box.hidden = false;
  const btn = $('lastPopBlock');
  btn.disabled = false;
  btn.textContent = 'Never show again';
  btn.onclick = async () => {
    const res = await chrome.runtime.sendMessage({ type: 'antiview:block-domain', domain: site });
    if (!res?.ok) return;
    btn.textContent = '✓ Blocked';
    btn.disabled = true;
    state.blockDomains = (await chrome.storage.local.get('blockDomains')).blockDomains || [];
    renderBlocked();
  };
}

function hostMatchesBlocked(d) {
  return (state.blockDomains || []).some((b) => d === b || d.endsWith('.' + b));
}

chrome.runtime.sendMessage({ type: 'antiview:recent' }, (res) => {
  const list = $('recentList');
  if (!res?.recent?.length) return;
  list.innerHTML = '';
  showLastPopup(res.recent);

  for (const item of res.recent) {
    const li = document.createElement('li');

    let label = item.url;
    let site = '';
    try {
      const host = new URL(item.url).hostname;
      label = host || item.url;
      // Block the site, not the throwaway subdomain it used this time — these
      // vendors rotate `a1.`, `go2.` and so on every single pop.
      site = registrableDomain(host);
    } catch { /* about:blank */ }

    const name = document.createElement('span');
    name.textContent = label;
    // Which rule closed it — the only way to tell a real popunder from a tab
    // that got blamed on the wrong page.
    if (item.from) name.title = `blamed on ${item.from} (${item.why || 'opener'})`;

    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = new Date(item.at).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });

    // Escape hatch: if something you actually wanted got closed, reopen it here.
    const open = document.createElement('button');
    open.className = 'rm';
    open.textContent = '↗';
    open.title = 'Reopen this tab';
    open.addEventListener('click', () => {
      if (!/^https?:/i.test(item.url)) return;
      chrome.tabs.create({ url: item.url });
    });

    // The whole point of this list: see what showed up, and kill it for good.
    const block = document.createElement('button');
    block.className = 'rm';
    block.textContent = '⊘';
    block.title = site ? `Never show ${site} again` : 'Nothing to block';
    block.disabled = !site;
    block.addEventListener('click', async () => {
      const res = await chrome.runtime.sendMessage({
        type: 'antiview:block-domain',
        domain: site
      });
      if (!res?.ok) return;
      block.textContent = '✓';
      block.disabled = true;
      block.title = `${res.domain} is blocked everywhere now`;
      state.blockDomains = (await chrome.storage.local.get('blockDomains')).blockDomains || [];
      renderBlocked();
    });

    li.append(name, time, block, open);
    list.append(li);
  }
});

// ------------------------------------------------------------------ updates

// Compares this copy's version with the one on GitHub. An extension can't
// replace its own files, so the Update button asks the helper that update.cmd
// installs (updater/) to do it, then the worker reloads the extension.
const REPO_MANIFEST = 'https://raw.githubusercontent.com/eyeball18/antiview/main/manifest.json';

const newer = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
};

(async () => {
  const here = chrome.runtime.getManifest().version;
  try {
    const res = await fetch(REPO_MANIFEST, { cache: 'no-store' });
    const { version } = await res.json();
    if (!newer(version, here)) return;
    $('updateTitle').textContent = `Update available · ${here} → ${version}`;
    $('update').hidden = false;
  } catch { /* offline, or GitHub unreachable — say nothing */ }
})();

$('updateBtn').addEventListener('click', async () => {
  const btn = $('updateBtn');
  btn.disabled = true;
  btn.textContent = 'Updating…';
  $('updateBody').textContent = 'Downloading from GitHub…';

  const res = await chrome.runtime.sendMessage({ type: 'antiview:self-update' });

  if (res?.ok) {
    // the worker reloads the extension a moment from now, which closes this popup
    $('updateBody').textContent = `Updated to ${res.to}. Restarting…`;
    return;
  }
  btn.disabled = false;
  btn.textContent = 'Retry';
  // "not found" / "forbidden" mean the helper isn't set up for this browser;
  // anything else is a real failure, so show what it was.
  const needsSetup = res?.setup && /not found|forbidden/i.test(res.error || '');
  $('updateBody').textContent = needsSetup
    ? 'One-time setup: double-click update.cmd in the Antiview folder. After that, updates install by themselves.'
    : `Update failed: ${res?.error || 'unknown error'}`;
});

load();

// ------------------------------------------------------------------ watch

const fmtTime = (s) => {
  s = Math.floor(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};

// Opens the last episode you watched; the player's own resume then seeks to
// the saved time, so this needs nothing but the page URL.
// Page title -> show name and episode.
//   "Watch Frieren Episode 4 English Sub - HiAnime"      -> Frieren, 4
//   "Aniwave - Black Clover Season 2 — Episode 2: The…"  -> Black Clover Season 2, 2
export function cleanTitle(raw, host) {
  const brand = (host.split('.')[0] || '').toLowerCase();
  const letters = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  // drop the site's own name from the " - " / " | " / " — " parts
  const parts = (raw || '').split(/\s+[-|–—]\s+/).filter((p) => {
    const l = letters(p);
    const isBrand = brand && ((l.length >= 4 && brand.startsWith(l)) || (l.startsWith(brand) && l.length <= brand.length + 4));
    return l.length > 2 && !isBrand;
  });
  let text = parts.join(' - ')
    .replace(/^watch\s+/i, '')
    .replace(/\s+(english\s+)?(sub(bed)?|dub(bed)?)(\s+online)?(\s+free)?$/i, '')
    .replace(/\s+online(\s+free)?$/i, '')
    .trim();
  let ep = '';
  const m = text.match(/\b(?:episode|ep\.?)\s*(\d+(?:\.\d+)?)\b/i);
  if (m) {
    ep = m[1];
    const before = text.slice(0, m.index).replace(/[\s\-–—:|,]+$/, '').trim();
    if (before) text = before;
  }
  return { name: text || host, ep };
}

// Big general video sites: not episodes. Same list as NOT_SHOWS in src/player.js.
const NOT_SHOWS = ['youtube.com', 'youtu.be', 'twitch.tv', 'kick.com', 'vimeo.com', 'tiktok.com',
  'facebook.com', 'instagram.com', 'x.com', 'twitter.com', 'reddit.com', 'dailymotion.com',
  'spotify.com', 'soundcloud.com', 'roblox.com', 'discord.com'];
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
const notAShow = (host) => !host || NOT_SHOWS.some((d) => host === d || host.endsWith('.' + d));

// Show name from the address, for positions saved before titles were kept:
//   /watch/black-clover-2nd-season-82769/ep-2 -> Black Clover 2nd Season, 2
export function titleFromUrl(url) {
  let path = [];
  try { path = new URL(url).pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { return { name: '', ep: '' }; }
  let ep = '';
  const slugs = [];
  for (const seg of path) {
    const e = seg.match(/^(?:ep|episode)[-_]?(\d+)$/i);
    if (e) { ep = e[1]; continue; }
    if (/^(watch|anime|series|stream|v|play|tv)$/i.test(seg) || !/[a-z]{3}/i.test(seg)) continue;
    if (/\d/.test(seg) && !/[-_]/.test(seg)) continue;   // a random id like a8f3k2, not a name
    slugs.push(seg);
  }
  let slug = slugs.sort((a, b) => b.length - a.length)[0] || '';
  const inSlug = slug.match(/[-_](?:ep|episode)[-_]?(\d+)$/i);
  if (inSlug) { ep = ep || inSlug[1]; slug = slug.slice(0, inSlug.index); }
  slug = slug.replace(/\.\w+$/, '').replace(/[-_]\d{3,}$/, '');   // site's id, e.g. -82769
  const name = slug.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  return { name, ep };
}

// Your last few shows, newest first: one row per show, its latest episode.
async function renderContinue() {
  const all = await chrome.storage.local.get(null);
  const entries = Array.isArray(all.watchHistory) ? [...all.watchHistory] : [];
  if (all.lastWatched?.url && !entries.some((e) => e.url === all.lastWatched.url)) entries.push(all.lastWatched);
  // older saved positions on guarded sites, so shows from before this list exist come back
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith('pos:') || !v || v.t < 60) continue;
    const url = k.slice(4);
    if (entries.some((e) => e.url === url) || !hostMatchesList(hostOf(url), state.sites || [])) continue;
    entries.push({ url, title: '', t: v.t, dur: 0, at: v.at || 0 });
  }
  const shows = new Map();
  for (const e of entries.sort((a, b) => (b.at || 0) - (a.at || 0))) {
    const host = hostOf(e.url);
    if (notAShow(host) || (e.dur && e.dur < 300)) continue;
    let { name, ep } = cleanTitle(e.title, host);
    if (!e.title) ({ name, ep } = titleFromUrl(e.url));
    if (!name || name === host) { const u = titleFromUrl(e.url); name = u.name || host; ep = ep || u.ep; }
    const key = `${host}|${name.toLowerCase()}`;
    if (!shows.has(key)) shows.set(key, { ...e, host, name, ep });
    if (shows.size >= 3) break;
  }
  const list = $('cwList');
  list.replaceChildren();
  for (const s of shows.values()) {
    const row = $('cwRow').content.firstElementChild.cloneNode(true);
    row.querySelector('.cw-title').textContent = s.name;
    row.title = s.title || s.url;
    row.querySelector('.cw-meta').textContent = [s.ep && `Episode ${s.ep}`, s.host].filter(Boolean).join(' · ');
    row.querySelector('.cw-time').textContent = s.dur ? `${fmtTime(s.t)} / ${fmtTime(s.dur)}` : fmtTime(s.t);
    if (s.dur) row.querySelector('.cw-fill').style.width = `${Math.min(100, (s.t / s.dur) * 100)}%`;
    else row.querySelector('.cw-bar').style.visibility = 'hidden';
    row.addEventListener('click', () => { chrome.tabs.create({ url: s.url }); window.close(); });
    list.append(row);
  }
  $('cwBlock').hidden = !shows.size;
}

async function renderFavs() {
  const { favSites = [] } = await chrome.storage.local.get('favSites');
  const list = $('favList');
  list.innerHTML = '';
  for (const f of favSites) {
    const chip = document.createElement('span');
    chip.className = 'fav';
    const go = document.createElement('button');
    go.className = 'fav-go';
    const img = document.createElement('img');
    // the browser's own favicon cache: no request leaves the machine
    img.src = chrome.runtime.getURL(`/_favicon/?pageUrl=${encodeURIComponent(f.url)}&size=32`);
    img.alt = '';
    go.append(img, document.createTextNode(f.host.replace(/^www\./, '')));
    go.title = `Open ${f.host}`;
    go.addEventListener('click', () => { chrome.tabs.create({ url: f.url }); window.close(); });
    const rm = document.createElement('button');
    rm.className = 'fav-rm';
    rm.textContent = '×';
    rm.title = 'Remove';
    rm.addEventListener('click', async () => {
      await chrome.storage.local.set({ favSites: favSites.filter((x) => x.host !== f.host) });
      renderFavs();
    });
    chip.append(go, rm);
    list.append(chip);
  }
  const saved = favSites.some((f) => f.host === currentHost);
  const add = $('favAdd');
  add.hidden = !currentHost || saved || !/^https?:/.test(currentUrl);
  renderSuggest(favSites);
}

// Sites tested with Antiview (ads, popups, player tools). Shown until saved.
// Opening one guards it first, so the very first visit is already protected.
const SUGGESTED = ['aniwatch.one', 'aniwatch.co.at', 'aniwaves.tv', 'aniflix.uno'];

function renderSuggest(favSites) {
  const have = (h) => favSites.some((f) => f.host.replace(/^www\./, '') === h);
  const list = $('suggestList');
  list.innerHTML = '';
  for (const host of SUGGESTED.filter((h) => !have(h))) {
    const go = document.createElement('button');
    go.className = 'suggest-go';
    go.textContent = host;
    go.title = `Guard and open ${host}`;
    go.addEventListener('click', async () => {
      if (!hostMatchesList(host, state.sites)) await save({ sites: [...state.sites, host] });
      chrome.tabs.create({ url: `https://${host}/` });
      window.close();
    });
    list.append(go);
  }
  $('suggest').hidden = !list.childElementCount;
  // nothing saved, nothing to save, nothing to try: no empty "Your sites"
  const empty = !favSites.length && $('favAdd').hidden && $('suggest').hidden;
  $('sitesLabel').hidden = $('sitesBlock').hidden = empty;
}

$('favAdd').addEventListener('click', async () => {
  const { favSites = [] } = await chrome.storage.local.get('favSites');
  if (!favSites.some((f) => f.host === currentHost)) {
    favSites.push({ host: currentHost, url: new URL(currentUrl).origin + '/' });
    await chrome.storage.local.set({ favSites });
  }
  renderFavs();
});

