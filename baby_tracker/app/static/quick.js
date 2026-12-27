'use strict';
/* Quick options: touch and hold a large Log button on Home (or right-click it) and pick
   what to log. It is logged at once, for now, and can be undone. A tap still opens
   the form. What Bottle and Solids offer is set per child, under Settings, in the
   child's plan settings: `quick_bottles` ([{ amount in mL, contents }], one or two;
   not stored means the two latest different ones) and `quick_solids` ("recent", or the
   names of the foods chosen; not stored means the most common). Uses helpers from
   app.js, solids.js and medicine.js. */

const QUICK_FOODS = 5, MAX_QUICK_FOODS = 10; // offered by itself; that can be chosen (as in server.py)
const HOLD_MS = 500;

// ---------------------------------------------------------------- what to offer
const feedsOfLast = async (days) => (await entries(Date.now() - days * DAY, null, 'feed')).filter((e) => e.data && e.end != null);

// The latest bottles that are not much the same: other contents, or 10 mL or more apart.
function differentBottles(list, n = 2) {
  const out = [];
  for (const e of list) {
    const { method, amount, contents } = e.data;
    if (method !== 'bottle' || !(+amount > 0) || !ownKey(CONTENTS, contents)) continue;
    if (!out.some((b) => b.contents === contents && Math.abs(b.amount - amount) < 10)) out.push({ amount: +amount, contents, last: e.start });
    if (out.length === n) break;
  }
  return out;
}
async function recentBottles() {
  const near = differentBottles(await feedsOfLast(30));
  return near.length === 2 ? near : differentBottles(await feedsOfLast(365));
}

// Every food in these feeds: how often it was logged, and how it was the last time.
function foodsIn(list) {
  const out = new Map();
  for (const e of list) { // newest first
    if (e.data.method !== 'solids') continue;
    for (const it of solidItems(e.data).length ? solidItems(e.data) : e.data.food ? [{ name: e.data.food, amount: e.data.amount, kcal: e.data.kcal }] : []) {
      const key = foodKey(it.name);
      if (!key) continue;
      const f = out.get(key);
      if (f) f.count++; else out.set(key, { name: String(it.name).trim(), count: 1, last: e.start, item: it });
    }
  }
  return out;
}
const commonFirst = (foods) => [...foods.values()].sort((a, b) => b.count - a.count || b.last - a.last);
async function quickFoods(set) {
  const chosen = Array.isArray(set) ? set : null;
  let foods = foodsIn(await feedsOfLast(30));
  if (chosen ? !chosen.every((n) => foods.has(foodKey(n))) : foods.size < QUICK_FOODS) foods = foodsIn(await feedsOfLast(365));
  if (chosen) return chosen.map((name) => foods.get(foodKey(name)) || { name, item: {} });
  return (set === 'recent' ? [...foods.values()] : commonFirst(foods)).slice(0, QUICK_FOODS);
}
// a food as it is logged again: the portion and calories served last time, taken as all eaten
function foodAgain({ name, item }) {
  const kcal = +item.kcal > 0 ? +item.kcal : null;
  return { name, amount: item.amount ?? null, unit: item.unit ?? null, ...(+item.tsp > 0 ? { tsp: +item.tsp } : {}), kcal };
}

// Each option: what it says, a line under it, and the entry it logs.
const bottleOption = (b) => ({
  icon: '🍼', label: `${vol(b.amount)} ${CONTENTS[b.contents]}`, sub: b.last ? `Last given ${ago(b.last)}` : kcalFmt(bottleKcal({ method: 'bottle', ...b })),
  entry: { type: 'feed', data: { method: 'bottle', contents: b.contents, amount: b.amount } },
});
const foodOption = (f) => {
  const it = foodAgain(f);
  return {
    icon: '🥣', label: f.name, sub: [portionKey(it.amount, it.unit), it.kcal && kcalFmt(it.kcal)].filter(Boolean).join(' · ') || 'No portion or calories saved',
    entry: { type: 'feed', data: { method: 'solids', items: [it], kcal: eatenTotal([it]), food: f.name } },
  };
};
const QUICK = {
  nursing: { title: 'Start nursing', timer: true, options: () => Object.entries(SIDES).map(([side, l]) => ({ icon: '🤱', label: `Start ${l.toLowerCase()}`, said: `Nursing started on the ${side}`, side, entry: { type: 'nursing' } })) },
  bottle: { title: 'Log a bottle now', none: 'No bottles logged yet.', options: async (set) => (Array.isArray(set.quick_bottles) ? set.quick_bottles : await recentBottles()).map(bottleOption) },
  solids: { title: 'Log solids now', none: 'No solids logged yet.', options: async (set) => (await quickFoods(set.quick_solids)).map(foodOption) },
  diaper: { title: 'Log a diaper now', options: () => ['wet', 'dirty', 'mixed'].map((kind) => ({ icon: DIAPER[kind][0], label: DIAPER[kind][1], entry: { type: 'diaper', data: { kind } } })) },
  sleep: { title: 'Start a sleep', timer: true, options: () => [{ icon: '😴', label: 'Start sleep', said: 'Sleep started', entry: { type: 'sleep', data: {} } }] },
};

// ---------------------------------------------------------------- the sheet
async function quickSheet(key) {
  const q = QUICK[key], b = baby();
  if (!q || !b) return;
  if (b.readonly) return toast('You can view this log, but not change it');
  const running = q.timer && activeOf(key);
  openSheet(`<h3>${q.title}</h3><div class="quick-list" id="quickList"></div>
    <div class="sheet-foot"><button type="button" class="btn" id="quickForm">${running ? 'Open it' : 'More details…'}</button></div>`);
  const box = $('#quickList');
  $('#quickForm').onclick = () => { closeSheet(); openAdd(key); };
  if (running) { box.innerHTML = `<p class="muted">${esc(b.name)} is already ${key === 'sleep' ? 'asleep' : 'nursing'}, since ${fmtTime(running.start)}.</p>`; return; }
  let list = q.options(b.settings || {});
  if (list instanceof Promise) {
    box.innerHTML = '<div class="empty">Loading…</div>';
    try { list = await list; } catch (err) { if (box.isConnected) box.innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
    if (!box.isConnected) return; // closed, or another sheet meanwhile
  }
  box.innerHTML = list.length ? list.map((o, i) => `<button type="button" class="btn block quick-opt" data-opt="${i}">
      <span class="ic" aria-hidden="true">${o.icon}</span><span><b>${esc(o.label)}</b>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</span></button>`).join('')
    : `<p class="muted">${q.none}</p>`;
  $$('[data-opt]', box).forEach((el) => (el.onclick = () => quickLog(box, list[+el.dataset.opt], key)));
}
async function quickLog(box, o, key) {
  const all = $$('[data-opt]', box), now = Date.now();
  if (all.some((x) => x.disabled)) return; // one entry, however many taps
  all.forEach((x) => (x.disabled = true));
  const entry = QUICK[key].timer
    ? { ...o.entry, start: now, end: null, single: true, ...(o.side ? { data: { turns: [{ side: o.side, start: now, end: null }] } } : {}) }
    : { ...o.entry, start: now, end: now };
  try {
    const saved = await save(entry);
    if (box.isConnected) closeSheet();
    toast(o.said || `${typeOf(key === 'bottle' || key === 'solids' ? 'feed' : key).label} logged: ${o.label}`, 'Undo', async () => { await remove(saved, false); toast('Removed'); });
  } catch (err) {
    if (err.status === 409 && box.isConnected) closeSheet(); // started on another phone: Home shows it now
    all.forEach((x) => (x.disabled = false));
    toast(err.message);
  }
}

// ---------------------------------------------------------------- touch and hold
// A finger that moves is scrolling, and one that is lifted in time is tapping. When it
// was held, the click that may follow it is dropped, so the form doesn't open too (or
// what the sheet now shows under the finger isn't chosen).
let press = null, held = false, liftedAt = 0;
const endPress = () => { clearTimeout(press?.timer); press = null; };
function hold(button) {
  endPress();
  lastClick = { el: button, at: Date.now() }; // focus goes back to it (a11y.js)
  quickSheet(button.dataset.add);
}
document.addEventListener('pointerdown', (ev) => {
  endPress(); // also a second finger: that is not a hold
  if (!ev.isPrimary) return;
  held = false; liftedAt = 0;
  const button = ev.button === 0 && ev.target.closest?.('.log-big');
  if (button) press = { x: ev.clientX, y: ev.clientY, timer: setTimeout(() => { if (button.isConnected) { held = true; hold(button); } }, HOLD_MS) };
}, true);
document.addEventListener('pointermove', (ev) => { if (press && Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 10) endPress(); }, true);
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { endPress(); if (held) liftedAt = Date.now(); }, true);
document.addEventListener('scroll', endPress, true);
document.addEventListener('click', (ev) => {
  if (!held || !ev.detail || (liftedAt && Date.now() - liftedAt > 350)) return; // (detail 0: a key, not a finger)
  ev.preventDefault(); ev.stopImmediatePropagation();
}, true);
// A right-click, the menu key and Android's own long press
document.addEventListener('contextmenu', (ev) => {
  const button = ev.target.closest?.('.log-big');
  if (!button) return;
  ev.preventDefault();
  if (held && !liftedAt) return; // the timer was first
  if (press) held = true;
  hold(button);
});
// For VoiceOver and the keyboard: a button of its own after each large one (style.css)
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-quick]'); if (b) quickSheet(b.dataset.quick); });

// ---------------------------------------------------------------- settings
const quickSeg = (name, label, now, opts) => `<div class="seg" role="radiogroup" aria-label="${label}">${opts.map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${v === now ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
const quickMode = (v) => (Array.isArray(v) ? 'chosen' : v || 'auto');

function quickSettings() {
  const b = baby(), set = b?.settings || {};
  if (!b) return '';
  const intro = `<p class="muted quick-intro">Touch and hold a large button on Home to log one of these right away. A tap opens the form as always. These are ${esc(b.name)}'s, on every phone that shares the log.</p>`;
  if (!canSetLimit(b)) return `${intro}<div class="card"><p class="muted" style="margin:0">Only someone who can change the whole log can choose these.</p></div>`;
  return `${intro}
    <h3 class="card-h">Bottle</h3>
    <div class="card" id="quickBottles">${quickSeg('qBottles', 'Bottles offered', quickMode(set.quick_bottles), [['auto', 'Last two'], ['chosen', 'I choose']])}<div class="quick-part"></div></div>
    <h3 class="card-h">Solids</h3>
    <div class="card" id="quickSolids">${quickSeg('qSolids', 'Foods offered', quickMode(set.quick_solids), [['auto', 'Most common'], ['recent', 'Latest'], ['chosen', 'I choose']])}<div class="quick-part"></div></div>
    <p class="muted quick-intro">Diaper offers wet, dirty and both; Sleep starts a sleep; Nursing starts on the left or right.</p>`;
}

function wireQuickSettings() {
  const bottles = $('#quickBottles'), solids = $('#quickSolids'), b = baby();
  if (!bottles || !b) return;
  const store = async (key, value) => {
    try { b.settings = await api('PUT', `schedule/${b.id}`, { [key]: value }); return true; } catch (err) { toast(err.message); return false; }
  };

  const drawBottles = () => {
    const box = $('.quick-part', bottles), list = b.settings?.quick_bottles, u = P().volume;
    if (!Array.isArray(list)) { box.innerHTML = '<p class="muted">The two latest bottles that differ in contents or amount.</p>'; return; }
    box.innerHTML = [0, 1].map((i) => `<div class="quick-bottle" role="group" aria-label="Bottle ${i + 1}">
        <div class="unit"><input type="number" inputmode="decimal" step="any" min="0" data-qb="${i}" aria-label="Amount" placeholder="None" value="${esc(volOut(list[i]?.amount))}"><em>${u}</em></div>
        ${quickSeg(`qContents${i}`, 'Contents', list[i]?.contents || 'formula', Object.entries(CONTENTS))}</div>`).join('');
  };
  bottles.addEventListener('change', async (ev) => {
    const was = b.settings?.quick_bottles;
    if (ev.target.name === 'qBottles') {
      let next = null;
      if (ev.target.value === 'chosen') { // begins with what was offered until now
        next = (await recentBottles().catch(() => [])).map(({ amount, contents }) => ({ amount, contents }));
        if (!next.length) next = [{ amount: P().volume === 'oz' ? 4 * OZ : 120, contents: 'formula' }];
      }
      if (!await store('quick_bottles', next)) $(`[name="qBottles"][value="${quickMode(was)}"]`, bottles).checked = true;
      return drawBottles();
    }
    const next = [0, 1].map((i) => {
      const typed = $(`[data-qb="${i}"]`, bottles).value;
      // an amount that wasn't retyped keeps its exact value
      return { amount: was?.[i] && typed === String(volOut(was[i].amount)) ? was[i].amount : volIn(typed), contents: $(`[name="qContents${i}"]:checked`, bottles).value };
    }).filter((x) => x.amount > 0);
    if (!next.length) toast('Keep at least one bottle');
    else if (JSON.stringify(next) === JSON.stringify(was)) return; // only the contents of an empty one
    else if (await store('quick_bottles', next)) { toast('Saved'); if (next.length === (was?.length || 0)) return; }
    drawBottles();
  });

  let foods = null; // everything logged in a year, the most common first
  const drawSolids = async () => {
    const box = $('.quick-part', solids), set = b.settings?.quick_solids;
    if (!Array.isArray(set)) { box.innerHTML = `<p class="muted">The ${QUICK_FOODS} foods logged ${set === 'recent' ? 'last' : 'most often in the last 30 days'}, with the portion and calories of the last time.</p>`; return; }
    if (!foods) {
      box.innerHTML = '<div class="empty">Loading…</div>';
      try { foods = commonFirst(foodsIn(await feedsOfLast(365))); } catch (err) { box.innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
      if (!box.isConnected || !Array.isArray(b.settings?.quick_solids)) return;
    }
    const chosen = b.settings.quick_solids, on = new Set(chosen.map(foodKey)), known = new Set(foods.map((f) => foodKey(f.name)));
    const rows = [...chosen.filter((n) => !known.has(foodKey(n))).map((name) => ({ name })), ...foods];
    box.innerHTML = `<p class="muted">Up to ${MAX_QUICK_FOODS} of the foods logged in the last year.</p>${rows.map((f) => `<label class="settings-row quick-food"><span>${esc(f.name)}${f.count ? `<div class="muted">Logged ${f.count}×</div>` : ''}</span>
      <input type="checkbox" class="switch" role="switch" data-food="${esc(f.name)}" ${on.has(foodKey(f.name)) ? 'checked' : ''}></label>`).join('')}`;
  };
  solids.addEventListener('change', async (ev) => {
    const was = b.settings?.quick_solids;
    if (ev.target.name === 'qSolids') {
      let next = { auto: null, recent: 'recent' }[ev.target.value];
      if (ev.target.value === 'chosen') next = (await quickFoods(was).catch(() => [])).map((f) => f.name);
      const none = Array.isArray(next) && !next.length;
      if (none) toast('No solids logged yet to choose from');
      if (none || !await store('quick_solids', next)) $(`[name="qSolids"][value="${quickMode(was)}"]`, solids).checked = true;
      return drawSolids();
    }
    const name = ev.target.dataset.food, now = Array.isArray(was) ? was : [];
    const next = ev.target.checked ? [...now, name] : now.filter((n) => foodKey(n) !== foodKey(name));
    const why = !next.length ? 'Keep at least one food' : next.length > MAX_QUICK_FOODS ? `At most ${MAX_QUICK_FOODS} foods. Switch one off first.` : '';
    if (why) toast(why);
    if (why || !await store('quick_solids', next)) ev.target.checked = !ev.target.checked;
  });
  drawBottles(); drawSolids();
}
