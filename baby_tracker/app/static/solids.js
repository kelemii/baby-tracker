'use strict';
/* Solids: type each food, pick a rough portion, and the calories fill in from
   the last time it was eaten (or the food calorie list). "Choose from recent
   foods" lists what was eaten in the last 30 days, most eaten this week first.
   Uses helpers from app.js and plan.js. */

// Typical portions (estimates). tsp = size in teaspoons, used to scale calories.
const PORTIONS = [
  { amount: '1', unit: 'tsp', tsp: 1, label: '1 tsp' },
  { amount: '2', unit: 'tsp', tsp: 2, label: '2 tsp' },
  { amount: '1', unit: 'tbsp', tsp: 3, label: '1 tbsp', oz: '½ oz' },
  { amount: '2', unit: 'tbsp', tsp: 6, label: '2 tbsp', oz: '1 oz' },
  { amount: '3', unit: 'tbsp', tsp: 9, label: '3 tbsp', oz: '1½ oz' },
  { amount: '1/4', unit: 'cup', tsp: 12, label: '¼ cup', oz: '2 oz' },
  { amount: '1/3', unit: 'cup', tsp: 16, label: '⅓ cup', oz: '2⅔ oz' },
  { amount: '1/2', unit: 'cup', tsp: 24, label: '½ cup', oz: '4 oz' },
];
const UNIT_TSP = { tsp: 1, tbsp: 3, oz: 6, cup: 48 };
const portionKey = (amount, unit) => `${amount ?? ''} ${unit ?? ''}`.trim();

function parseAmount(a) {
  if (a == null || a === '') return null;
  if (typeof a === 'number') return a;
  const m = String(a).trim().match(/^(\d+)\s*\/\s*(\d+)$/);
  if (m) return +m[1] / +m[2];
  const mixed = String(a).trim().match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)$/); // "1 1/2"
  if (mixed) return +mixed[1] + +mixed[2] / +mixed[3];
  const n = parseFloat(a);
  return Number.isFinite(n) ? n : null;
}
// size of a logged item in teaspoons, if its unit converts
function itemTsp(it) {
  if (it.tsp) return +it.tsp;
  const n = parseAmount(it.amount), per = UNIT_TSP[String(it.unit || '').toLowerCase()];
  return n && per ? n * per : null;
}
const foodKey = (name) => String(name || '').trim().toLowerCase();

// Each food keeps `kcal` = calories served (what the package says; recent
// foods learn from this) and, when he didn't finish it, `ate` = calories
// eaten. The entry's data.kcal is the total eaten, which every total uses.
const itemEaten = (i) => (i.ate != null ? +i.ate : +i.kcal || 0);
const kr1 = (n) => Math.round(n * 10) / 10;
const eatenTotal = (items) => kr1(items.reduce((a, i) => a + itemEaten(i), 0));
const servedTotal = (items) => kr1(items.reduce((a, i) => a + (+i.kcal || 0), 0));
const EATEN_SHARES = [[1, 'All'], [0.75, '¾'], [2 / 3, '⅔'], [0.5, '½'], [1 / 3, '⅓'], [0.25, '¼']]; // 0% is on the slider

// ---------------------------------------------------------------- history
let recentFoods = null; // { key: { name, week, last, item, perTsp, kcal } }, newest data first

async function loadRecentFoods() {
  const now = Date.now(), weekAgo = now - 7 * DAY;
  const list = await entries(now - 30 * DAY);
  const out = Object.create(null); // keyed by food name: one called "constructor" must not find anything
  // newest first, so the first time we see a food is the latest
  for (const e of [...list].sort((a, b) => b.start - a.start)) {
    if (e.type !== 'feed' || e.data.method !== 'solids') continue;
    const items = solidItems(e.data).length ? solidItems(e.data) : e.data.food ? [{ name: e.data.food, amount: e.data.amount, kcal: e.data.kcal }] : [];
    for (const it of items) {
      const k = foodKey(it.name);
      if (!k) continue;
      const f = out[k] ||= { name: String(it.name).trim(), week: 0, last: e.start, item: it, perTsp: null, kcal: null };
      if (e.start >= weekAgo) f.week++;
      // the latest calories we know for it
      if (f.kcal == null && +it.kcal > 0) {
        f.kcal = +it.kcal; f.kcalItem = it;
        const t = itemTsp(it);
        if (t) f.perTsp = +it.kcal / t;
      }
    }
  }
  recentFoods = out;
  return out;
}

// calories for a food at a portion: from history, else from the food calorie list
function kcalFor(name, portion) {
  const k = foodKey(name);
  if (!k) return null;
  const h = recentFoods?.[k];
  const t = portion ? itemTsp(portion) : null;
  if (h?.perTsp && t) return { kcal: Math.round(h.perTsp * t), from: 'last time' };
  if (h?.kcal != null && portionKey(h.kcalItem.amount, h.kcalItem.unit) === portionKey(portion?.amount, portion?.unit))
    return { kcal: Math.round(h.kcal), from: 'last time' };
  // counted portions with no unit (1 egg last time, 1 1/2 now) scale
  const pa = parseAmount(portion?.amount), ha = parseAmount(h?.kcalItem?.amount);
  if (h?.kcal != null && pa && ha && !portion?.unit && !h.kcalItem.unit) return { kcal: Math.round((h.kcal / ha) * pa), from: 'last time' };
  const f = (S.foods || []).find((x) => foodKey(x.name) === k);
  if (f && UNIT_TSP[f.unit] && t) return { kcal: Math.round((f.kcal / UNIT_TSP[f.unit]) * t), from: 'food list' };
  if (f && f.unit === portion?.unit && parseAmount(portion?.amount)) return { kcal: Math.round(f.kcal * parseAmount(portion.amount)), from: 'food list' };
  return null;
}

// ---------------------------------------------------------------- form
function portionChips(it) {
  const key = portionKey(it.amount, it.unit);
  const known = PORTIONS.some((p) => portionKey(p.amount, p.unit) === key);
  const chips = PORTIONS.map((p) => `<button type="button" class="chip ${portionKey(p.amount, p.unit) === key ? 'sel' : ''}"
      data-portion="${esc(portionKey(p.amount, p.unit))}" aria-pressed="${portionKey(p.amount, p.unit) === key}">${p.label}${p.oz ? `<small> · ${p.oz}</small>` : ''}</button>`);
  // an older entry with some other amount keeps it as a chip of its own
  if (key && !known) chips.unshift(`<button type="button" class="chip sel" data-portion="${esc(key)}" aria-pressed="true">${esc(key)}</button>`);
  return chips.join('');
}

function solidRow(it = {}, edit = false) {
  const hasKcal = it.kcal != null && it.kcal !== '' && +it.kcal > 0;
  const ate = it.ate != null ? kr1(+it.ate) : null;
  // when editing, calories split into served and eaten; eaten follows served until changed
  const kcalBox = edit ? `<div class="ir2 two-kcal">
      <label><small>Served</small><div class="unit i-kcalbox"><input type="number" class="i-kcal" inputmode="decimal" step="any" min="0" placeholder="Calories" value="${hasKcal ? esc(kr1(+it.kcal)) : ''}"><em>kcal</em></div></label>
      <label><small>Eaten</small><div class="unit"><input type="number" class="i-ate" inputmode="decimal" step="any" min="0" placeholder="All" value="${ate != null ? esc(ate) : hasKcal ? esc(kr1(+it.kcal)) : ''}"><em>kcal</em></div></label></div>
    <div class="i-shares" role="group" aria-label="Share eaten">${EATEN_SHARES.map(([f, l]) => `<button type="button" class="chip" data-share="${f}" aria-pressed="false">${l}</button>`).join('')}</div>
    <div class="i-slider"><input type="range" class="i-pct" min="0" max="100" step="1" value="100" aria-label="Share eaten, percent"><output class="i-pctv" aria-hidden="true">100%</output></div>`
    : `<div class="ir2"><div class="unit i-kcalbox"><input type="number" class="i-kcal" inputmode="decimal" step="any" min="0" placeholder="Calories" aria-label="Calories" value="${hasKcal ? esc(Math.round(it.kcal)) : ''}"><em>kcal</em></div></div>`;
  return `<div class="item-row card" role="group" aria-label="Food" data-auto="${hasKcal ? 0 : 1}" data-linked="${ate == null ? 1 : 0}">
    <div class="ir1"><input type="text" class="i-name" list="foodNames" placeholder="Food, e.g. banana" aria-label="Food" value="${esc(it.name || '')}" autocomplete="off">
      <button type="button" class="x" aria-label="Remove this food">×</button></div>
    <div class="chips i-portions" role="group" aria-label="Portion">${portionChips(it)}</div>
    ${kcalBox}
    <div class="i-hint"></div>
  </div>`;
}

function solidsBody(entry) {
  const d = entry?.data || {};
  const items = solidItems(d).length ? solidItems(d) : d.food ? [{ name: d.food, amount: d.amount, kcal: d.kcal }] : [{}];
  const showRecent = localStorage.getItem('showRecentFoods') === '1';
  return `<label class="check"><input type="checkbox" id="recentToggle" data-nodraft aria-controls="recentList" ${showRecent ? 'checked' : ''}><span>Choose from recent foods</span></label>
    <div id="recentList" class="card list-card recent-list" ${showRecent ? '' : 'hidden'}><div class="empty">Loading…</div></div>
    <div class="field"><span>Foods</span><div id="items" data-edit="${entry ? 1 : 0}">${items.map((i) => solidRow(i, !!entry)).join('')}</div>
      <div class="items-foot"><button type="button" class="link" id="addItem">+ Add another food</button><b id="itemsTotal"></b></div>
      <p class="muted">Amounts and calories are estimates; pick the closest portion.</p></div>
    <datalist id="foodNames"></datalist>`;
}

function selectedPortion(row) {
  const sel = $('.i-portions .chip.sel', row);
  if (!sel) return null;
  const key = sel.dataset.portion;
  const p = PORTIONS.find((x) => portionKey(x.amount, x.unit) === key);
  if (p) return { amount: p.amount, unit: p.unit, tsp: p.tsp };
  const [amount, ...rest] = key.split(' ');
  return { amount, unit: rest.join(' ') || null };
}

function readSolidItems(el) {
  return $$('.item-row', el).map((r) => {
    const name = $('.i-name', r).value.trim();
    if (!name) return null;
    const p = selectedPortion(r) || {};
    const k = $('.i-kcal', r).value, a = $('.i-ate', r)?.value ?? '';
    const kcal = k === '' ? null : Math.max(0, +k);
    // only keep `ate` when it differs from what was served
    const ate = a === '' || r.dataset.linked === '1' ? null : Math.max(0, +a);
    return { name, amount: p.amount ?? null, unit: p.unit ?? null, ...(p.tsp ? { tsp: p.tsp } : {}), kcal, ...(ate != null && ate !== kcal ? { ate } : {}) };
  }).filter(Boolean);
}

function wireSolids(el) {
  const items = $('#items', el), recent = $('#recentList', el);
  const edit = items.dataset.edit === '1';
  const newRow = (it) => solidRow(it, edit);
  // eaten follows served while linked; outline the matching share chip
  // (`typing`: the eaten box is being typed in, so leave its text alone)
  const syncAte = (row, typing = false) => {
    const ate = $('.i-ate', row);
    if (!ate) return;
    const served = $('.i-kcal', row).value;
    if (row.dataset.linked === '1' && !typing) ate.value = served;
    $$('[data-share]', row).forEach((c) => c.setAttribute('aria-pressed', c.classList.toggle('sel', served !== '' && ate.value !== '' && Math.abs(+served * +c.dataset.share - +ate.value) < 0.06)));
    // slider shows eaten as a share of served
    const pct = $('.i-pct', row);
    if (pct) {
      const v = +served > 0 && ate.value !== '' ? Math.max(0, Math.min(100, Math.round((+ate.value / +served) * 100))) : 100;
      if (document.activeElement !== pct) pct.value = v;
      pct.style.setProperty('--p', `${v}%`);
      $('.i-pctv', row).textContent = `${v}%`;
    }
  };

  // fill in (or suggest) calories for one row
  // (`keep`: the calories box is being typed in, so only update the hint)
  const fill = (row, keep = false) => {
    const name = $('.i-name', row).value.trim(), kcalIn = $('.i-kcal', row), hint = $('.i-hint', row);
    hint.className = 'i-hint'; hint.textContent = '';
    if (!name) { if (row.dataset.auto === '1') kcalIn.value = ''; return; }
    const guess = kcalFor(name, selectedPortion(row));
    if (row.dataset.auto === '1' && !keep) {
      kcalIn.value = guess ? guess.kcal : '';
      syncAte(row);
      if (guess) hint.textContent = `Calories from ${guess.from}${selectedPortion(row) ? '' : '; pick a portion to scale them'}.`;
    }
    if (kcalIn.value === '' && !selectedPortion(row) && (recentFoods?.[foodKey(name)]?.kcal != null || (S.foods || []).some((f) => foodKey(f.name) === foodKey(name)))) {
      hint.textContent = 'Pick a portion to fill in the calories.';
    } else if (kcalIn.value === '') {
      const seen = recentFoods?.[foodKey(name)];
      hint.classList.add('nudge');
      hint.textContent = seen ? `No calories saved for ${seen.name} yet. Add them if you know (optional).` : 'Add calories if you know them (optional).';
    }
  };
  const update = () => {
    const list = readSolidItems(el), eaten = eatenTotal(list), served = servedTotal(list);
    $('#itemsTotal', el).textContent = edit && served > eaten ? `≈ ${kcalFmt(eaten)} eaten of ${Math.round(served)}` : `≈ ${kcalFmt(eaten)}`;
    // outline the recent foods already in the list
    const names = new Set(readSolidItems(el).map((i) => foodKey(i.name)));
    const all = $$('[data-recent]', recent), picked = all.filter((b) => names.has(b.dataset.recent));
    all.forEach((b) => b.setAttribute('aria-pressed', b.classList.toggle('sel', names.has(b.dataset.recent))));
    // with a food picked, show only the picked ones unless expanded
    const open = recent.dataset.expanded === '1' || !picked.length;
    all.forEach((b) => (b.hidden = !open && !names.has(b.dataset.recent)));
    const more = $('[data-more]', recent);
    if (more) {
      more.hidden = !picked.length || all.length === picked.length;
      more.textContent = open ? 'Show fewer' : 'Show all';
    }
  };
  const renderRecent = () => {
    const foods = Object.entries(recentFoods || {}).sort(([, a], [, b]) => b.week - a.week || b.last - a.last);
    recent.innerHTML = foods.length ? foods.map(([k, f]) => `<button type="button" class="row recent" data-recent="${esc(k)}">
        <span class="main"><span class="ttl">${esc(f.name)}</span>
          <span class="det">${f.kcal != null ? `${esc(portionKey(f.kcalItem.amount, f.kcalItem.unit) || 'last time')} · ${Math.round(f.kcal)} kcal` : 'no calories saved'}</span></span>
        <span class="when"><b>${f.week}×</b> this week</span></button>`).join('') + '<button type="button" class="link recent-more" data-more hidden></button>'
      : '<div class="empty">No solids logged in the last 30 days yet. Type a food below.</div>';
    $('#foodNames', el).innerHTML = [...new Set([...foods.map(([, f]) => f.name), ...(S.foods || []).map((f) => f.name)])]
      .map((n) => `<option value="${esc(n)}"></option>`).join('');
    update();
  };

  items.addEventListener('click', (ev) => {
    const share = ev.target.closest('[data-share]');
    if (share) {
      const row = share.closest('.item-row'), served = $('.i-kcal', row).value;
      if (served === '') { toast('Enter the calories served first'); return; }
      const f = +share.dataset.share;
      row.dataset.linked = f === 1 ? '1' : '0';
      $('.i-ate', row).value = kr1(+served * f);
      syncAte(row); update();
      return;
    }
    const chip = ev.target.closest('[data-portion]');
    if (chip) {
      const row = chip.closest('.item-row'), was = chip.classList.contains('sel');
      $$('.chip', chip.parentElement).forEach((c) => { c.classList.remove('sel'); c.setAttribute('aria-pressed', 'false'); });
      if (!was) { chip.classList.add('sel'); chip.setAttribute('aria-pressed', 'true'); } // tap again to clear
      fill(row); update();
      return;
    }
    if (ev.target.classList.contains('x')) {
      ev.target.closest('.item-row').remove();
      if (!$('.item-row', items)) items.insertAdjacentHTML('beforeend', newRow());
      update();
    }
  });
  items.addEventListener('input', (ev) => {
    const row = ev.target.closest('.item-row');
    if (!row) return;
    if (ev.target.classList.contains('i-kcal')) {
      row.dataset.auto = ev.target.value === '' ? '1' : '0'; // typed calories stay put
      if (ev.target.value === '') fill(row, true); else { const h = $('.i-hint', row); h.className = 'i-hint'; h.textContent = ''; }
      syncAte(row);
    } else if (ev.target.classList.contains('i-ate')) {
      // typing eaten unlinks it from served, unless cleared or made equal
      const v = ev.target.value;
      row.dataset.linked = v === '' || v === $('.i-kcal', row).value ? '1' : '0';
      syncAte(row, true);
    } else if (ev.target.classList.contains('i-pct')) {
      const served = $('.i-kcal', row).value, v = +ev.target.value;
      if (served === '') { ev.target.value = 100; toast('Enter the calories served first'); return; }
      row.dataset.linked = v === 100 ? '1' : '0';
      $('.i-ate', row).value = kr1((+served * v) / 100);
      syncAte(row);
    } else if (ev.target.classList.contains('i-name')) {
      fill(row);
    }
    update();
  });
  // tapping into a calories box selects the number, so typing replaces it
  items.addEventListener('focusin', (ev) => {
    if (ev.target.matches('.i-kcal, .i-ate')) setTimeout(() => { try { ev.target.select(); } catch {} });
  });
  // leaving an empty eaten box means "all of it" again
  items.addEventListener('focusout', (ev) => {
    if (ev.target.matches('.i-ate') && ev.target.value === '') { const row = ev.target.closest('.item-row'); row.dataset.linked = '1'; syncAte(row); update(); }
  });
  $('#addItem', el).onclick = () => { items.insertAdjacentHTML('beforeend', newRow()); update(); $$('.i-name', items).pop().focus(); };

  $('#recentToggle', el).onchange = (ev) => {
    recent.hidden = !ev.target.checked;
    localStorage.setItem('showRecentFoods', ev.target.checked ? '1' : '0');
  };
  recent.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-more]')) { recent.dataset.expanded = recent.dataset.expanded === '1' ? '0' : '1'; update(); return; }
    const b = ev.target.closest('[data-recent]');
    if (!b) return;
    const f = recentFoods[b.dataset.recent];
    const rows = $$('.item-row', items);
    const existing = rows.find((r) => foodKey($('.i-name', r).value) === b.dataset.recent);
    if (existing) { // tapping a picked food again takes it back out
      existing.remove();
      if (!$('.item-row', items)) items.insertAdjacentHTML('beforeend', newRow());
      update();
      return;
    }
    // fill the first empty row, or add one; start from the portion used last time
    let row = rows.find((r) => !$('.i-name', r).value.trim());
    if (!row) { items.insertAdjacentHTML('beforeend', newRow()); row = $$('.item-row', items).pop(); }
    const last = f.item;
    row.outerHTML = newRow({ name: f.name, amount: last.amount, unit: last.unit });
    row = $$('.item-row', items).find((r) => foodKey($('.i-name', r).value) === b.dataset.recent);
    recent.dataset.expanded = '0'; // fold the list back to what's picked
    fill(row); update();
  });

  // fill the hints for rows already there (editing), then load the history
  $$('.item-row', items).forEach((r) => { if ($('.i-name', r).value.trim()) fill(r); syncAte(r); });
  update();
  loadRecentFoods().then(() => {
    if (!el.contains(items)) return; // sheet closed meanwhile
    renderRecent();
    $$('.item-row', items).forEach((r) => { if ($('.i-name', r).value.trim()) fill(r); });
    update();
  }).catch(() => { recent.innerHTML = '<div class="empty">Couldn\'t load recent foods.</div>'; });
}
