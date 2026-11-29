const $ = (id) => document.getElementById(id);

const dayKey = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function lastDays(n) {
  const out = [];
  const d = new Date();
  for (let i = 0; i < n; i++) {
    out.push(dayKey(d));
    d.setDate(d.getDate() - 1);
  }
  return out;
}

async function render() {
  const { stats = {}, statsDaily = {} } = await chrome.storage.local.get(['stats', 'statsDaily']);
  const sum = (o) => (o ? o.ads + o.popups : 0);

  const today = statsDaily[dayKey(new Date())] || {};
  const week = {};
  for (const day of lastDays(7)) {
    for (const [domain, c] of Object.entries(statsDaily[day] || {})) {
      const w = week[domain] || (week[domain] = { ads: 0, popups: 0 });
      w.ads += c.ads;
      w.popups += c.popups;
    }
  }

  $('tToday').textContent = Object.values(today).reduce((n, c) => n + sum(c), 0).toLocaleString();
  $('tWeek').textContent = Object.values(week).reduce((n, c) => n + sum(c), 0).toLocaleString();
  $('tAll').textContent = Object.values(stats).reduce((n, c) => n + sum(c), 0).toLocaleString();

  const domains = [...new Set([...Object.keys(stats), ...Object.keys(week)])]
    .filter((d) => sum(stats[d]) || sum(week[d]))
    .sort((a, b) => sum(week[b]) - sum(week[a]) || sum(stats[b]) - sum(stats[a]));

  const rows = $('rows');
  if (!domains.length) return;
  rows.innerHTML = '';
  for (const d of domains) {
    const tr = document.createElement('tr');
    for (const value of [d, week[d]?.ads || 0, week[d]?.popups || 0, sum(stats[d])]) {
      const td = document.createElement('td');
      td.textContent = typeof value === 'number' ? value.toLocaleString() : value;
      tr.append(td);
    }
    rows.append(tr);
  }
}

render();
// live while the page is open
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.stats || changes.statsDaily)) render();
});
