'use strict';
/* Calories, the solid-food list and the day plan. Uses helpers from app.js. */

// ---------------------------------------------------------------- age
function ageMonths(birth, at = Date.now()) {
  if (!birth) return null;
  const b = new Date(birth + 'T00:00:00'), n = new Date(at);
  let m = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth();
  if (n.getDate() < b.getDate()) m--;
  return Math.max(0, m);
}

// ---------------------------------------------------------------- calories
const FOOD_UNITS = ['tbsp', 'tsp', 'oz', 'g', 'cup', 'piece', 'pouch', 'jar'];
const kcalFmt = (k) => `${Math.round(k)} kcal`;

function bottleKcal(d) {
  if (!d || d.method !== 'bottle' || !d.amount) return 0;
  const f = +P().formula_kcal_oz || 20, b = +P().breastmilk_kcal_oz || 20;
  const per = d.contents === 'breastmilk' ? b : d.contents === 'mixed' ? (f + b) / 2 : f;
  return (d.amount / OZ) * per;
}
function entryKcal(e) {
  if (e.type !== 'feed') return 0;
  return e.data.method === 'bottle' ? bottleKcal(e.data) : +e.data.kcal || 0;
}
const kcalIn = (list, from, to) => list.filter((e) => e.start >= from && e.start < to).reduce((a, e) => a + entryKcal(e), 0);

/* Estimated energy requirement (US Institute of Medicine, 2005), from weight in kg and age:
   0–2 months: 89×kg − 100 + 175 · 3–5 months: +56 · 6–11 months: +22 · 12–35 months: +20 */
function kcalTarget() {
  const b = baby(), w = S.last.weight;
  if (!b?.birth) return { why: 'Add a birth date (Settings → Babies) to see a daily target.' };
  if (!w) return { why: 'Log a weight (Growth) to see a daily target.' };
  const m = ageMonths(b.birth), kg = w.data.weight / 1000;
  const extra = m < 3 ? 175 : m < 6 ? 56 : m < 12 ? 22 : m < 36 ? 20 : null;
  if (extra == null) return { why: 'The daily target only covers ages under 3.' };
  const old = Date.now() - w.start > 30 * DAY;
  return {
    kcal: Math.round(89 * kg - 100 + extra),
    why: `Estimate from ${esc(b.name)}'s weight (${weight(w.data.weight)}, ${new Date(w.start).toLocaleDateString([], { month: 'short', day: 'numeric' })}) and age.${old ? ' That weight is over a month old; log a new one for a better estimate.' : ''}`,
  };
}

function kcalCard(eaten) {
  const t = kcalTarget();
  const pct = t.kcal ? Math.min(100, Math.round((eaten / t.kcal) * 100)) : 0;
  return `<div class="card kcal">
    <div class="kcal-h"><b>Calories today</b><span><b>${Math.round(eaten)}</b>${t.kcal ? ` / ~${t.kcal}` : ''} kcal</span></div>
    ${t.kcal ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
    <div class="muted">${t.why} Estimates only. Check with your pediatrician.</div></div>`;
}

// ---------------------------------------------------------------- solid foods
const foods = () => [...(S.foods || [])].sort((a, b) => a.name.localeCompare(b.name));

function itemRow(it = {}) {
  const known = foods().find((f) => f.id === it.food_id);
  const other = !!it.name && !known;
  const opts = foods().map((f) => `<option value="${esc(f.id)}" ${known?.id === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('');
  return `<div class="item-row card">
    <div class="ir1"><select class="i-food"><option value="">Choose a food…</option>${opts}<option value="__other" ${other ? 'selected' : ''}>Other…</option></select>
      <button type="button" class="x" aria-label="Remove">×</button></div>
    <div class="ir2 i-known" ${other ? 'hidden' : ''}><div class="unit"><input type="number" class="i-amt" inputmode="decimal" step="any" min="0" placeholder="Amount" value="${other ? '' : esc(it.amount ?? '')}"><em class="i-unit">${esc(known?.unit || '')}</em></div><span class="i-kcal"></span></div>
    <div class="ir2 i-other" ${other ? '' : 'hidden'}><input type="text" class="i-name" placeholder="Food" value="${other ? esc(it.name) : ''}">
      <input type="text" class="i-oamt" placeholder="Amount" value="${other ? esc([it.amount, it.unit].filter(Boolean).join(' ')) : ''}">
      <div class="unit"><input type="number" class="i-okcal" inputmode="decimal" step="any" min="0" placeholder="kcal" value="${other ? esc(it.kcal ? Math.round(it.kcal) : '') : ''}"><em>kcal</em></div></div>
  </div>`;
}

function readItems(el) {
  return $$('.item-row', el).map((r) => {
    const id = $('.i-food', r).value;
    if (id === '__other') {
      const name = $('.i-name', r).value.trim(); if (!name) return null;
      return { name, amount: $('.i-oamt', r).value.trim() || null, unit: null, kcal: +$('.i-okcal', r).value || 0 };
    }
    const f = foods().find((x) => x.id === id); if (!f) return null;
    const amt = +$('.i-amt', r).value || 0;
    return { food_id: f.id, name: f.name, amount: amt, unit: f.unit, kcal: Math.round(amt * f.kcal * 10) / 10 };
  }).filter(Boolean);
}

function wireItems(el) {
  const update = () => {
    for (const r of $$('.item-row', el)) {
      const id = $('.i-food', r).value, f = foods().find((x) => x.id === id);
      $('.i-known', r).hidden = id === '__other';
      $('.i-other', r).hidden = id !== '__other';
      $('.i-unit', r).textContent = f?.unit || '';
      $('.i-kcal', r).textContent = f ? `${kcalFmt((+$('.i-amt', r).value || 0) * f.kcal)}` : '';
    }
    const total = readItems(el).reduce((a, i) => a + i.kcal, 0);
    $('#itemsTotal', el).textContent = `≈ ${kcalFmt(total)}`;
  };
  $('#items', el).addEventListener('input', update);
  $('#items', el).addEventListener('change', update);
  $('#items', el).addEventListener('click', (ev) => {
    if (!ev.target.classList.contains('x')) return;
    ev.target.closest('.item-row').remove();
    if (!$('.item-row', el)) $('#items', el).insertAdjacentHTML('beforeend', itemRow());
    update();
  });
  $('#addItem', el).onclick = () => { $('#items', el).insertAdjacentHTML('beforeend', itemRow()); update(); };
  update();
}

function solidsBody(entry) {
  const d = entry?.data || {};
  const items = d.items?.length ? d.items : d.food ? [{ name: d.food, amount: d.amount, kcal: d.kcal }] : [{}];
  return `<div class="field"><span>Foods</span><div id="items">${items.map(itemRow).join('')}</div>
    <div class="items-foot"><button type="button" class="link" id="addItem">+ Add another food</button><b id="itemsTotal"></b></div>
    <button type="button" class="link small-link" id="editFoods">Edit food list and calories</button></div>`;
}

function foodsSheet(onDone, editing) {
  const list = foods();
  const f = editing === 'new' ? { name: '', unit: 'tbsp', kcal: '' } : list.find((x) => x.id === editing);
  openSheet(`<h3>Solid foods</h3>
    ${f ? `<form id="foodForm" class="card" style="margin-bottom:12px">
        ${F.text('name', 'Food', f.name, 'e.g. Mango puree')}
        <div class="two"><label class="field"><span>Per</span><select name="unit">${FOOD_UNITS.map((u) => `<option ${u === f.unit ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
        ${F.num('kcal', 'Calories', f.kcal, 'kcal')}</div>
        <div class="sheet-foot" style="margin-top:4px">${f.id ? '<button type="button" class="btn danger" id="foodDel">Delete</button>' : '<button type="button" class="btn" id="foodCancel">Cancel</button>'}<button class="btn primary">Save food</button></div>
      </form>` : `<button class="btn primary block" id="foodNew">+ Add a food</button>`}
    <p class="muted">Calories are typical values for plain foods. Check labels and adjust them to match what you serve.</p>
    <div class="card">${list.map((x) => `<button class="settings-row food-row" data-food="${esc(x.id)}"><span>${esc(x.name)}</span><span class="muted">${+x.kcal} kcal / ${esc(x.unit)}</span></button>`).join('') || '<div class="empty">No foods yet</div>'}</div>
    <div class="sheet-foot"><button class="btn block" id="foodsDone">Done</button></div>`, (el) => {
    const saveList = async (next) => { S.foods = await api('PUT', 'foods', { foods: next }); };
    $$('[data-food]', el).forEach((b) => (b.onclick = () => foodsSheet(onDone, b.dataset.food)));
    $('#foodsDone', el).onclick = () => (onDone ? onDone() : closeSheet());
    if ($('#foodNew', el)) $('#foodNew', el).onclick = () => foodsSheet(onDone, 'new');
    if ($('#foodCancel', el)) $('#foodCancel', el).onclick = () => foodsSheet(onDone);
    if ($('#foodDel', el)) $('#foodDel', el).onclick = async () => { await saveList(list.filter((x) => x.id !== f.id)); foodsSheet(onDone); };
    const form = $('#foodForm', el);
    if (form) form.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      if (!fd.name.trim() || fd.kcal === '') return toast('Enter a name and calories');
      const item = { id: f.id || `f${Date.now()}`, name: fd.name.trim(), unit: fd.unit, kcal: +fd.kcal };
      try { await saveList(f.id ? list.map((x) => (x.id === f.id ? item : x)) : [...list, item]); foodsSheet(onDone); }
      catch (err) { toast(err.message); }
    };
  });
}

// ---------------------------------------------------------------- day plan
// [under age in months, awake between naps (min), nap length (min), naps, feed every (min), solid meals]
// Typical ranges from common wake-window and feeding guidance; every baby differs.
const AGE_PLAN = [
  [1, 50, 60, 5, 150, 0], [3, 75, 60, 4, 180, 0], [6, 105, 75, 3, 210, 0],
  [9, 150, 75, 3, 240, 2], [12, 195, 90, 2, 240, 3], [15, 225, 90, 2, 240, 3], [Infinity, 300, 120, 1, 240, 3],
];
function planDefaults(b) {
  const m = ageMonths(b?.birth) ?? 2;
  const r = AGE_PLAN.find((x) => m < x[0]);
  return { wake_window: r[1], nap_min: r[2], naps: r[3], feed_interval: r[4], solid_meals: r[5], bedtime: '19:30', bath: '18:30' };
}
function planConfig(b) {
  const d = planDefaults(b), s = b?.settings || {};
  const c = Object.fromEntries(Object.keys(d).map((k) => [k, s[k] ?? d[k]]));
  return { ...c, defaults: d };
}
const atTime = (day, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const d = new Date(day); d.setHours(h, m, 0, 0); return d.getTime(); };
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hm = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}` : `${min}m`);

function dayStart(list, day) {
  const s = baby()?.settings?.wake_today;
  if (s && s.date === ymd(day)) return { t: atTime(day, s.time), how: 'set by you', manual: true };
  const from = day + 4 * HOUR;
  const woke = list.filter((e) => e.type === 'sleep' && e.end != null && e.end >= from && e.end < day + 12 * HOUR && e.end - e.start >= 2 * HOUR)
    .sort((a, b) => a.end - b.end)[0];
  if (woke) return { t: woke.end, how: 'woke up' };
  const first = list.filter((e) => ['feed', 'diaper'].includes(e.type) && e.start >= from && e.start < day + DAY).sort((a, b) => a.start - b.start)[0];
  if (first) return { t: first.start, how: `first ${first.type === 'feed' ? 'feed' : 'diaper change'}` };
  return null;
}

function buildPlan(c, W, day) {
  let B = atTime(day, c.bedtime);
  if (B < W + 3 * HOUR) B = W + 12 * HOUR;
  const items = [{ t: W, kind: 'wake', icon: '☀️', label: 'Day starts' }];
  let t = W;
  for (let n = 1; n <= c.naps; n++) {
    const s = t + c.wake_window * MIN, e = s + c.nap_min * MIN;
    if (e + c.wake_window * 0.75 * MIN > B) break;
    items.push({ t: s, end: e, kind: 'nap', icon: '😴', label: `Nap ${n}`, sub: `about ${hm(c.nap_min)}` });
    t = e;
  }
  const lastFeed = B - 30 * MIN;
  for (let f = W; f < lastFeed - 60 * MIN; f += c.feed_interval * MIN) items.push({ t: f, kind: 'feed', icon: '🍼', label: 'Feed + diaper' });
  items.push({ t: lastFeed, kind: 'feed', icon: '🍼', label: 'Bedtime feed + diaper' });
  const mealTimes = [W + 60 * MIN, atTime(day, '12:00'), atTime(day, '17:00'), atTime(day, '15:00')];
  const mealNames = ['Breakfast (solids)', 'Lunch (solids)', 'Dinner (solids)', 'Snack (solids)'];
  const pick = { 1: [0], 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 3, 2] }[c.solid_meals] || [];
  for (const i of pick) if (mealTimes[i] > W && mealTimes[i] < B - 60 * MIN) items.push({ t: mealTimes[i], kind: 'solids', icon: '🥣', label: mealNames[i] });
  const bath = atTime(day, c.bath);
  if (bath > W && bath < B) items.push({ t: bath, kind: 'bath', icon: '🛁', label: 'Bath' });
  for (const a of S.appointments || []) {
    if (a.start >= day && a.start < day + DAY) items.push({ t: a.start, kind: 'appt', icon: '🩺', label: esc(a.title), sub: esc(a.location || ''), appt: a.id });
  }
  items.push({ t: B, kind: 'bed', icon: '🌙', label: 'Bedtime' });
  return items.sort((a, b) => a.t - b.t);
}

function matchPlan(items, list) {
  const used = new Set();
  const is = {
    feed: (e) => e.type === 'feed' && e.data.method === 'bottle',
    solids: (e) => e.type === 'feed' && e.data.method === 'solids',
    nap: (e) => e.type === 'sleep', bath: (e) => e.type === 'bath',
  };
  for (const it of items) {
    if (!is[it.kind]) continue;
    const win = (it.kind === 'bath' ? 90 : 45) * MIN;
    const hit = list.filter((e) => is[it.kind](e) && !used.has(e.id) && Math.abs(e.start - it.t) <= win)
      .sort((a, b) => Math.abs(a.start - it.t) - Math.abs(b.start - it.t))[0];
    if (hit) { it.done = hit; used.add(hit.id); }
  }
}

const rel = (t) => { const d = t - Date.now(); return Math.abs(d) < MIN ? 'now' : d > 0 ? `in ${fmtDur(d)}` : `${fmtDur(-d)} ago`; };

function upNext(c, W, list, day) {
  const now = Date.now(), B = Math.max(atTime(day, c.bedtime), W + 3 * HOUR);
  const cards = [];
  const bottles = list.filter((e) => e.type === 'feed' && e.data.method === 'bottle' && e.start >= W - 30 * MIN).sort((a, b) => b.start - a.start);
  const feedDue = bottles[0] ? bottles[0].start + c.feed_interval * MIN : W;
  cards.push(['feed', '🍼 Next feed', fmtTime(feedDue), feedDue < now ? `due ${rel(feedDue)}` : rel(feedDue)]);
  const asleep = activeOf('sleep');
  if (asleep) cards.push(['sleep', '😴 Asleep', fmtDur(now - asleep.start), `since ${fmtTime(asleep.start)}`]);
  else {
    const lastWake = Math.max(W, ...list.filter((e) => e.type === 'sleep' && e.end != null && e.end <= now).map((e) => e.end));
    const napDue = lastWake + c.wake_window * MIN;
    if (napDue < B - 45 * MIN) cards.push(['sleep', '😴 Next nap', fmtTime(napDue), napDue < now ? `${fmtDur(now - napDue)} past window` : rel(napDue)]);
    else cards.push(['sleep', '🌙 Bedtime', fmtTime(B), rel(B)]);
  }
  const bathed = list.some((e) => e.type === 'bath' && e.start >= day);
  const bath = atTime(day, c.bath);
  cards.push(bathed ? ['bath', '🛁 Bath', 'Done', 'logged today'] : ['bath', '🛁 Bath', fmtTime(bath), bath < now ? `due ${fmtDur(now - bath)} ago` : rel(bath)]);
  return `<div class="since-grid">${cards.map(([t, l, v, s]) => `<button class="card since" data-t="${t}" data-add="${t}"><div class="lbl">${l}</div><div class="val" style="font-size:18px">${v}</div><div class="sub">${s}</div></button>`).join('')}</div>`;
}

function renderPlan() {
  const b = baby(), c = planConfig(b), day = startOfDay(Date.now()), list = S.today;
  const start = dayStart(list, day);
  const m = ageMonths(b.birth);
  const basis = `Based on typical ranges${m != null ? ` for ${m} month${m === 1 ? '' : 's'}` : ''}: awake about ${hm(c.wake_window)} between naps, ${c.naps} nap${c.naps === 1 ? '' : 's'}, a feed about every ${hm(c.feed_interval)}${c.solid_meals ? `, ${c.solid_meals} solid meal${c.solid_meals === 1 ? '' : 's'}` : ''}. Every baby is different, so follow their cues.`;
  if (!start) {
    $('#view').innerHTML = `<div class="card" style="margin-top:8px;text-align:center;padding:24px 18px">
      <div style="font-size:40px">☀️</div><h3 style="margin:6px 0">Start today's plan</h3>
      <p class="muted">The plan starts when the day does: the end of the overnight sleep, or the first feed or diaper change after 4 AM. Log one of those, or set the time.</p>
      <button class="btn primary block" id="startNow">Day started now</button>
      <button class="btn block" id="startAt" style="margin-top:8px">Pick a time</button></div>
      <p class="muted" style="margin:14px 4px">${basis}</p>
      <button class="btn block" id="adjust">Adjust plan settings</button>`;
    $('#startNow').onclick = () => setDayStart(toInput(Date.now()).slice(11));
    $('#startAt').onclick = dayStartSheet;
    $('#adjust').onclick = planSettingsSheet;
    return;
  }
  const items = buildPlan(c, start.t, day);
  matchPlan(items, list);
  const now = Date.now();
  const next = items.find((it) => !it.done && it.t >= now - 15 * MIN && it.kind !== 'wake');
  const add = { feed: 'feed', solids: 'solids', nap: 'sleep', bath: 'bath' };
  $('#view').innerHTML = `
    <div class="card daystart" style="margin-top:8px"><div><div class="muted">Day started</div><b>${fmtTime(start.t)}</b> <span class="muted">· ${start.how}</span></div>
      <button class="btn small" id="changeStart">Change</button></div>
    <h2>Up next</h2>${upNext(c, start.t, list, day)}
    <h2>Today's plan</h2>
    <div class="card plan">${items.map((it) => {
      const cls = it.done || it.kind === 'wake' ? 'done' : it === next ? 'next' : it.t < now ? 'past' : '';
      const status = it.kind === 'wake' ? '' : it.done ? `✓ logged ${fmtTime(it.done.start)}` : it === next ? 'Next' : it.t < now ? 'not logged' : '';
      const act = it.appt ? `data-appt-open="${it.appt}"` : add[it.kind] && !it.done ? `data-add="${add[it.kind]}"` : it.done ? `data-edit="${it.done.id}"` : '';
      return `<button class="prow ${cls} ${it.kind === 'appt' ? 'appt' : ''}" ${act}>
        <span class="pt">${fmtTime(it.t)}${it.end ? `<br><small>– ${fmtTime(it.end)}</small>` : ''}</span><span class="ic">${it.icon}</span>
        <span class="main"><span class="ttl">${it.label}</span>${it.sub ? `<small>${it.sub}</small>` : ''}</span><span class="st">${status}</span></button>`;
    }).join('')}</div>
    <p class="muted" style="margin:12px 4px">${basis}</p>
    <button class="btn block" id="adjust">Adjust plan settings</button>`;
  $('#changeStart').onclick = dayStartSheet;
  $('#adjust').onclick = planSettingsSheet;
}

async function setDayStart(time) {
  const b = baby();
  b.settings = await api('PUT', `schedule/${b.id}`, { wake_today: time ? { date: ymd(Date.now()), time } : null });
  closeSheet(); render();
}

function dayStartSheet() {
  const manual = baby()?.settings?.wake_today?.date === ymd(Date.now());
  openSheet(`<h3>☀️ When did the day start?</h3>
    <label class="field"><span>Time</span><input type="time" id="dsTime" value="${toInput(Date.now()).slice(11)}"></label>
    <div class="sheet-foot">${manual ? '<button class="btn" id="dsAuto">Use logged data</button>' : '<button class="btn" data-close>Cancel</button>'}<button class="btn primary" id="dsSave">Save</button></div>`, (el) => {
    $$('[data-close]', el).forEach((x) => (x.onclick = closeSheet));
    $('#dsSave', el).onclick = () => setDayStart($('#dsTime', el).value);
    if ($('#dsAuto', el)) $('#dsAuto', el).onclick = () => setDayStart(null);
  });
}

function planSettingsSheet() {
  const b = baby(), d = planDefaults(b), s = b.settings || {};
  const tf = (k, label) => `<label class="field"><span>${label}</span><input type="time" name="${k}" value="${esc(s[k] || d[k])}"></label>`;
  const nf = (k, label, unit) => `<label class="field"><span>${label} <small class="muted">(default ${d[k]})</small></span><div class="unit"><input type="number" inputmode="numeric" name="${k}" min="0" value="${esc(s[k] ?? '')}" placeholder="${d[k]}"><em>${unit}</em></div></label>`;
  openSheet(`<form><h3>🗓️ Plan settings</h3>
    <div class="two">${tf('bedtime', 'Bedtime')}${tf('bath', 'Bath time')}</div>
    <div class="two">${nf('wake_window', 'Awake between naps', 'min')}${nf('nap_min', 'Nap length', 'min')}</div>
    <div class="two">${nf('naps', 'Naps per day', 'naps')}${nf('feed_interval', 'Feed every', 'min')}</div>
    ${nf('solid_meals', 'Solid meals per day', 'meals')}
    <p class="muted">Leave a box empty to use the default for ${esc(b.name)}'s age. Bath time also sets when the Home Assistant bath reminder turns on.</p>
    <div class="sheet-foot"><button type="button" class="btn" id="psReset">Reset all</button><button class="btn primary">Save</button></div></form>`, (el) => {
    const form = $('form', el);
    const send = async (body) => {
      try { b.settings = await api('PUT', `schedule/${b.id}`, body); closeSheet(); render(); toast('Plan updated'); }
      catch (err) { toast(err.message); }
    };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      for (const k of ['bedtime', 'bath']) if (fd[k] === d[k]) fd[k] = null;
      for (const [k, v] of Object.entries(fd)) if (v === '') fd[k] = null;
      send(fd);
    };
    $('#psReset', el).onclick = () => send(Object.fromEntries(Object.keys(d).map((k) => [k, null])));
  });
}
