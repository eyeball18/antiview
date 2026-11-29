// Converts rules/adnets.json (Chrome declarativeNetRequest) into the two formats
// an iPhone understands:
//
//   antiview-contentblocker.json - Safari Content Blocker rules, used by the
//                                  content-blocker target of the Xcode project
//   antiview-adguard.txt         - an AdGuard / Wipr custom filter list, which
//                                  works on an iPhone today, no Mac required
//
// Run: node safari/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DEFAULT_SITES, PLAYER_HOSTS } from '../src/shared.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const dnr = JSON.parse(readFileSync(join(root, 'rules/adnets.json'), 'utf8'));

const domainOf = (f = '') => {
  const m = /^\|\|([^\^*/|]+)\^?$/.exec(f);
  return m ? m[1].toLowerCase() : null;
};

const adDomains = [];      // ||popads.net^
const pathPatterns = [];   // /popunder, /ads.js
const regexRules = [];     // URL-shape heuristics, main/sub frame only

for (const rule of dnr) {
  if (rule?.action?.type !== 'block') continue;
  const cond = rule.condition || {};
  if (cond.regexFilter) { regexRules.push(cond.regexFilter); continue; }
  const f = cond.urlFilter || '';
  if (!f) continue;
  const d = domainOf(f);
  if (d) adDomains.push(d);
  else pathPatterns.push(f);
}

const uniqueAdDomains = [...new Set(adDomains)].sort();
// Escape a literal string for use inside a regex, without writing a character
// class full of backslashes: split on each metacharacter and rejoin escaped.
const RE_META = '.*+?^${}()|[]/'.split('');
const escapeRe = (s) =>
  String(s).split('').map((c) => (RE_META.includes(c) ? '\\' + c : c)).join('');

// Sites that must never be blocked by the URL-shape heuristics. Those regexes
// match "random-looking domain + generated token", which is exactly what a real
// embed URL like lulustream.com/aBc123XY looks like — without these exceptions
// the video silently fails to load.
const allowDomains = [...new Set([...DEFAULT_SITES, ...PLAYER_HOSTS])].sort();

// ---------------------------------------------------------------- content blocker
//
// Safari evaluates rules in order and lets a later `ignore-previous-rules`
// override earlier blocks, so the layout is: block everything, then carve the
// streaming and player hosts back out.

const cb = [];

// "this domain, or any subdomain of it, on either scheme"
const SUBDOMAIN = '^https?://([^/]*' + escapeRe('.') + ')?';
const hostFilter = (d) => SUBDOMAIN + escapeRe(d) + '[:/]';

for (const d of uniqueAdDomains) {
  cb.push({
    trigger: {
      'url-filter': hostFilter(d),
      'url-filter-is-case-sensitive': false
    },
    action: { type: 'block' }
  });
}

for (const p of pathPatterns) {
  cb.push({
    trigger: {
      'url-filter': escapeRe(p),
      'url-filter-is-case-sensitive': false,
      'resource-type': ['script', 'raw']
    },
    action: { type: 'block' }
  });
}

for (const r of regexRules) {
  cb.push({
    trigger: {
      'url-filter': r,
      'resource-type': ['document']
    },
    action: { type: 'block' }
  });
}

// Leftover ad containers, so a blocked banner doesn't leave a tall empty gap.
const HIDE_SELECTORS = [
  '.ads', '.ad-container', '.adsbox', '.ad-banner', '.banner-ads',
  '[id^="ad_"]', '[id^="ads_"]', 'ins.adsbygoogle',
  '#ad_top', '#ad_bottom', '.pop-overlay', '.ad-overlay'
];

cb.push({
  trigger: { 'url-filter': '.*' },
  action: { type: 'css-display-none', selector: HIDE_SELECTORS.join(', ') }
});

// ...and the carve-outs, last so they win.
for (const d of allowDomains) {
  cb.push({
    trigger: {
      'url-filter': hostFilter(d),
      'url-filter-is-case-sensitive': false
    },
    action: { type: 'ignore-previous-rules' }
  });
}

writeFileSync(join(here, 'antiview-contentblocker.json'), JSON.stringify(cb, null, 2) + '\n');

// ---------------------------------------------------------------- AdGuard list

const out = [
  '! Title: Antiview - anime ads, popunders & click hijacks',
  '! Description: Ad and popunder networks used by free anime streaming sites,',
  '!              with carve-outs so the video players still load.',
  '! Version: 1.0.0',
  '! Expires: 7 days',
  '!',
  '! ---------------------------------------------- ad / popunder networks',
  ...uniqueAdDomains.map((d) => `||${d}^`),
  '!',
  '! ---------------------------------------------- ad script paths',
  ...pathPatterns.map((p) => `${p}$script,subdocument,xmlhttprequest`),
  '!',
  '! ---------------------------------------------- URL-shape heuristics',
  '! throwaway-TLD landing pages that popunders redirect through',
  ...regexRules.map((r) => `/${r}/$document,subdocument`),
  '!',
  '! ---------------------------------------------- never block these',
  '! streaming sites and their embed players, so the video keeps working',
  ...allowDomains.map((d) => `@@||${d}^$document,subdocument,script,media,xmlhttprequest`),
  '!',
  '! ---------------------------------------------- cosmetic',
  `##${HIDE_SELECTORS.join(',')}`,
  '! full-page click-catcher stretched over the player',
  '##a[target="_blank"][style*="z-index"][style*="position: absolute"]',
  ''
];

writeFileSync(join(here, 'antiview-adguard.txt'), out.join('\n'));

console.log(`content blocker : ${cb.length} rules`);
console.log(`adguard list    : ${uniqueAdDomains.length} domains, ${pathPatterns.length} paths, ${regexRules.length} regex, ${allowDomains.length} exceptions`);
