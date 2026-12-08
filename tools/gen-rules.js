// Regenerates rules/adnets.json from the domain list below.
//   node tools/gen-rules.js
// Add a domain to a list, re-run, then reload the extension in chrome://extensions.

const fs = require('fs');
const path = require('path');

// Ad networks / popunder vendors that free anime streaming sites monetise with.
const AD_DOMAINS = [
  // popunder + "direct link" networks (the ones that spawn tabs)
  'popads.net', 'popcash.net', 'popmyads.com', 'poptm.com', 'popunder.net',
  'propellerads.com', 'propellerclick.com', 'propu.sh', 'propellernet.co.uk',
  'adsterra.com', 'adsterranetwork.com', 'highperformanceformat.com',
  'profitableratecpm.com', 'effectiveratecpm.com', 'pemsrv.com',
  'hilltopads.net', 'hilltopads.com', 'clickadu.com', 'clickaine.com',
  'exoclick.com', 'exosrv.com', 'exdynsrv.com', 'realsrv.com', 'exoclick.net',
  'juicyads.com', 'juicyads.rocks', 'trafficjunky.net', 'trafficfactory.biz',
  'adcash.com', 'adcdnx.com', 'adservme.com', 'admaven.com', 'ad-maven.com',
  'mgid.com', 'servicer.mgid.com', 'dt07.net', 'jsc.mgid.com',
  'revcontent.com', 'trafficstars.com', 'tsyndicate.com',
  'onclickalgo.com', 'onclckds.com', 'onclickmax.com', 'onclicksuper.com',
  'zeroredirect1.com', 'zeroredirect.com', 'go.pub2srv.com',
  'yllix.com', 'clickaine.com', 'bidgear.com', 'galaksion.com',
  'monetag.com', 'vignette.monetag.com', 'chatterblocker.com',
  'luckyforbet.com', 'creativecdn.com', 'lijit.com', 'redirectthisclick.com',
  'w1fky.com', 'gn.anacarakolkhos.shop',

  // trackers / generic ad serving
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'adnxs.com', 'rubiconproject.com', 'pubmatic.com', 'openx.net',
  'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com',
  'scorecardresearch.com', 'quantserve.com', 'moatads.com',
  'adservice.google.com', 'amazon-adsystem.com', 'casalemedia.com',
  'smartadserver.com', 'sharethrough.com', 'teads.tv', 'bidswitch.net',
  'contextweb.com', 'yieldmo.com', 'zedo.com', 'adform.net',
  'histats.com', 'statcounter.com', 'hotjar.com',

  // crypto miners / malvertising redirectors seen on piracy mirrors
  'coinhive.com', 'coin-hive.com', 'jsecoin.com', 'crypto-loot.com',
  'webminepool.com', 'cryptaloot.pro',

  // caught in the wild — reported by user
  'oldvent.com',            // fake "Extension Recommended - Chrome" install page
  'dstimaariracon.org',     // popunder redirect hop that fed it
  'nucmhydicaw.in',         // "Wait a moment, loading..." redirector (animeflix.app)
  'decafeligiblyhad.com',   // "Loading..." redirector in the same chain
  '20rm.com',               // "Redirect" hop feeding an AliExpress affiliate link

  // NOTE: aliexpress.com is deliberately NOT blocked, even though a popunder
  // landed on best.aliexpress.com. It is a real shopping site and blocking it
  // would break normal use; the affiliate hop (20rm.com) is the actual culprit,
  // and the tab backstop closes whatever the chain finally lands on.

  // aniwave.si, 8 Dec 2026: Monetag's loader and ad server, and a popunder loader
  'llvpn.com', 'luugy.com', 'lubbardshauled.com',
  // were added to adnets.json by hand in 1.9.1; here so a re-run keeps them
  'acscdn.com', 'onclickperformance.com',

  // more networks common on streaming/piracy mirrors
  'adskeeper.com', 'adskeeper.co.uk', 'adnium.com', 'adpushup.com',
  'adnimation.com', 'adsyield.com', 'adtng.com', 'adtval.com',
  'aduptech.com', 'advertserve.com', 'adplxmd.com', 'adsco.re',
  'bidvertiser.com', 'bidtellect.com', 'bttrack.com', 'bongacash.com',
  'coinzillatag.com', 'coinzilla.io', 'cointraffic.io',
  'engageya.com', 'exitmonetization.com', 'exoclick.link',
  // NOTE: imasdk.googleapis.com deliberately NOT blocked. It serves video ads,
  // but players await its callbacks before starting playback, so blocking it
  // leaves the video stuck rather than ad-free. The in-page guard handles the
  // ads it produces instead.
  'inpagepush.com',
  'kadam.net', 'ladsp.com', 'linkbux.com', 'luckyads.pro',
  'mediavine.com', 'mellowads.com', 'mypcbackup.com',
  'nativeroll.tv', 'netseer.com', 'nsyndication.com',
  'onaudience.com', 'onthe.io', 'oxproxy.net', 'plugrush.com',
  'popunderjs.com', 'pubfuture-ad.com', 'pushnative.com',
  'richaudience.com', 'rtmark.net', 'runative-syndicate.com',
  'sape.ru', 'smartyads.com', 'stpd.cloud', 'sunmedia.tv',
  'trafficshop.com', 'twinrdsrv.com', 'undertone.com',
  'vidoomy.com', 'waframedia5.com', 'widgetsclub.com',
  'xbtrck.com', 'zonatelevision.com', 'zoomdirect.com.au'
];

// Throwaway TLDs. Registrars sell these for cents, so ad chains burn through them
// daily. Safe to treat a gibberish domain on one of these as hostile.
const JUNK_TLD_LIST = [
  'xyz', 'top', 'icu', 'cfd', 'sbs', 'cyou', 'click', 'monster', 'quest',
  'bond', 'autos', 'lat', 'beauty', 'hair', 'rest', 'makeup', 'skin',
  'space', 'fun', 'link', 'life', 'club', 'online', 'site', 'website',
  'host', 'press', 'buzz', 'surf', 'bar', 'work', 'men', 'loan',
  'download', 'racing', 'win', 'date', 'stream', 'review', 'science', 'gdn'
];

// Throwaway domains are regenerated daily, so name-matching alone loses. These
// regexes catch the *shape* of a popunder landing URL instead.
// Chrome compiles each regexFilter into a 2KB memory budget and silently skips
// any rule that blows it. A 40-way TLD alternation combined with an unbounded
// {8,} quantifier is well over. So: bound every quantifier, and emit several
// small rules over chunks of TLDs instead of one big one.
const chunk = (arr, n) =>
  arr.reduce((acc, x, i) => (i % n ? acc[acc.length - 1].push(x) : acc.push([x]), acc), []);

const COMMON_TLD_LIST = ['org', 'com', 'net', 'info', 'biz', 'in', 'us', 'cc', 'pro'];
const COMMON_TLDS = COMMON_TLD_LIST.join('|');

// A path token that looks machine-generated: contains an uppercase letter AND a
// digit.
//
// COST NOTE — this is what kept blowing the 2KB budget. RE2 *unrolls* bounded
// repeats: `{0,8}` compiles to eight copies of the character class, and every
// copy is multiplied by each alternation branch around it. Unbounded `*` and `+`
// compile to a single instruction plus a loop. So bounded quantifiers are the
// expensive ones and `*` is nearly free — the opposite of the obvious guess.
// Everything below therefore uses `*` and a small `{n,}` lower bound only.
const T = '[A-Za-z0-9_-]';
const TOKEN = `(${T}*[A-Z]${T}*[0-9]${T}*|${T}*[0-9]${T}*[A-Z]${T}*)`;

// Emits one "random domain + generated-looking token" rule per small TLD group.
function tokenRulesFor(tlds) {
  return chunk(tlds, 3).map(
    (group) => `^https?://[a-z]{10,}\\.(${group.join('|')})/${TOKEN}/?$`
  );
}

const URL_REGEXES = [
  // random 10-25 letter domain + generated-looking path token, nothing else:
  //   https://dstimaariracon.org/VjVFakM3Vyge
  // The token must contain BOTH an uppercase letter and a digit, in either order.
  // Without that it also matched psychology.com/articles — a plain lowercase word
  // path on a longish domain is just an ordinary URL. RE2 has no lookahead, so the
  // two orderings are spelled out as alternatives (see tokenRulesFor below).
  ...tokenRulesFor(COMMON_TLD_LIST),
  // long random domain + bare numeric id and nothing else:
  //   https://decafeligiblyhad.com/2020443
  `^https?://[a-z]{12,}\\.(${COMMON_TLDS})/[0-9][0-9][0-9][0-9][0-9]*/?$`,
  // NOTE: a "gibberish domain" consonant-run heuristic was tried here and removed.
  // Tuned loose enough to catch nucmhydicaw.in it also matched psychology.com and
  // similar real sites; tuned tight enough to spare them it caught nothing. Domain
  // shape alone can't separate these — the tab backstop in background.js is what
  // actually stops them.
  // fake browser/extension/update landing pages
  '^https?://[^/]+/(extension|addon|plugin)[-_]?(recommended|install|update|required)',
  '^https?://[^/]+/[^/]*(chrome|firefox|browser)[-_]?(update|alert|warning|critical)'
];

// Same two shapes again for throwaway TLDs. The bare-root rule is cheap so it can
// take larger groups; the token rule goes through tokenRulesFor's tighter chunking.
for (const group of chunk(JUNK_TLD_LIST, 6)) {
  // gibberish domain on a throwaway TLD — hostile even at the bare root
  URL_REGEXES.push(`^https?://[a-z]{8,}\\.(${group.join('|')})/?$`);
}
URL_REGEXES.push(...tokenRulesFor(JUNK_TLD_LIST));

// Anything matching these path/query fragments is blocked too (cheap heuristics).
const URL_FRAGMENTS = [
  '/popunder', '/popup.js', '/pop.js', 'popunder.js', '/adframe',
  '/ad-frame', '/banner_ad', '/ads.js', '/adsbygoogle', '/prebid'
];

const RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'script', 'image', 'xmlhttprequest',
  'stylesheet', 'object', 'ping', 'media', 'websocket', 'other'
];

const rules = [];
let id = 1;

for (const domain of [...new Set(AD_DOMAINS)]) {
  rules.push({
    id: id++,
    priority: 1,
    action: { type: 'block' },
    condition: {
      urlFilter: `||${domain}^`,
      resourceTypes: RESOURCE_TYPES
    }
  });
}

for (const regexFilter of URL_REGEXES) {
  rules.push({
    id: id++,
    priority: 2,
    action: { type: 'block' },
    condition: {
      regexFilter,
      isUrlFilterCaseSensitive: false,
      resourceTypes: ['main_frame', 'sub_frame']
    }
  });
}

for (const fragment of URL_FRAGMENTS) {
  rules.push({
    id: id++,
    priority: 1,
    action: { type: 'block' },
    condition: {
      urlFilter: fragment,
      resourceTypes: ['script', 'sub_frame', 'xmlhttprequest']
    }
  });
}

const out = path.join(__dirname, '..', 'rules', 'adnets.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(rules, null, 2) + '\n');
console.log(`wrote ${rules.length} rules -> ${out}`);
