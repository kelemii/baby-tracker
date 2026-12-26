'use strict';
/* Summary: averages over the last 7 and 30 days, and trend charts of feeds,
   diapers and calories per day. Uses helpers from app.js and plan.js. */

// One day's numbers for each of the last `n` days (oldest first), today last.
function dailySeries(list, today, n) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) { const d = addDays(today, -i); out.push({ d, s: daySummary(list, d, addDays(d, 1)) }); }
  return out;
}

// Averages over complete days (today is left out). If tracking began inside
// the window, only the days since then count. (A milestone or an old weight that
// was entered later says nothing about when the family began logging every day.)
function averages(list, today, n) {
  const first = list.filter((e) => isFeed(e) || ['pumping', 'diaper', 'sleep'].includes(e.type)).reduce((m, e) => Math.min(m, e.start), Infinity);
  let from = addDays(today, -n);
  if (first === Infinity) return { days: 0 };
  if (startOfDay(first) > from) from = startOfDay(first);
  const days = Math.round((today - from) / DAY);
  if (days < 1) return { days: 0 };
  const sum = {};
  for (let d = from; d < today; d = addDays(d, 1)) {
    const s = daySummary(list, d, addDays(d, 1));
    for (const [k, v] of Object.entries(s)) sum[k] = (sum[k] || 0) + v;
  }
  const avg = { days };
  for (const [k, v] of Object.entries(sum)) avg[k] = v / days;
  return avg;
}

const avgNum = (v, dp = 1) => (v == null ? '—' : (Math.round(v * 10 ** dp) / 10 ** dp).toLocaleString());

function averagesCard(a7, a30) {
  const rows = [
    ['Feeds', (a) => avgNum(a.feeds)],
    ['Bottles', (a) => `${avgNum(a.bottleN)}<small>${a.bottleMl ? vol(a.bottleMl) : ''}</small>`],
    (a7.nursingN || a30.nursingN) && ['Nursing', (a) => `${avgNum(a.nursingN)}<small>${fmtDur(a.nursingMs)}</small>`],
    ['Solids', (a) => avgNum(a.solids)],
    ['Calories', (a) => `${avgNum(a.kcal, 0)}<small>kcal</small>`],
    (a7.pumpN || a30.pumpN) && ['Pumped', (a) => `${vol(a.pumpMl) || '0'}<small>${avgNum(a.pumpN)}×</small>`],
    ['Diapers', (a) => `${avgNum(a.diapers)}<small>${avgNum(a.wet)} wet · ${avgNum(a.dirty)} dirty</small>`],
    ['Sleep', (a) => fmtDur(a.sleepMs)],
  ].filter(Boolean);
  const cell = (a, f) => (a.days ? f(a) : '—');
  const note = (a, n) => (a.days && a.days < n ? `<small>${a.days} day${a.days === 1 ? '' : 's'} so far</small>` : '');
  return `<div class="card"><table class="week avg">
    <tr><th scope="col">Per day</th><th scope="col">Last 7 days${note(a7, 7)}</th><th scope="col">Last 30 days${note(a30, 30)}</th></tr>
    ${rows.map(([k, f]) => `<tr><td>${k}</td><td>${cell(a7, f)}</td><td>${cell(a30, f)}</td></tr>`).join('')}
  </table>${a7.days ? '' : '<div class="hint">Averages start after the first full day of tracking.</div>'}
  <div class="hint" style="text-align:left">Complete days only; today isn't counted yet. A night's sleep counts for the day it ends in.${a7.nursingN || a30.nursingN ? ' Calories leave out nursing.' : ''}</div></div>`;
}

// Gridline steps: 0 and up to 3 round values covering the max.
function niceTicks(max) {
  if (max <= 0) return [0, 1];
  const raw = max / 3, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.999; v += step) ticks.push(Math.round(v * 100) / 100);
  return ticks;
}

// A single-series column chart. points: [{ d, v, partial, tip: [strong, ...secondary] }]
// `alt` is what a screen reader says in place of the picture.
function columnChart(id, points, avg, width, dp = 1, alt = '') {
  const H = 150, top = 16, bottom = 20, left = 30, right = 6;
  const plotW = width - left - right, plotH = H - top - bottom;
  const ticks = niceTicks(Math.max(...points.map((p) => p.v), avg || 0));
  const yMax = ticks[ticks.length - 1];
  const y = (v) => top + plotH - (v / yMax) * plotH;
  const band = plotW / points.length, bw = Math.min(24, Math.max(2, band - 2));
  const r = Math.min(4, bw / 2);
  const grid = ticks.map((t) => `<line class="grid" x1="${left}" x2="${width - right}" y1="${y(t)}" y2="${y(t)}"/>
    <text class="axis" x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${t.toLocaleString()}</text>`).join('');
  const bars = points.map((p, i) => {
    const x = left + i * band + (band - bw) / 2, h = (p.v / yMax) * plotH, b = top + plotH;
    if (h <= 0) return '';
    const rr = Math.min(r, h);
    // rounded at the data end, square at the baseline
    return `<path class="col${p.partial ? ' partial' : ''}" data-i="${i}" d="M${x},${b} V${b - h + rr} Q${x},${b - h} ${x + rr},${b - h} H${x + bw - rr} Q${x + bw},${b - h} ${x + bw},${b - h + rr} V${b} Z"/>`;
  }).join('');
  const every = points.length > 10 ? 7 : 1;
  const labels = points.map((p, i) => ((points.length - 1 - i) % every ? '' : `<text class="axis" x="${left + i * band + band / 2}" y="${H - 5}" text-anchor="middle">${
    points.length > 10 ? new Date(p.d).toLocaleDateString([], { month: 'short', day: 'numeric' }) : new Date(p.d).toLocaleDateString([], { weekday: 'short' })}</text>`)).join('');
  const avgLine = avg ? `<line class="avg" x1="${left}" x2="${width - right}" y1="${y(avg)}" y2="${y(avg)}"/>
    <text class="avg-l" x="${width - right}" y="${y(avg) - 4}" text-anchor="end">avg ${avgNum(avg, dp)}</text>` : '';
  const hits = points.map((p, i) => `<rect class="hit" data-i="${i}" x="${left + i * band}" y="${top}" width="${band}" height="${plotH}"/>`).join('');
  return `<div class="chart" id="${id}"><svg width="${width}" height="${H}" viewBox="0 0 ${width} ${H}" role="img" aria-label="${esc(alt)}">${grid}${bars}${avgLine}${labels}${hits}</svg>
    <div class="tip" aria-hidden="true" hidden><b></b><span></span></div></div>`;
}

function wireChart(el, points) {
  const tip = $('.tip', el), svg = $('svg', el);
  let shown = -1;
  const show = (i) => {
    
    $$('.col.on', el).forEach((b) => b.classList.remove('on'));
    if (i < 0) { tip.hidden = true; shown = -1; return; }
    $(`.col[data-i="${i}"]`, el)?.classList.add('on');
    shown = i;
    const p = points[i], rect = $(`.hit[data-i="${i}"]`, el);
    $('b', tip).textContent = p.tip[0];
    $('span', tip).textContent = p.tip.slice(1).join('\n');
    tip.hidden = false;
    const x = +rect.getAttribute('x') + +rect.getAttribute('width') / 2;
    tip.style.left = `${Math.min(Math.max(x - tip.offsetWidth / 2, 0), svg.clientWidth - tip.offsetWidth)}px`;
  };
  svg.addEventListener('click', (ev) => { const h = ev.target.closest('.hit'); show(h ? +h.dataset.i : -1); });
  svg.addEventListener('pointermove', (ev) => { if (ev.pointerType !== 'mouse') return; const h = ev.target.closest('.hit'); if (h && +h.dataset.i !== shown) show(+h.dataset.i); });
  svg.addEventListener('pointerleave', (ev) => { if (ev.pointerType === 'mouse') show(-1); });
}

function trendsHtml(list, today, range, width, a) {
  const days = dailySeries(list, today, range);
  const date = (d) => (d === today ? 'Today (so far)' : new Date(d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
  const charts = {
    feeds: days.map(({ d, s }) => ({ d, v: s.feeds, partial: d === today,
      tip: [`${s.feeds} feed${s.feeds === 1 ? '' : 's'}`, date(d), [s.bottleN && `${s.bottleN} bottle${s.bottleN === 1 ? '' : 's'}${s.bottleMl ? ` (${vol(s.bottleMl)})` : ''}`, s.nursingN && `${s.nursingN} nursing`, s.solids && `${s.solids} solids`].filter(Boolean).join(' · ')].filter(Boolean) })),
    diapers: days.map(({ d, s }) => ({ d, v: s.diapers, partial: d === today,
      tip: [`${s.diapers} diaper${s.diapers === 1 ? '' : 's'}`, date(d), `${s.wet} wet · ${s.dirty} dirty`] })),
    kcal: days.map(({ d, s }) => ({ d, v: Math.round(s.kcal), partial: d === today,
      tip: [kcalFmt(s.kcal), date(d), s.nursingN && 'nursing not counted'].filter(Boolean) })),
  };
  // The chart in words: the range and the average, and today. Every day's number is in the table below.
  const alt = (key, name) => {
    const full = charts[key].filter((p) => !p.partial), vs = full.map((p) => p.v), unit = key === 'kcal' ? ' kcal' : '';
    const on = (v) => full.filter((p) => p.v === v).map((p) => new Date(p.d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })).slice(0, 2).join(' and ');
    const lo = Math.min(...vs), hi = Math.max(...vs);
    return `${name} per day, last ${range} days. ${!vs.length ? '' : lo === hi ? `${lo}${unit} every day. ` : `Lowest ${lo}${unit} on ${on(lo)}, highest ${hi}${unit} on ${on(hi)}. `}`
      + `${a.days ? `Average ${avgNum(a[key], key === 'kcal' ? 0 : 1)}${unit}. ` : ''}Today so far: ${charts[key][charts[key].length - 1].v}${unit}.`;
  };
  const block = (key, name) => `<div class="card trend"><div class="trend-h"><b>${name}</b><span>per day</span></div>${columnChart(`ch-${key}`, charts[key], a.days ? a[key] : null, width, key === 'kcal' ? 0 : 1, alt(key, name))}</div>`;
  const html = `${block('feeds', 'Feeds')}${block('diapers', 'Diapers')}${block('kcal', 'Calories')}
    <p class="hint">Tap a bar for details. Today's bar is lighter because the day isn't over.</p>
    <button type="button" class="link" id="trendTable" aria-expanded="false" aria-controls="trendTableBox">Show as table</button>
    <div class="card" id="trendTableBox" hidden><table class="week">
      <tr><th scope="col">Day</th><th scope="col">Feeds</th><th scope="col">kcal</th><th scope="col">Diapers</th><th scope="col" aria-label="Wet / dirty">W/D</th></tr>
      ${[...days].reverse().map(({ d, s }) => `<tr><td>${d === today ? 'Today' : new Date(d).toLocaleDateString([], { weekday: 'short', month: 'numeric', day: 'numeric' })}</td>
        <td>${s.feeds}</td><td>${s.kcal ? Math.round(s.kcal) : '–'}</td><td>${s.diapers}</td><td>${s.wet}/${s.dirty}</td></tr>`).join('')}
    </table></div>`;
  return { html, charts };
}

function renderTrends(list, today) {
  const range = S.trendRange;
  const box = $('#trends');
  if (!box) return;
  const width = Math.max(260, box.clientWidth - 28); // card padding
  const a = range === 7 ? S.avg7 : S.avg30;
  const { html, charts } = trendsHtml(list, today, range, width, a);
  box.innerHTML = html;
  for (const k of Object.keys(charts)) wireChart($(`#ch-${k}`), charts[k]);
  $('#trendTable').onclick = (ev) => {
    const t = $('#trendTableBox');
    t.hidden = !t.hidden;
    ev.target.textContent = t.hidden ? 'Show as table' : 'Hide table';
    ev.target.setAttribute('aria-expanded', !t.hidden);
  };
}
