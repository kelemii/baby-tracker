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
  return e.data?.method === 'bottle' ? bottleKcal(e.data) : +e.data?.kcal || 0;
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

// How much milk nursing gives isn't known: a day with any has no target to compare with.
function kcalCard(eaten, nursed) {
  const t = nursed ? { why: 'Nursing can\'t be counted, so this is bottles and solids only and there is no target today.' } : kcalTarget();
  const pct = t.kcal ? Math.min(100, Math.round((eaten / t.kcal) * 100)) : 0;
  return `<div class="card kcal">
    <div class="kcal-h"><b>Calories today</b><span><b>${Math.round(eaten)}</b>${t.kcal ? ` / ~${t.kcal}` : ''} kcal</span></div>
    ${t.kcal ? `<div class="bar" role="img" aria-label="${pct}% of the daily target"><i style="width:${pct}%"></i></div>` : ''}
    <div class="muted">${t.why} Estimates only. Check with your pediatrician.</div></div>`;
}

// ---------------------------------------------------------------- solid foods
const foods = () => [...(S.foods || [])].sort((a, b) => String(a.name).localeCompare(String(b.name)));

function foodsSheet(onDone, editing) {
  const list = foods();
  const f = editing === 'new' ? { name: '', unit: 'tbsp', kcal: '' } : list.find((x) => x.id === editing);
  openSheet(`<h3>Solid foods</h3>
    ${f ? `<form id="foodForm" class="card" style="margin-bottom:12px">
        ${F.text('name', 'Food', f.name, 'e.g. Mango puree', true)}
        <div class="two"><label class="field"><span>Per</span><select name="unit">${FOOD_UNITS.map((u) => `<option ${u === f.unit ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
        ${F.num('kcal', 'Calories', f.kcal, 'kcal', 'any', true)}</div>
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
    // the title is the same as the list's: a screen reader starts at the form that opened above it
    if (form) focusText($('.field > span', form));
    if (form) form.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      if (!fd.name.trim() || fd.kcal === '') return toast(flag(form.elements.namedItem(fd.name.trim() ? 'kcal' : 'name'), 'Enter a name and calories'));
      if (form.dataset.busy) return; // a second tap would add the food twice
      form.dataset.busy = '1';
      const item = { id: f.id || `f${Date.now()}`, name: fd.name.trim(), unit: fd.unit, kcal: +fd.kcal };
      try { await saveList(f.id ? list.map((x) => (x.id === f.id ? item : x)) : [...list, item]); foodsSheet(onDone); }
      catch (err) { toast(err.message); delete form.dataset.busy; }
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
  return { wake_window: r[1], nap_min: r[2], naps: r[3], feed_interval: r[4], solid_meals: r[5], bedtime: '19:30', bath: '18:30', rinse_after: 75 };
}
// The plan's settings as whole numbers and clock times. Anything else that was
// stored (they can arrive from another phone) falls back to the default: the
// plan is built from these in loops and they are shown in the page.
const PLAN_RANGES = { wake_window: [10, 600], nap_min: [10, 300], feed_interval: [60, 480], naps: [0, 6], solid_meals: [0, 4], rinse_after: [5, 720] };
function planConfig(b) {
  const d = planDefaults(b), s = b?.settings || {}, c = {};
  for (const k of Object.keys(d)) {
    const v = s[k];
    if (ownKey(PLAN_RANGES, k)) {
      const [lo, hi] = PLAN_RANGES[k], n = typeof v === 'number' || (typeof v === 'string' && v.trim() !== '') ? Number(v) : NaN;
      c[k] = Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n) : d[k];
    } else c[k] = typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d[k];
  }
  return { ...c, defaults: d };
}
const atTime = (day, hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); const d = new Date(day); d.setHours(h || 0, m || 0, 0, 0); return d.getTime(); };
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const hm = (min) => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}` : `${min}m`);

function dayStart(list, day) {
  const s = baby()?.settings?.wake_today;
  if (s && s.date === ymd(day) && typeof s.time === 'string') return { t: atTime(day, s.time), how: 'set by you', manual: true };
  // clock times, not hours after midnight: a day with a clock change is 23 or 25 hours long
  const from = atTime(day, '04:00');
  const woke = list.filter((e) => e.type === 'sleep' && e.end != null && e.end >= from && e.end < atTime(day, '12:00') && e.end - e.start >= 2 * HOUR)
    .sort((a, b) => a.end - b.end)[0];
  if (woke) return { t: woke.end, how: 'woke up' };
  const first = list.filter((e) => (isFeed(e) || e.type === 'diaper') && e.start >= from && e.start < addDays(day, 1)).sort((a, b) => a.start - b.start)[0];
  if (first) return { t: first.start, how: `first ${isFeed(first) ? 'feed' : 'diaper change'}` };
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
    if (a.start >= day && a.start < addDays(day, 1)) items.push({ t: a.start, kind: 'appt', icon: '🩺', label: esc(a.title), sub: esc(a.location || ''), appt: a.id });
  }
  items.push({ t: B, kind: 'bed', icon: '🌙', label: 'Bedtime' });
  return items.sort((a, b) => a.t - b.t);
}

// Link what was logged to the plan. Each logged entry goes to the nearest planned
// item of its kind, if it's closer to that item than halfway to the next one of the
// same kind (at least 45 min, at most 3 h either side). Logged entries that match
// nothing come back as extra rows so the plan still shows them.
const PLAN_KINDS = {
  feed: { is: isMilkFeed, icon: '🍼', extra: 'Extra feed' },
  solids: { is: (e) => e.type === 'feed' && e.data.method === 'solids', icon: '🥣', extra: 'Extra solids' },
  nap: { is: (e) => e.type === 'sleep', icon: '😴', extra: 'Extra nap' },
  bath: { is: (e) => e.type === 'bath', icon: '🛁', extra: 'Bath' },
};
function matchPlan(items, list, W) {
  const extras = [];
  for (const [kind, k] of Object.entries(PLAN_KINDS)) {
    const plan = items.filter((it) => it.kind === kind).sort((a, b) => a.t - b.t);
    const logs = list.filter((e) => k.is(e) && e.start >= W - 30 * MIN);
    const win = plan.map((it, i) => {
      const gaps = [plan[i + 1] && plan[i + 1].t - it.t, plan[i - 1] && it.t - plan[i - 1].t].filter((g) => g > 0);
      const half = gaps.length ? Math.min(...gaps) / 2 : 90 * MIN;
      return Math.min(3 * HOUR, Math.max(45 * MIN, half));
    });
    const pairs = [];
    plan.forEach((it, i) => logs.forEach((e) => { const d = Math.abs(e.start - it.t); if (d <= win[i]) pairs.push([d, it, e]); }));
    pairs.sort((a, b) => a[0] - b[0]);
    const used = new Set();
    for (const [, it, e] of pairs) if (!it.done && !used.has(e.id)) { it.done = e; used.add(e.id); }
    for (const e of logs) if (!used.has(e.id)) extras.push({ t: e.start, kind, icon: k.icon, label: k.extra, done: e, extra: true });
  }
  return extras;
}

const rel = (t) => { const d = t - Date.now(); return Math.abs(d) < MIN ? 'now' : d > 0 ? `in ${fmtDur(d)}` : `${fmtDur(-d)} ago`; };

function upNext(c, W, list, day) {
  const now = Date.now(), B = Math.max(atTime(day, c.bedtime), W + 3 * HOUR);
  const cards = [];
  const milk = list.filter((e) => isMilkFeed(e) && e.start >= W - 30 * MIN).sort((a, b) => b.start - a.start);
  const feedDue = milk[0] ? milk[0].start + c.feed_interval * MIN : W;
  cards.push(['feed', '🍼', 'Next feed', fmtTime(feedDue), feedDue < now ? `due ${rel(feedDue)}` : rel(feedDue)]);
  const asleep = activeOf('sleep');
  if (asleep && openWake(asleep)) cards.push(['sleep', '👀', 'Awake', fmtDur(now - openWake(asleep).start), `woke ${fmtTime(openWake(asleep).start)}`]);
  else if (asleep) cards.push(['sleep', '😴', 'Asleep', fmtDur(now - asleep.start), `since ${fmtTime(asleep.start)}`]);
  else {
    const lastWake = Math.max(W, ...list.filter((e) => e.type === 'sleep' && e.end != null && e.end <= now).map((e) => e.end));
    const napDue = lastWake + c.wake_window * MIN;
    if (napDue < B - 45 * MIN) cards.push(['sleep', '😴', 'Next nap', fmtTime(napDue), napDue < now ? `${fmtDur(now - napDue)} past window` : rel(napDue)]);
    else cards.push(['sleep', '🌙', 'Bedtime', fmtTime(B), rel(B)]);
  }
  const bathed = list.some((e) => e.type === 'bath' && e.start >= day);
  const bath = atTime(day, c.bath);
  cards.push(bathed ? ['bath', '🛁', 'Bath', 'Done', 'logged today'] : ['bath', '🛁', 'Bath', fmtTime(bath), bath < now ? `due ${fmtDur(now - bath)} ago` : rel(bath)]);
  return `<div class="since-grid">${cards.map(([t, i, l, v, s]) => `<button class="card since" data-t="${t}" data-add="${t}"><div class="lbl"><span>${emo(i)} ${l}</span></div><div class="val" style="font-size:18px">${v}</div><div class="sub">${s}</div></button>`).join('')}</div>`;
}

function renderPlan() {
  const b = baby(), c = planConfig(b), day = startOfDay(Date.now()), list = S.today;
  const start = dayStart(list, day);
  const m = ageMonths(b.birth);
  const basis = `Based on typical ranges${m != null ? ` for ${m} month${m === 1 ? '' : 's'}` : ''}: awake about ${hm(c.wake_window)} between naps, ${c.naps} nap${c.naps === 1 ? '' : 's'}, a feed about every ${hm(c.feed_interval)}${c.solid_meals ? `, ${c.solid_meals} solid meal${c.solid_meals === 1 ? '' : 's'}` : ''}. Every baby is different, so follow their cues.`;
  if (!start) {
    // A time worth offering: a wake-up logged today that the rule above didn't count
    // (before 4 AM, or after a short sleep), or else the time set by hand last time.
    const woke = S.last?.sleep?.end, before = b.settings?.wake_today;
    const offer = woke && woke >= day && woke <= Date.now() ? [toInput(woke).slice(11), `Woke at ${fmtTime(woke)}`]
      : before && typeof before.time === 'string' && /^\d\d:\d\d$/.test(before.time) && before.date !== ymd(day) ? [before.time, `Same as last time: ${fmtTime(atTime(day, before.time))}`] : null;
    paint('plan', `<div class="card" style="margin-top:8px;text-align:center;padding:24px 18px">
      <div style="font-size:40px" aria-hidden="true">☀️</div><h3 style="margin:6px 0">Start today's plan</h3>
      <p class="muted">The plan starts when the day does: the end of the overnight sleep, or the first feed or diaper change after 4 AM. Log one of those, or set the time.</p>
      <button class="btn primary block" id="startNow">Day started now</button>
      ${offer ? `<button class="btn block" id="startOffer" style="margin-top:8px">${esc(offer[1])}</button>` : ''}
      <button class="btn block" id="startAt" style="margin-top:8px">Pick a time</button></div>
      <p class="muted" style="margin:14px 4px">${basis}</p>
      <button class="btn block" id="adjust">Adjust plan settings</button>`);
    $('#startNow').onclick = () => setDayStart(toInput(Date.now()).slice(11));
    if (offer) $('#startOffer').onclick = () => setDayStart(offer[0]);
    $('#startAt').onclick = dayStartSheet;
    $('#adjust').onclick = planSettingsSheet;
    return;
  }
  const planned = buildPlan(c, start.t, day);
  const extras = matchPlan(planned, list, start.t);
  const now = Date.now();
  const next = planned.find((it) => !it.done && it.t >= now - 15 * MIN && it.kind !== 'wake');
  // logged items move to the time they actually happened
  const at = (it) => (it.done ? it.done.start : it.t);
  const items = [...planned, ...extras].sort((a, b) => at(a) - at(b));
  const add = { feed: 'feed', solids: 'solids', nap: 'sleep', bath: 'bath' };
  paint('plan', `
    <div class="card daystart" style="margin-top:8px"><div><div class="muted">Day started</div><b>${fmtTime(start.t)}</b> <span class="muted">· ${start.how}</span></div>
      <button class="btn small" id="changeStart" aria-label="Change when the day started">Change</button></div>
    <h2>Up next</h2>${upNext(c, start.t, list, day)}
    <h2>Today's plan</h2>
    <div class="card plan">${items.map((it) => {
      const cls = it.done || it.kind === 'wake' ? 'done' : it === next ? 'next' : it.t < now ? 'past' : '';
      const status = it.kind === 'wake' ? '' : it.done ? (it.done.end == null ? `${emo('●')} now` : `${emo('✓')} logged`) : it === next ? 'Next' : it.t < now ? 'not logged' : '';
      const act = it.appt ? `data-appt-open="${it.appt}"` : add[it.kind] && !it.done ? `data-add="${add[it.kind]}"` : it.done ? `data-edit="${it.done.id}"` : '';
      const d = it.done;
      // logged: show the real time (and real nap end), plus what was planned and what was logged
      const t1 = d ? d.start : it.t;
      const t2 = d ? (it.kind === 'nap' ? (d.end == null ? 'now' : fmtTime(d.end)) : null) : it.end && fmtTime(it.end);
      const sub = d ? [!it.extra && Math.abs(d.start - it.t) >= MIN && `planned ${fmtTime(it.t)}`, esc(describe(d).det)].filter(Boolean).join(' · ') : it.sub;
      // a row that opens nothing ("Day starts", "Bedtime") is not a button
      const tag = act ? 'button' : 'div';
      return `<${tag} class="prow ${cls} ${it.kind === 'appt' ? 'appt' : ''}" ${act}>
        <span class="pt">${fmtTime(t1)}${t2 ? `<br><small>– ${t2}</small>` : ''}</span><span class="ic" aria-hidden="true">${it.icon}</span>
        <span class="main"><span class="ttl">${it.label}</span>${sub ? `<small>${sub}</small>` : ''}</span><span class="st">${status}</span></${tag}>`;
    }).join('')}</div>
    <p class="muted" style="margin:12px 4px">${basis}</p>
    <button class="btn block" id="adjust">Adjust plan settings</button>`);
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
  openSheet(`<h3><span>${emo('☀️')} When did the day start?</span></h3>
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
  openSheet(`<form><h3><span>${emo('🗓️')} Plan settings</span></h3>
    <div class="two">${tf('bedtime', 'Bedtime')}${tf('bath', 'Bath time')}</div>
    <div class="two">${nf('wake_window', 'Awake between naps', 'min')}${nf('nap_min', 'Nap length', 'min')}</div>
    <div class="two">${nf('naps', 'Naps per day', 'naps')}${nf('feed_interval', 'Feed every', 'min')}</div>
    <div class="two">${nf('solid_meals', 'Solid meals per day', 'meals')}${nf('rinse_after', 'Rinse bottle after', 'min')}</div>
    <p class="muted">Leave a box empty to use the default for ${esc(b.name)}'s age. Bath time also sets when the Home Assistant bath reminder turns on, and the rinse time sets when the bottle-rinse reminder turns on after a bottle.</p>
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

// ---------------------------------------------------------------- bottle rinse reminder
// Due `rinse_after` minutes (default 75) after the last bottle, until marked rinsed
// or another bottle is logged. Matches binary_sensor.<name>_rinse_bottle.
function rinseDue() {
  const b = baby(), bot = S.last.bottle;
  if (!b || !bot) return null;
  const s = b.settings || {};
  const due = bot.start + (+s.rinse_after || planDefaults(b).rinse_after) * MIN;
  if (Date.now() < due || (s.rinsed_at && s.rinsed_at >= bot.start)) return null;
  return due;
}
function rinseCard() {
  const due = rinseDue();
  if (!due) return '';
  return `<div class="card rinse-card"><span class="ic" aria-hidden="true">🧽</span>
    <span class="main"><span class="ttl">Rinse the bottle</span>
      <span class="det">Due since ${fmtTime(due)} · ${fmtDur(Date.now() - due)} ago</span></span>
    <button type="button" class="btn small primary" id="rinsedBtn" aria-label="Done: the bottle is rinsed">Done</button></div>`;
}
async function markRinsed() {
  const b = baby();
  try { b.settings = await api('PUT', `schedule/${b.id}`, { rinsed_at: Date.now() }); render(); toast('Bottle rinsed'); }
  catch (err) { toast(err.message); }
}

// ---------------------------------------------------------------- morning pet feeding
// Shown on Home from 3 hours before the pet's feeding time until it's marked fed that
// day. The iPhone app sends the reminder at that time (and again an hour later), and the
// same for a second feeding some hours after the first.
const petName = () => S.prefs.pet_name || 'the pet';
function petDue() {
  const t = S.prefs.pet_time;
  if (!t) return null;
  const today = startOfDay(Date.now()), at = atTime(today, t);
  if (Date.now() < at - 3 * HOUR || (S.prefs.pet_fed_at || 0) >= today) return null;
  return at;
}
// The second feeding: a set number of hours after the first was marked fed. Shown from
// 3 hours before it is due until it is marked, or until the next morning's card takes over.
function petDue2() {
  const p = S.prefs, hours = +p.pet_again_hours, fed = +p.pet_fed_at || 0;
  if (!p.pet_time || !(hours >= 1 && hours <= 23) || !fed || (+p.pet_fed2_at || 0) >= fed) return null;
  const at = fed + hours * HOUR, until = atTime(addDays(startOfDay(fed), 1), p.pet_time) - 3 * HOUR;
  if (at >= until || Date.now() < at - 3 * HOUR || Date.now() >= until) return null;
  return at;
}
function petCard() {
  const card = (at, again) => {
    const late = Date.now() >= at;
    return `<div class="card rinse-card pet-card"><span class="ic" aria-hidden="true">🐾</span>
    <span class="main"><span class="ttl">Feed ${esc(petName())}${again ? ' again' : ''}</span>
      <span class="det">${late ? `Due since ${fmtTime(at)} · ${fmtDur(Date.now() - at)} ago` : `${again ? 'Second feeding' : 'Reminder'} at ${fmtTime(at)}`}</span></span>
    <button type="button" class="btn small primary" id="${again ? 'petFed2Btn' : 'petFedBtn'}" aria-label="Fed: ${esc(petName())} has eaten${again ? ' again' : ''}">Fed</button></div>`;
  };
  const first = petDue(), second = petDue2();
  return (first ? card(first, false) : '') + (second ? card(second, true) : '');
}
async function markPetFed(again) {
  try { S.prefs = cleanPrefs(await api('PUT', 'prefs', { [again === true ? 'pet_fed2_at' : 'pet_fed_at']: Date.now() })); render(); toast(`${cap1(petName())} fed`); }
  catch (err) { toast(err.message); }
}
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);
