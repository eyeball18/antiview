// Sanity-checks rules/adnets.json before you load it into Chrome.
//   node tools/check-rules.js
//
// Chrome compiles each regexFilter with RE2 into a fixed memory budget (~2KB) and
// SILENTLY SKIPS any rule that exceeds it — the rule never fires, and you only
// find out from the errors list on chrome://extensions.
//
// The cost model that matters, and it is counter-intuitive:
//   * bounded repeats are UNROLLED.  `[a-z]{0,8}` = 8 copies of the class.
//   * unbounded repeats are LOOPS.   `[a-z]*`     = 1 copy + a jump.
//   * alternation SUMS its branches, and anything repeated inside a branch is
//     paid for once per branch.
// So `{n,m}` is the expensive construct and `*` is nearly free. An earlier version
// of this file assumed the reverse and "shrank" `{8,}` to `{8,25}`, which made
// every rule several times more expensive and got eight of them skipped.

const fs = require('fs');
const path = require('path');

// RE2 stores roughly one instruction per program step; Chrome's 2KB budget works
// out to somewhere near 100 instructions. Stay well under it.
const MAX_INSTRUCTIONS = 90;

// Parses a regex into an approximate RE2 program size.
function programSize(re) {
  let i = 0;

  // one alternation level: branch | branch | ...
  function parseAlt() {
    let total = parseSeq();
    while (re[i] === '|') {
      i++;
      total += parseSeq();
    }
    return total;
  }

  // a sequence of quantified units
  function parseSeq() {
    let total = 0;
    while (i < re.length && re[i] !== '|' && re[i] !== ')') {
      total += parseQuantified();
    }
    return total;
  }

  function parseQuantified() {
    const cost = parseUnit();
    const q = re[i];

    if (q === '*' || q === '+') {
      i++;
      if (re[i] === '?') i++;          // lazy modifier, same cost
      return cost + 1;                  // one loop instruction
    }
    if (q === '?') {
      i++;
      return cost + 1;                  // one branch instruction
    }
    if (q === '{') {
      const close = re.indexOf('}', i);
      const body = re.slice(i + 1, close);
      i = close + 1;
      const [minRaw, maxRaw] = body.split(',');
      const min = Number(minRaw) || 0;
      if (maxRaw === undefined) return cost * min;          // {n} -> n copies
      if (maxRaw === '') return cost * min + 1;             // {n,} -> n copies + loop
      return cost * Number(maxRaw) + (Number(maxRaw) - min); // {n,m} -> m copies + branches
    }
    return cost;
  }

  // a single atom: group, character class, escape or literal
  function parseUnit() {
    const c = re[i];

    if (c === '(') {
      i++;
      if (re.slice(i, i + 2) === '?:') i += 2;
      const inner = parseAlt();
      if (re[i] === ')') i++;
      return inner;
    }
    if (c === '[') {
      i++;
      if (re[i] === '^') i++;
      if (re[i] === ']') i++;                        // literal ] first
      while (i < re.length && re[i] !== ']') {
        if (re[i] === '\\') i++;
        i++;
      }
      i++;
      return 1;                                       // whole class = 1 instruction
    }
    if (c === '\\') {
      i += 2;
      return 1;
    }
    if (c === '^' || c === '$') {
      i++;
      return 1;
    }
    i++;
    return 1;
  }

  const size = parseAlt();
  return size;
}

const rules = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'rules', 'adnets.json'), 'utf8')
);

let worst = 0;
let worstRule = null;
let flagged = 0;

for (const rule of rules) {
  const re = rule.condition?.regexFilter;
  if (!re) continue;

  const size = programSize(re);
  if (size > worst) {
    worst = size;
    worstRule = rule.id;
  }

  if (size > MAX_INSTRUCTIONS) {
    flagged++;
    console.log(`[OVER BUDGET] rule ${rule.id}  ~${size} instructions (max ${MAX_INSTRUCTIONS})`);
    console.log(`              ${re}\n`);
  }
}

const regexCount = rules.filter((r) => r.condition?.regexFilter).length;
console.log(
  `${rules.length} rules (${regexCount} regex), worst ~${worst} instructions ` +
  `(rule ${worstRule}, limit ${MAX_INSTRUCTIONS})`
);
console.log(
  flagged
    ? `${flagged} rule(s) would be skipped by Chrome — replace bounded {n,m} with * or +`
    : 'all regex rules within budget'
);

process.exit(flagged ? 1 : 0);
