'use strict';
/* Scan handwritten notes. A photo of a paper log is shrunk here, sent to the
   add-on (api/scan), which asks Claude to read it, and the entries come back
   for review before anything is saved. The small text reader below (parseNotes)
   re-reads an entry when it is retyped in the "Fix entry" dialog.
   Uses helpers from app.js, solids.js and timepick.js. */

// Shorthand that shows up in notes. Keys are lowercase, without a final "."
const FOOD_ABBR = {
  brocc: 'broccoli', broc: 'broccoli', spin: 'spinach', spn: 'spinach', pb: 'peanut butter', pkin: 'pumpkin',
  pumpk: 'pumpkin', sw: 'sweet', pot: 'potato', avo: 'avocado', bana: 'banana', oat: 'oatmeal', yog: 'yogurt',
};
const expandWord = (w) => FOOD_ABBR[w.toLowerCase().replace(/\.$/, '')] || w.replace(/\.$/, '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const listJoin = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} & ${a[a.length - 1]}`);

const TIME_RE = /^[~\s]*(\d{1,2})\s*[:;.,]\s*(\d{2})\s*[-–—~]?\s*(.*)$/;

// Read one entry's text (time already removed). Returns { type, data, end?, label, flags }.
function classify(text, flags) {
  const t = text.toLowerCase().replace(/[–—]/g, '-').trim();
  const pee = /\b(pee|wet|urine)\b/.test(t), poop = /\b(poop|poo|dirty|bm)\b/.test(t);
  if (pee || poop) {
    const kind = pee && poop ? 'mixed' : poop ? 'dirty' : 'wet';
    return { type: 'diaper', data: { kind }, label: `Diaper · ${DIAPER[kind][1].toLowerCase()}` };
  }
  const oz = t.match(/(~)?\s*(\d+(?:\.\d+)?)\s*(oz|ml)\b/);
  if (/\b(milk|formula|bottle)\b/.test(t) || oz) {
    if (!oz) flags.push('No amount found');
    else if (oz[1]) flags.push('Amount written as approximate');
    const contents = /formula/.test(t) ? 'formula' : 'breastmilk';
    const amount = oz ? (oz[3] === 'ml' ? +oz[2] : +oz[2] * OZ) : null;
    return { type: 'feed', data: { method: 'bottle', contents, amount }, label: `Bottle · ${oz ? `${oz[2]} ${oz[3]}` : '?'} ${CONTENTS[contents].toLowerCase()}` };
  }
  if (/\b(nap|sleep|slept|asleep)\b/.test(t)) {
    const to = t.match(/(?:to|until|till|-)\s*(\d{1,2})\s*[:;.]\s*(\d{2})/);
    if (!to) flags.push('No end time');
    return { type: 'sleep', data: {}, endText: to ? [+to[1], +to[2]] : null, label: 'Nap' };
  }
  // anything else is food
  const share = t.match(/\(\s*([\d\s\/.]*\d)\s*\)|(?:^|\s)((?:\d+\s+)?\d+\s*\/\s*\d+)(?=\s|$)/);
  let rest = share ? t.replace(share[0], ' ') : t;
  const portion = share ? (share[1] || share[2]).replace(/\s*\/\s*/g, '/').replace(/\s+/g, ' ') : null;
  const pouch = /\bpouch\b/.test(rest);
  rest = rest.replace(/\bpouch\b/, ' ');
  const foods = rest.split(/[\/,+&]| and /).map((s) => s.trim().split(/\s+/).filter(Boolean).map(expandWord).join(' ')).filter(Boolean);
  if (!foods.length) { flags.push('Couldn\'t tell what this is'); return { type: 'note', data: {}, label: 'Note' }; }
  const name = cap(pouch ? `${listJoin(foods)} pouch` : listJoin(foods));
  const item = { name, amount: portion, unit: null };
  const guess = kcalFor(name, item);
  if (guess) item.kcal = guess.kcal; else flags.push('No calories saved for this food');
  return { type: 'feed', data: { method: 'solids', items: [item], kcal: item.kcal || 0, food: name }, label: `Solids · ${name}${item.amount ? ` (${item.amount})` : ''}` };
}

// Lines (top to bottom) -> entries for the day starting at `day`.
function parseNotes(lines, day) {
  const groups = [];
  for (const raw of lines) {
    const line = String(raw.text ?? raw).trim();
    if (!line) continue;
    const m = line.match(TIME_RE);
    const prevG = groups[groups.length - 1];
    // a lone time right after "nap to" is the end of that nap, not a new entry
    if (m && !m[3].trim() && prevG && /(\bto|until|till|-)\s*$/i.test(prevG.text)) { prevG.text += ` ${line}`; prevG.raw.push(line); continue; }
    if (m) { groups.push({ h: +m[1], min: +m[2], text: m[3], raw: [line], low: raw.confidence != null && raw.confidence < 0.5 }); continue; }
    const last = groups[groups.length - 1];
    if (!last) continue;
    // a stray food word under a bottle line most likely finishes the food line above it
    const foodOnly = /^[a-z.\s]+$/i.test(line) && !/milk|formula|oz|ml|pee|poop|nap/i.test(line);
    const prevSolids = groups.slice(0, -1).reverse().find((g) => !/milk|formula|oz|pee|poop|nap/i.test(g.text));
    const target = foodOnly && /milk|formula|oz/i.test(last.text) && prevSolids ? prevSolids : last;
    // a food word finishing a "pear/pea/..." list joins the list
    const sep = target.text.endsWith('/') ? '' : foodOnly && /[a-z]\/[a-z]+\.?\s*$/i.test(target.text) ? '/' : ' ';
    target.text += sep + line.replace(/^\s*[-–]\s*/, '');
    target.raw.push(line);
  }
  // morning/afternoon from the order: times only go forward through the day
  let prev = null;
  return groups.map((g) => {
    const flags = [];
    let { h, min } = g;
    if (min > 59) { min = +String(min).replace(/^9/, '4'); flags.push(`Time read as ${g.h}:${pad(g.min)}`); if (min > 59) min = 0; }
    let h24 = h === 12 ? 12 : h;
    if (prev == null) { if (h < 6) h24 = h + 12; } // a list that starts at 2:00 is most likely afternoon
    else { while (h24 * 60 + min < prev) h24 += 12; }
    const minutes = h24 * 60 + min;
    prev = minutes;
    const c = classify(g.text, flags);
    if (g.low) flags.push('Hard to read');
    const start = dayAt(day, minutes);
    let end = start;
    if (c.type === 'sleep') {
      if (c.endText) { let e = (c.endText[0] % 12) * 60 + c.endText[1]; while (e <= minutes) e += 12 * 60; end = dayAt(day, e); } else end = start + 30 * MIN;
    }
    return { on: true, start, end, type: c.type, data: c.data, label: c.label, text: g.text.trim(), raw: g.raw.join(' / '), flags };
  });
}

// `minutes` after midnight on `day`, by the clock (so it is right on days with a clock change)
const dayAt = (day, minutes) => { const d = new Date(day); d.setHours(0, minutes, 0, 0); return d.getTime(); };

// ---------------------------------------------------------------- review
let scan = null; // { build(day) -> rows, day, rows }

function scanRowHtml(r, i) {
  const icon = r.type === 'feed' ? (r.data.method === 'solids' ? '🥣' : '🍼') : TYPES[r.type]?.icon || '📝';
  const t = r.type === 'feed' && r.data.method === 'solids' ? 'solids' : r.type;
  const kc = r.type === 'feed' ? (r.data.method === 'bottle' ? bottleKcal(r.data) : r.data.kcal) : 0;
  return `<div class="scan-row ${r.on ? '' : 'off'} ${r.flags.length ? 'flag' : ''}" data-t="${t}">
    <label class="scan-on"><input type="checkbox" data-on="${i}" ${r.on ? 'checked' : ''} aria-label="Import this"></label>
    <button type="button" class="scan-main" data-row="${i}">
      <span class="ic">${icon}</span>
      <span class="scan-txt"><b>${fmtTime(r.start)}${r.type === 'sleep' ? ` – ${fmtTime(r.end)}` : ''}</b> ${esc(r.label)}${kc ? ` <small>· ${Math.round(kc)} kcal</small>` : ''}
        <span class="scan-raw">“${esc(r.raw)}”</span>
        ${r.flags.map((f) => `<span class="scan-flag">${esc(f)}</span>`).join('')}</span>
      <span class="chev">›</span></button></div>`;
}

function renderScan() {
  const el = $('#sheet'), rows = scan.rows, n = rows.filter((r) => r.on).length, flagged = rows.filter((r) => r.on && r.flags.length).length;
  $('#scanList', el).innerHTML = rows.map(scanRowHtml).join('');
  $('#scanSum', el).textContent = `${rows.length} found${flagged ? ` · ${flagged} to check` : ''}`;
  $('#scanGo', el).textContent = `Import ${n} ${n === 1 ? 'entry' : 'entries'}`;
  $('#scanGo', el).disabled = !n;
}

// build(day) turns what was read into rows for that day (scanned entries or text lines)
function openScanReview(build, note = '') {
  const today = startOfDay(Date.now());
  scan = { build, day: today, rows: build(today) };
  const days = [[today, 'Today'], [addDays(today, -1), 'Yesterday']];
  openSheet(`<h3><span>📝</span>Scanned notes</h3>
    <p class="muted" id="scanSum"></p>${note}
    <div class="seg" id="scanDay">${days.map(([d, l], i) => `<label><input type="radio" name="scanDay" value="${d}" ${i === 0 ? 'checked' : ''}><span>${l}</span></label>`).join('')}
      <label class="scan-other"><input type="date" max="${toInput(today).slice(0, 10)}"><span>Other day</span></label></div>
    <div id="scanList" class="scan-list"></div>
    <p class="muted" style="font-size:13px">Tap an entry to fix it. Nothing is saved until you import; importing the same note twice skips repeats.</p>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" id="scanGo"></button></div>`, (el) => {
    renderScan();
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    const setDay = (d) => { const old = scan.rows, off = Math.round((d - scan.day) / DAY); scan.day = d; scan.rows = scan.build(d).map((r, i) => (old[i]?.edited ? { ...old[i], start: addDays(old[i].start, off), end: addDays(old[i].end, off) } : { ...r, on: old[i]?.on ?? true })); renderScan(); };
    $$('input[name="scanDay"]', el).forEach((r) => (r.onchange = () => { $('.scan-other span', el).textContent = 'Other day'; setDay(+r.value); }));
    $('.scan-other input', el).onchange = (ev) => {
      if (!ev.target.value) return;
      $$('input[name="scanDay"]', el).forEach((r) => (r.checked = false));
      const d = new Date(ev.target.value + 'T00:00').getTime();
      $('.scan-other span', el).textContent = new Date(d).toLocaleDateString([], { month: 'short', day: 'numeric' });
      setDay(d);
    };
    $('#scanList', el).addEventListener('change', (ev) => { const i = ev.target.dataset.on; if (i != null) { scan.rows[i].on = ev.target.checked; renderScan(); } });
    $('#scanList', el).addEventListener('click', (ev) => { const b = ev.target.closest('[data-row]'); if (b) editScanRow(+b.dataset.row); });
    $('#scanGo', el).onclick = importScan;
  });
}

// fix one row: change its time or retype what it says (re-read as you type)
function editScanRow(i) {
  const r = scan.rows[i];
  dialogDone?.(false);
  const wrap = $('#dialogWrap'), box = $('#dialog');
  box.innerHTML = `<h3>Fix entry</h3>
    ${F.time('scanT', 'Time', r.start)}
    <label class="field"><span>What it says</span><input type="text" id="scanText" value="${esc(r.text)}" autocomplete="off"></label>
    <p class="muted" style="margin:-4px 2px 8px">Write it the way you would on paper, e.g. “5oz milk”, “pee”, “nap to 11:15”, “pouch pear/pea/brocc”.</p>
    <div class="card scan-preview" id="scanPrev"></div>
    <div class="sheet-foot"><button type="button" class="btn danger" data-skip>${r.on ? 'Skip it' : 'Include it'}</button><button type="button" class="btn primary" data-ok>Done</button></div>`;
  wrap.hidden = false;
  dialogDone = () => { wrap.hidden = true; dialogDone = null; };
  $('.sheet-backdrop', wrap).onclick = () => dialogDone();
  const read = () => {
    const start = fromInput($('input[name="scanT"]', box).value) ?? r.start;
    const d = new Date(start);
    const line = `${d.getHours() % 12 || 12}:${pad(d.getMinutes())} ${$('#scanText', box).value}`;
    const [p] = parseNotes([line], startOfDay(start));
    if (!p) return null;
    const shift = start - p.start; // keep the picked time, whatever half of the day the text implies
    return { ...p, start: p.start + shift, end: p.end + shift + (p.end < p.start + shift ? 12 * HOUR : 0), raw: r.raw, on: r.on, edited: true };
  };
  const show = () => { const p = read(); $('#scanPrev', box).innerHTML = p ? scanRowHtml(p, -1).replace(/<label class="scan-on">.*?<\/label>/s, '') : ''; };
  $('#scanText', box).oninput = show;
  $('input[name="scanT"]', box).addEventListener('change', show);
  show();
  $('[data-skip]', box).onclick = () => { r.on = !r.on; dialogDone(); renderScan(); };
  $('[data-ok]', box).onclick = () => { const p = read(); if (p) scan.rows[i] = p; dialogDone(); renderScan(); };
}

async function importScan() {
  const rows = scan.rows.filter((r) => r.on);
  const entries = rows.map((r) => ({ type: r.type, start: r.start, end: r.type === 'sleep' ? r.end : r.start, data: r.data, note: r.type === 'note' ? r.text : null }));
  try {
    const res = await api('POST', 'import', { baby_id: S.babyId, entries });
    closeSheet();
    toast(`Imported ${res.added ?? entries.length}${res.duplicates ? ` · ${res.duplicates} already there` : ''}`);
    refresh();
  } catch (err) { toast(err.message); }
}

// ---------------------------------------------------------------- photo -> Claude
const scanHM = (v) => { const m = String(v || '').match(/(\d{1,2})\s*[:.]\s*(\d{2})/); return m ? (+m[1] % 24) * 60 + Math.min(59, +m[2]) : null; };
const clock = (mins) => `${(Math.floor(mins / 60) % 12) || 12}:${pad(mins % 60)}`;

// one entry as Claude read it -> a review row for `day`
function aiRow(e, day) {
  const flags = [];
  if (e.unsure) flags.push(String(e.unsure));
  let mins = scanHM(e.time);
  if (mins == null) { flags.push('No time found'); mins = 12 * 60; }
  const start = dayAt(day, mins);
  const row = { on: true, start, end: start, raw: String(e.raw || ''), flags };
  const foods = (Array.isArray(e.foods) ? e.foods : []).map((f) => String(f).trim()).filter(Boolean);
  if (e.type === 'diaper') {
    const kind = ownKey(DIAPER, e.diaper) ? e.diaper : 'wet';
    return { ...row, type: 'diaper', data: { kind }, label: `Diaper · ${DIAPER[kind][1].toLowerCase()}`, text: { wet: 'pee', dirty: 'poop', mixed: 'pee/poop', dry: 'dry diaper' }[kind] };
  }
  if (e.type === 'bottle') {
    const oz = +e.amount_oz || 0, contents = e.contents === 'formula' ? 'formula' : 'breastmilk';
    if (!oz) flags.push('No amount found');
    const data = { method: 'bottle', contents, amount: oz ? oz * OZ : null };
    return { ...row, type: 'feed', data, label: `Bottle · ${oz ? `${+oz.toFixed(2)} oz` : '?'} ${CONTENTS[contents].toLowerCase()}`, text: `${oz || ''}oz ${contents === 'formula' ? 'formula' : 'milk'}` };
  }
  if (e.type === 'sleep') {
    let endM = scanHM(e.end_time), end = start + 30 * MIN;
    if (endM == null) flags.push('No end time');
    else { while (endM <= mins) endM += 12 * 60; end = dayAt(day, endM); }
    return { ...row, end, type: 'sleep', data: {}, label: 'Nap', text: endM != null ? `nap to ${clock(endM % (24 * 60))}` : 'nap' };
  }
  if (e.type === 'solids' && foods.length) {
    const portion = String(e.portion || '').trim() || null;
    // a pouch is one item; separate foods are separate items, a portion only fits a single food
    const names = e.pouch ? [cap(`${listJoin(foods)} pouch`)] : foods.map(cap);
    const items = names.map((name) => {
      const it = { name, amount: names.length === 1 ? portion : null, unit: null };
      const g = kcalFor(name, it);
      if (g) it.kcal = g.kcal;
      return it;
    });
    const missing = items.filter((it) => it.kcal == null).map((it) => it.name);
    if (missing.length) flags.push(`No calories saved for ${listJoin(missing)}`);
    const kcal = items.reduce((t, it) => t + (it.kcal || 0), 0);
    const label = `Solids · ${listJoin(names)}${portion ? ` (${portion})` : ''}`;
    return { ...row, type: 'feed', data: { method: 'solids', items, kcal, food: listJoin(names) }, label, text: `${e.pouch ? 'pouch ' : ''}${foods.join('/')}${portion ? ` (${portion})` : ''}` };
  }
  return { ...row, type: 'note', data: {}, label: `Note · ${e.raw || ''}`, text: e.raw || '' };
}

// shrink the photo to what Claude reads anyway (about 1.2 megapixels), as JPEG.
// Decoded without a blob: URL, which the phone port's security policy doesn't allow.
async function decodePhoto(file) {
  if (window.createImageBitmap) {
    try { return await createImageBitmap(file); } catch { /* fall back to a data: URL */ }
  }
  const url = await new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(r.error); r.readAsDataURL(file); });
  return new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => fail(new Error('That file isn\'t a photo this browser can open.')); i.src = url; });
}
async function shrinkPhoto(file) {
  const img = await decodePhoto(file);
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const k = Math.min(1, 2576 / Math.max(w, h), Math.sqrt((4700 * 784) / (w * h)));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  return c.toDataURL('image/jpeg', 0.85).split(',')[1];
}

async function scanSheet() {
  let st;
  try { st = await api('GET', 'scan'); } catch (err) { return toast(err.message); }
  // older iPhone app builds have no camera permission: taking a photo there would close the app
  const caps = native() ? await nativeSend({ type: 'caps' }) : { camera: true };
  const noCam = !caps?.camera;
  if (!st.available || !st.configured) {
    return openSheet(`<h3><span>📷</span>Scan handwritten notes</h3>
      <p>Take a photo of a paper log and it's read into entries you can check before importing.</p>
      ${!st.available ? `<div class="card">Scanning isn't available in this install of the add-on (the reader couldn't be installed on this device).</div>`
        : `<div class="card stack"><b>One-time setup</b>
          <div>1. At <b>console.anthropic.com</b>, make an account, add a little credit and create an API key.</div>
          <div>2. In Home Assistant, open this add-on's <b>Configuration</b> tab, paste the key into <b>Anthropic API key</b>, save and restart the add-on.</div>
          <div class="muted">Each scan costs about 2–3¢. Photos are sent to Anthropic only when you scan.</div></div>`}
      <div class="sheet-foot"><button class="btn primary" data-close>OK</button></div>`, (el) => $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet)));
  }
  openSheet(`<h3><span>📷</span>Scan handwritten notes</h3>
    <p class="muted" style="margin-top:-6px">Photograph one day's page, flat and well lit. You'll check every entry before anything is saved.</p>
    ${noCam ? '<div class="card scan-warn">In this version of the iPhone app, choose <b>Photo Library</b>. Taking a photo here needs the next app update.</div>' : ''}
    <label class="btn primary scan-pick"><input type="file" id="scanFile" accept="image/*" hidden>Choose or take a photo</label>
    <div id="scanBusy" class="muted" hidden><span class="spin"></span> Reading the notes… this takes about half a minute.</div>
    <div class="sheet-foot"><button class="btn" data-close>Cancel</button></div>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#scanFile', el).onchange = async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      $('.scan-pick', el).hidden = true; $('#scanBusy', el).hidden = false;
      try {
        const [image] = await Promise.all([shrinkPhoto(f), loadRecentFoods().catch(() => null)]);
        const res = await api('POST', 'scan', { baby_id: S.babyId, image, media_type: 'image/jpeg' });
        if ($('#sheetWrap').hidden || !$('#scanBusy', el)) return; // closed while reading
        const read = (Array.isArray(res.entries) ? res.entries : []).filter((e) => e && typeof e === 'object');
        if (!read.length) throw new Error('No entries found in that photo.');
        openScanReview((day) => read.map((e) => aiRow(e, day)),
          '<p class="muted" style="font-size:13px;margin-top:-6px">Read by Claude. Amber notes mark what it wasn\'t sure about.</p>');
      } catch (err) {
        toast(err.message);
        if ($('#scanBusy', el)) { $('#scanBusy', el).hidden = true; $('.scan-pick', el).hidden = false; ev.target.value = ''; }
      }
    };
  });
}
