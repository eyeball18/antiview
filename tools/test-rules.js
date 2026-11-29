// Checks rules/adnets.json blocks what it should and — more importantly — does
// NOT block ordinary sites.
//   node tools/test-rules.js
//
// The heuristic regexes are the risky part: they match URL *shape*, so a rule
// meant for a throwaway ad domain can easily swallow a real site. Every time a
// heuristic changes, run this. Add a case whenever you report a new bypass, and
// add a case whenever a legitimate page gets blocked.

const path = require('path');
const rules = require(path.join(__dirname, '..', 'rules', 'adnets.json'));

const CASES = [
  // --- must be blocked: reported in the wild -------------------------------
  ['https://decafeligiblyhad.com/2020443', true],
  ['https://dstimaariracon.org/VjVFakM3Vyge', true],
  ['https://nucmhydicaw.in/', true],
  ['https://oldvent.com/', true],
  ['https://20rm.com/redirect', true],
  // the affiliate destination itself must stay usable — see gen-rules.js
  ['https://best.aliexpress.com/', false],
  ['https://popads.net/lib/pop.js', true],
  ['https://www.googlesyndication.com/pagead/js/adsbygoogle.js', true],
  // --- must be blocked: heuristic shapes -----------------------------------
  ['https://qwertyuiopas.xyz/', true],
  ['https://randomjunkdomain.click/', true],
  ['https://averyrandomname.com/aB3xK9dQz', true],

  // --- must NOT be blocked: ordinary sites ---------------------------------
  ['https://google.com/search?q=test', false],
  ['https://psychology.com/articles', false],           // 10-letter domain, word path
  ['https://stackoverflow.com/questions/12345', false],
  ['https://wikipedia.org/wiki/Anime', false],
  ['https://github.com/anthropics/claude-code', false],
  ['https://developer.mozilla.org/en-US/docs/Web', false],
  ['https://bandcamp.com/EpicAlbum2024', false],        // real mixed-case path
  ['https://crunchyroll.com/series/GRMG8ZQZY', false],  // legit random-looking id
  // --- must NOT be blocked: the sites we are protecting --------------------
  ['https://hianimes.se/watch/one-piece-100', false],
  ['https://animeflix.app/detail/naruto', false],
  ['https://animepahe.ru/play/abc123', false]
];

function matchingRule(url) {
  return rules.find((r) => {
    const c = r.condition;
    if (c.regexFilter) {
      try {
        return new RegExp(c.regexFilter, c.isUrlFilterCaseSensitive ? '' : 'i').test(url);
      } catch {
        return false;
      }
    }
    if (c.urlFilter && c.urlFilter.startsWith('||')) {
      const domain = c.urlFilter.slice(2).replace(/\^$/, '');
      try {
        const host = new URL(url).hostname;
        return host === domain || host.endsWith('.' + domain);
      } catch {
        return false;
      }
    }
    if (c.urlFilter) return url.includes(c.urlFilter);
    return false;
  });
}

let failures = 0;

for (const [url, shouldBlock] of CASES) {
  const hit = matchingRule(url);
  const blocked = !!hit;
  const ok = blocked === shouldBlock;
  if (!ok) failures++;

  const status = ok ? 'ok  ' : 'FAIL';
  const verdict = (blocked ? 'blocked' : 'allowed').padEnd(8);
  const why = hit ? `  <- rule ${hit.id}` : '';
  console.log(`${status}  ${verdict}${url}${ok ? '' : why}`);
}

console.log(
  failures
    ? `\n${failures} failure(s) — a heuristic is too loose or too tight`
    : `\nall ${CASES.length} cases behave as expected`
);

// ---------------------------------------------------------------- embed audit
//
// Player/embed URLs share their shape with throwaway ad domains, so the
// heuristics DO match some of them. At runtime the dynamic allow rules that
// background.js installs for every PLAYER_HOST outrank the block rules, so
// playback is fine — but list the collisions, because that allow list is the
// only thing standing between these rules and a video that never loads.
const EMBED_URLS = [
  'https://lulustream.com/e/aB3xK9dQ',
  'https://megacloud.tv/embed-2/e-1/aB3xK9dQz?k=1',
  'https://filemoon.sx/e/xY7zQ2mN9',
  'https://streamwish.to/e/kL8pR3vT',
  'https://vidsrc.to/embed/movie/tt1234567',
  'https://dood.li/e/9zXcV2bN',
  'https://kwik.si/e/Qm4RtY7u',
  'https://mixdrop.co/e/7HjKl9Pq'
];

const collisions = EMBED_URLS.filter((u) => matchingRule(u));

console.log('\nembed audit:');
if (collisions.length) {
  console.log(`  ${collisions.length}/${EMBED_URLS.length} embed URLs match a block rule`);
  for (const u of collisions) console.log(`    ${u}  <- rule ${matchingRule(u).id}`);
  console.log('  (allowed at runtime by the dynamic allow rules — keep PLAYER_HOSTS current)');
} else {
  console.log(`  none of the ${EMBED_URLS.length} embed URLs match a block rule`);
}

process.exit(failures ? 1 : 0);
