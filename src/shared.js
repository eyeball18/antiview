// Shared helpers for the service worker and the popup UI.

export const DEFAULT_SITES = [
  // hianime / zoro / aniwatch family — these rotate TLDs constantly
  'hianime.to', 'hianime.nz', 'hianime.sx', 'hianime.pe', 'hianime.bz',
  'hianime.gs', 'hianime.is', 'hianime.cx', 'hianime.mn',
  'hianimes.se', 'hianimez.to', 'hianimez.is', 'hianimeqq.to',
  'aniwatchtv.to', 'aniwatch.to', 'aniwatch.cx', 'kaido.to', 'zoro.to',
  // 9anime / aniwave family
  '9animetv.to', '9anime.to', '9anime.pe', 'aniwave.to', 'aniwave.se',
  'anix.to', 'anix.ac', 'animesuge.to', 'animesuge.bz',
  // gogoanime family
  'gogoanime.by', 'gogoanimes.fi', 'gogoanime3.co', 'gogoanime.org.vc',
  'anitaku.to', 'anitaku.pe', 'anitaku.bz',
  // others
  'animepahe.ru', 'animepahe.com', 'animepahe.org',
  'kickassanime.mx', 'kickassanime.am', 'animeheaven.me',
  'yugenanime.tv', 'yugenanime.sx', 'allanime.to', 'allmanga.to',
  'animekai.to', 'animekai.bz', 'animeowl.me', 'animeowl.live',
  'miruro.tv', 'miruro.online', 'animegg.org', 'animedao.to',
  'putlocker.pe', 'sflix.to', 'aniplay.lol', 'anicrush.to',
  'tioanime.com', 'animeflv.net', 'animeblkom.net', 'otakustv.com',
  'animeunity.so', 'animeworld.so', 'voiranime.com', 'franime.fr',
  'animeflix.app', 'animeflix.live', 'animeflix.gg', 'animeflix.mobi',
  'aniworld.to', 'animesail.com', 'animeonsen.xyz', 'animenosub.to',
  'hahomav.com', 'animefire.plus', 'goyabu.to', 'betteranime.net',
  'anroll.net', 'animesonlinecc.to', 'animesorion.tv',
  'aniwatch.bz', 'watchanimeworld.in', 'animez.org'
];

// Embed/player hosts. Anime and movie sites almost always load the actual <video>
// inside a cross-origin iframe from one of these, so the guard and the player
// enhancements must run there too — otherwise hotkeys never reach the video and
// the ads inside the player frame go untouched.
export const PLAYER_HOSTS = [
  'megacloud.tv', 'megacloud.blog', 'rapid-cloud.co', 'rabbitstream.net',
  'megaplay.buzz', 'vidsrc.to', 'vidsrc.me', 'vidsrc.xyz', 'vidsrc.net',
  'vidlink.pro', 'vidbinge.dev', 'embed.su', 'multiembed.mov',
  'filemoon.sx', 'filemoon.to', 'moonplayer.top', 'streamtape.com',
  'streamwish.to', 'streamwish.com', 'awish.pro', 'dhcplay.com',
  'dood.to', 'dood.li', 'doodstream.com', 'd000d.com', 'vide0.net',
  'mp4upload.com', 'mixdrop.co', 'mixdrop.ag', 'upstream.to',
  'vidmoly.to', 'voe.sx', 'vtube.to', 'lulustream.com', 'kwik.si',
  'kwik.cx', 'yourupload.com', 'gogo-play.net', 'goone.pro',
  'playerx.stream', 'smashystream.com', 'vidplay.site', 'mcloud.bz'
];

// Ad scripts on anime sites, by the shape of their address: the domains change
// every few weeks, the shapes don't. Only applied to requests a guarded site
// makes to another site, so the rest of the web is never affected.
export const AD_SHAPES = [
  // Monetag's loader: https://llvpn.com/tag.min.js
  { regex: '^https?://[^/]+/tag\\.min\\.js([?#]|$)', types: ['script'] },
  // Monetag asking for an ad, by zone number: https://luugy.com/5/12450056/?...
  { regex: '^https?://[^/]+/[0-9]+/[0-9]{7,}/?([?#]|$)', types: ['script', 'xmlhttprequest', 'ping', 'other'] },
  // popunder loader: https://ur.lubbardshauled.com/rTL6Yqu4jTzwnkgV/120954
  { regex: '^https?://[a-z]+\\.[a-z]+\\.[a-z]+/[a-z0-9]{10,}/[0-9]{5,}/?$', types: ['script'] }
];

// In "guard every site" mode these are left alone — they use window.open for
// legitimate sign-in popups and payment flows that the guard would break.
export const GLOBAL_EXCLUDES = [
  'google.com', 'gstatic.com', 'youtube.com', 'accounts.google.com',
  'microsoft.com', 'microsoftonline.com', 'live.com', 'office.com', 'bing.com',
  'apple.com', 'icloud.com', 'github.com', 'gitlab.com', 'stackoverflow.com',
  'paypal.com', 'stripe.com', 'amazon.com', 'ebay.com',
  'discord.com', 'slack.com', 'zoom.us', 'notion.so', 'figma.com',
  'reddit.com', 'x.com', 'twitter.com', 'facebook.com', 'instagram.com',
  'linkedin.com', 'twitch.tv', 'netflix.com', 'spotify.com',
  'steampowered.com', 'roblox.com', 'epicgames.com',
  'claude.ai', 'anthropic.com', 'openai.com', 'chatgpt.com',
  'dropbox.com', 'drive.google.com', 'onedrive.com'
];

// Two-label suffixes that need a third label to be a real registrable domain.
const MULTI_SUFFIX = new Set([
  'co.uk', 'com.br', 'com.au', 'co.jp', 'co.in', 'com.mx', 'com.ar',
  'co.kr', 'com.tr', 'co.za', 'com.pl', 'net.au', 'org.uk'
]);

export function registrableDomain(hostname = '') {
  const host = String(hostname).toLowerCase().replace(/^www\./, '');
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return host;
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_SUFFIX.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

// Does this hostname belong to one of the listed sites?
// The one matcher for the whole extension — background, popup and scout all used
// to carry their own slightly different copy of this.
export function hostMatchesList(host, list = []) {
  if (!host) return false;
  const h = String(host).toLowerCase().replace(/^www\./, '');
  const domain = registrableDomain(h);
  return list.some((raw) => {
    const site = String(raw).toLowerCase().replace(/^\*\./, '').replace(/\/.*$/, '');
    return h === site || h.endsWith('.' + site) || domain === site;
  });
}

// ---------------------------------------------------------------- mirror family
//
// These sites rotate TLDs constantly — hianime.to becomes hianime.nz becomes
// hianime.sx — and every rotation used to mean adding the new domain by hand.
// The *label* is what survives a rotation, so that is what we compare.
//
// Stripped: the trailing digits and the handful of filler words that mirrors tack
// on, so 9animetv, 9anime2 and 9anime all reduce to the same thing.
const LABEL_NOISE = /[-_]?(tv|hd|watch|online|site|app|net|stream|free|io)$/;

// Minimum label length to risk a prefix match. "anime" would match half the web,
// so anything this short has to be an exact domain hit instead.
const MIN_LABEL = 6;

export function siteLabel(hostOrDomain = '') {
  let label = (registrableDomain(hostOrDomain).split('.')[0] || '').replace(/[-_]/g, '');
  label = label.replace(/\d+$/, '');

  // Strip filler suffixes, but never into the brand itself: "aniwatch" ends in
  // "watch" and reducing it to "ani" would match anything anime-shaped.
  // Twice, so "9animetvhd" -> "9animetv" -> "9anime".
  for (let i = 0; i < 2; i++) {
    const stripped = label.replace(LABEL_NOISE, '');
    if (stripped === label || stripped.length < MIN_LABEL) break;
    label = stripped;
  }
  return label;
}
const MAX_LABEL_DRIFT = 4;   // hianime -> hianimeqq, but not hianime -> hianimeworldplus

// Returns the guarded site this host looks like a mirror of, or null.
export function mirrorOf(host, sites = []) {
  const label = siteLabel(host);
  if (label.length < MIN_LABEL) return null;

  for (const site of sites) {
    const other = siteLabel(site);
    if (other.length < MIN_LABEL) continue;
    if (label === other) return site;
    // one is the other plus a suffix: hianime / hianimez / hianimeqq
    const [short, long] = label.length <= other.length ? [label, other] : [other, label];
    if (long.startsWith(short) && long.length - short.length <= MAX_LABEL_DRIFT) return site;
  }
  return null;
}

// "hianime.to" -> ["*://hianime.to/*", "*://*.hianime.to/*"]
export function matchPatternsFor(sites = []) {
  const out = [];
  for (const raw of sites) {
    const site = String(raw).trim().toLowerCase().replace(/^\*\./, '').replace(/\/.*$/, '');
    if (!site || !site.includes('.')) continue;
    out.push(`*://${site}/*`, `*://*.${site}/*`);
  }
  return [...new Set(out)];
}
