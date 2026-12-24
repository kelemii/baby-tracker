'use strict';
/* CSV import. Reads two formats, both converted to entries in the browser
   (so times are read in the phone's own time zone) and sent to api/import:
   1. The import template (import-template.csv): one row per event, local times.
   2. This app's own "Export CSV" file, so an export can be restored. */

function parseCSV(text) {
  const rows = []; let row = [], cell = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

// "2026-12-01 08:15", "2026-12-01T08:15:00", "12/1/2026 8:15 PM", or ISO with Z/offset
function parseWhen(v) {
  v = (v || '').trim();
  if (!v) return null;
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(v)) { const t = Date.parse(v); return isNaN(t) ? null : t; }
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
  let y, mo, d, h = 0, mi = 0, s = 0, ap;
  if (m) [, y, mo, d, h = 0, mi = 0, s = 0, ap] = m;
  else {
    m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
    if (!m) return null;
    [, mo, d, y, h = 0, mi = 0, s = 0, ap] = m;
    if (y.length === 2) y = '20' + y;
  }
  h = +h;
  if (ap) { const pm = /^p/i.test(ap); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
  if (h > 23 || +mi > 59 || +s > 59) return null;
  const dt = new Date(+y, +mo - 1, +d, h, +mi, +s);
  // a date that doesn't exist (31 February) would quietly become another day
  if (isNaN(dt.getTime()) || dt.getMonth() !== +mo - 1 || dt.getDate() !== +d) return null;
  return dt.getTime();
}

const num = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isNaN(n) ? null : n; };

function toMl(amount, unit) {
  const n = num(amount); if (n == null) return null;
  unit = (unit || P().volume).toLowerCase();
  return unit.startsWith('oz') ? n * OZ : n;
}
function toGrams(amount, unit) {
  const s = String(amount || '').toLowerCase();
  const lbOz = s.match(/([\d.]+)\s*(?:lb|lbs|pounds?)\s*(?:([\d.]+)\s*(?:oz|ounces?))?/);
  if (lbOz) return (+lbOz[1] * 16 + (+lbOz[2] || 0)) / 16 * LB;
  const n = num(s); if (n == null) return null;
  unit = (unit || s.replace(/[\d.\s]/g, '') || P().weight).toLowerCase();
  if (unit.startsWith('kg')) return n * 1000;
  if (unit === 'g' || unit.startsWith('gram')) return n;
  if (unit.startsWith('oz')) return n / 16 * LB;
  return n * LB; // lb
}
function toCm(v) {
  const s = String(v || '').toLowerCase(); const n = num(s); if (n == null) return null;
  if (s.includes('cm')) return n;
  if (s.includes('in') || s.includes('"')) return n * IN;
  return P().length === 'in' ? n * IN : n;
}
function toC(amount, unit) {
  const n = num(amount); if (n == null) return null;
  unit = (unit || '').toUpperCase().replace('°', '');
  if (unit === 'C' || (!unit && (P().temp === 'C' || n < 50))) return n;
  return (n - 32) * 5 / 9;
}

const TYPE_ALIASES = {
  feed: 'feed', feeding: 'feed', bottle: 'feed', formula: 'feed', solids: 'feed', solid: 'feed', food: 'feed', meal: 'feed',
  diaper: 'diaper', diapers: 'diaper', nappy: 'diaper', wet: 'diaper', dirty: 'diaper', poop: 'diaper', pee: 'diaper',
  sleep: 'sleep', nap: 'sleep', growth: 'growth', weight: 'growth', height: 'growth', length: 'growth',
  medicine: 'medicine', medication: 'medicine', meds: 'medicine', temp: 'temp', temperature: 'temp',
  nursing: 'nursing', nurse: 'nursing', breast: 'nursing', breastfeed: 'nursing', breastfeeding: 'nursing', 'breast feed': 'nursing', 'breast feeding': 'nursing', 'breast-feeding': 'nursing',
  pumping: 'pumping', pump: 'pumping', pumped: 'pumping',
  vaccine: 'vaccine', vaccination: 'vaccine', immunization: 'vaccine', immunisation: 'vaccine', milestone: 'milestone',
  tummy: 'tummy', 'tummy time': 'tummy', bath: 'bath', note: 'note', notes: 'note', other: 'note',
};
// a "feed" row with one of these as its subtype is nursing (a bottle of breast milk is not)
const NURSING_SUB = /^(breast|breast\s*-?\s*feed(ing)?|nurs(e|ing)|left|right|both sides|l|r)$/i;
const SIDE_ALIASES = { left: 'left', l: 'left', right: 'right', r: 'right' };
// "left 10 right 8" (minutes, or an amount), in either order: { left: 10, right: 8 }, or null.
// A side named twice counts both times.
const SIDE_NUMBER = /\b(left|right|l|r)\b\s*[:=]?\s*(\d+(?:\.\d+)?)(?:\s*(?:minutes?|mins?|m|ml|oz)\b)?/gi;
function sideNumbers(text) {
  const out = {};
  for (const [, side, n] of text.matchAll(SIDE_NUMBER)) { const s = SIDE_ALIASES[side.toLowerCase()]; out[s] = (out[s] || 0) + +n; }
  return Object.keys(out).length ? out : null;
}
// what else such a text says, for the note
const besidesSides = (text) => text.replace(SIDE_NUMBER, ' ').replace(/\s+/g, ' ').replace(/^[\s,;.&+/]+|[\s,;&+/]+$/g, '').replace(/^and$/i, '');
const DIAPER_KINDS = { wet: 'wet', pee: 'wet', dirty: 'dirty', poop: 'dirty', bm: 'dirty', mixed: 'mixed', both: 'mixed', 'wet + dirty': 'mixed', 'wet and dirty': 'mixed', dry: 'dry', clean: 'dry' };
const CONTENT_ALIASES = { formula: 'formula', 'breast milk': 'breastmilk', breastmilk: 'breastmilk', 'expressed milk': 'breastmilk', milk: 'breastmilk', mixed: 'mixed' };

// Turn one template row (object keyed by lower-case header) into an entry
function templateRow(r) {
  const rawType = (r.type || '').trim().toLowerCase();
  const type = ['feed', 'feeding'].includes(rawType) && NURSING_SUB.test((r.subtype || '').trim()) ? 'nursing' : ownKey(TYPE_ALIASES, rawType) && TYPE_ALIASES[rawType];
  if (!type) throw new Error(`unknown type "${r.type}"`);
  const start = parseWhen(r.start || [r.date, r.time].filter(Boolean).join(' '));
  if (start == null) throw new Error(`can't read the start time "${r.start || r.date || ''}"`);
  let end = parseWhen(r.end);
  if (end == null && /^\d{1,2}:\d{2}/.test(r.end || '')) {
    // time only: same day as start, or the next day for overnight sleeps ("23:30" → "01:15")
    const d = new Date(start);
    end = parseWhen(`${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${r.end}`);
    if (end != null && end < start) end = addDays(end, 1);
  }
  const dur = num(r.duration_min);
  if (end == null && dur != null) end = start + dur * 60e3;
  if (end != null && end < start) throw new Error('end is before start');
  const sub = (r.subtype || '').trim().toLowerCase();
  const details = (r.details || '').trim();
  const note = (r.note || '').trim() || null;
  const e = { type, start, end: end ?? start, data: {}, note };

  switch (type) {
    case 'feed': {
      const solids = ['solids', 'solid', 'food', 'meal'].includes(rawType) || ['solids', 'solid', 'food'].includes(sub);
      if (solids) {
        const name = details || (['solids', 'solid', 'food'].includes(sub) ? '' : sub);
        if (!name) throw new Error('solids need the food in details');
        // use the food list's calories when the name (and unit, if given) match
        const f = (S.foods || []).find((x) => x.name.toLowerCase() === name.toLowerCase());
        const amt = num(r.amount), unit = (r.unit || '').trim().toLowerCase();
        const item = f && amt != null && (!unit || unit === f.unit)
          ? { food_id: f.id, name: f.name, amount: amt, unit: f.unit, kcal: Math.round(amt * f.kcal * 10) / 10 }
          : { name, amount: r.amount ? `${r.amount} ${r.unit || ''}`.trim() : null, unit: null, kcal: 0 };
        e.data = { method: 'solids', items: [item], kcal: item.kcal, food: item.name };
        break;
      }
      const ml = toMl(r.amount, r.unit);
      if (ml == null) throw new Error('bottle feed needs an amount');
      e.data = { method: 'bottle', amount: Math.round(ml * 10) / 10, contents: CONTENT_ALIASES[sub] || CONTENT_ALIASES[details.toLowerCase()] || 'formula' };
      break;
    }
    case 'nursing': {
      // the subtype is the side (with minutes for both in details: the side that was last)
      const side = ownKey(SIDE_ALIASES, sub) ? SIDE_ALIASES[sub] : null, both = sideNumbers(details);
      if (both) {
        const turns = [];
        let t = start;
        for (const s of side === 'left' ? ['right', 'left'] : ['left', 'right']) if (both[s] > 0) { turns.push({ side: s, start: t, end: t + both[s] * 60e3 }); t += both[s] * 60e3; }
        e.data = { turns }; e.end = t;
        e.note = [besidesSides(details), note].filter(Boolean).join(' · ') || null;
      } else {
        if (side) e.data = { turns: [{ side, start, end: e.end }] }; // else the sides aren't known, only the length
        // what has no place of its own (a weighed amount, say) is kept in the note
        e.note = [details, r.amount && `${r.amount} ${r.unit || ''}`.trim(), note].filter(Boolean).join(' · ') || null;
      }
      break;
    }
    case 'pumping': {
      const side = ownKey(SIDE_ALIASES, sub) ? SIDE_ALIASES[sub] : null, both = sideNumbers(details);
      const ml = (v) => { const n = toMl(v, r.unit); return n == null ? null : Math.round(n * 10) / 10; };
      if (both) {
        e.data = Object.fromEntries(Object.entries(both).map(([s, v]) => [s, ml(v)]));
        e.note = [besidesSides(details), note].filter(Boolean).join(' · ') || null;
      } else {
        if (ml(r.amount) == null) throw new Error('pumping needs an amount');
        e.data = { [side || 'amount']: ml(r.amount) };
        if (details) e.note = [details, note].filter(Boolean).join(' · ');
      }
      break;
    }
    case 'diaper': {
      const kind = (ownKey(DIAPER_KINDS, sub) && DIAPER_KINDS[sub]) || (ownKey(DIAPER_KINDS, rawType) && DIAPER_KINDS[rawType]);
      if (!kind) throw new Error(`diaper subtype should be wet, dirty, mixed or dry (got "${r.subtype}")`);
      e.data = { kind };
      if (details && POOP_COLORS[details.toLowerCase()]) e.data.color = details.toLowerCase();
      else if (details) e.note = [details, note].filter(Boolean).join(' · ');
      break;
    }
    case 'sleep': case 'tummy':
      if (e.end === start) throw new Error(`${type} needs an end time or duration_min`);
      break;
    case 'growth': {
      const w = r.amount ? toGrams(r.amount, r.unit) : null;
      const len = toCm(r.length), head = toCm(r.head);
      if (w == null && len == null && head == null) throw new Error('growth needs a weight, length or head');
      e.data = { weight: w, length: len, head };
      break;
    }
    case 'medicine':
      if (!details) throw new Error('medicine needs a name in details');
      e.data = { name: details, dose: [r.amount, r.unit].filter(Boolean).join(' ') || null };
      break;
    case 'vaccine': case 'milestone': {
      if (!details) throw new Error(`${type} needs a name in details`);
      const date = dayOf(start); // the day counts, not the time
      e.start = e.end = noonOf(date);
      e.data = type === 'vaccine' ? filled({}, { name: details, dose: (r.subtype || '').trim(), date, provider: r.provider, lot: r.lot }) : { name: details, date };
      break;
    }
    case 'temp': {
      const c = toC(r.amount, r.unit);
      if (c == null) throw new Error('temperature needs an amount');
      e.data = { value: Math.round(c * 100) / 100 };
      break;
    }
    case 'note':
      if (!note && details) e.note = details;
      if (!e.note) throw new Error('note is empty');
      break;
  }
  return { entry: e };
}

// One row of this app's own export
function exportRow(r) {
  const type = r.type;
  if (!ownKey(TYPES, type)) return { skip: `type "${type}" is not used any more` };
  let data = {};
  try { data = JSON.parse(r.details || '{}'); } catch { throw new Error('details column is not valid JSON'); }
  if (type === 'feed' && !['bottle', 'solids'].includes(data.method)) return { skip: 'a kind of feed this version doesn\'t know' };
  const start = parseWhen(r.start_utc); if (start == null) throw new Error('bad start_utc');
  const end = parseWhen(r.end_utc);
  // the export puts an apostrophe before text a spreadsheet would run as a formula
  const note = /^'[=+\-@]/.test(r.note || '') ? r.note.slice(1) : r.note;
  return { entry: { type, start, end: end ?? start, data, note: note || null } };
}

function parseImport(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) throw new Error('The file has no data rows.');
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const native = head.includes('start_utc');
  if (!native && !head.includes('type')) throw new Error('No "type" column found. Start from the import template.');
  const out = { entries: [], skipped: {}, errors: [] };
  rows.slice(1).forEach((cells, i) => {
    const r = Object.fromEntries(head.map((h, j) => [h, (cells[j] ?? '').trim()]));
    try {
      const res = native ? exportRow(r) : templateRow(r);
      if (res.skip) out.skipped[res.skip] = (out.skipped[res.skip] || 0) + 1;
      else out.entries.push(res.entry);
    } catch (err) { out.errors.push(`Row ${i + 2}: ${err.message}`); }
  });
  return out;
}

function importSheet() {
  openSheet(`<h3>Import</h3>
    <p class="muted" style="margin-top:-6px">Choose a CSV file: either one made from the
      <a href="import-template.csv" download>import template</a>, or a file from this app's Export.
      Times without a time zone are read as this phone's local time. Entries that are already there are skipped.</p>
    <label class="field"><span>Import into</span><select id="impBaby">${S.babies.map((b) => `<option value="${b.id}" ${b.id === S.babyId ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}</select></label>
    <label class="field"><span>CSV file</span><input type="file" id="impFile" accept=".csv,text/csv,text/plain"></label>
    <div id="impPreview" role="status"></div>
    <button type="button" class="link" id="impGo" hidden></button>
    <div class="sheet-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="impReview" disabled>Review and edit</button></div>`, (el) => {
    let parsed = null;
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#impFile', el).onchange = async (ev) => {
      const f = ev.target.files[0]; if (!f) return;
      const prev = $('#impPreview', el), go = $('#impGo', el), rev = $('#impReview', el);
      try { parsed = parseImport(await f.text()); }
      catch (err) { parsed = null; prev.innerHTML = `<div class="card" style="color:var(--danger)">${esc(err.message)}</div>`; rev.disabled = true; go.hidden = true; return; }
      const counts = {};
      parsed.entries.forEach((e) => { const k = e.type === 'feed' ? (e.data.method === 'solids' ? 'Solids' : 'Bottle feeds') : typeOf(e.type).label; counts[k] = (counts[k] || 0) + 1; });
      // (not Math.min(...list): a long file has more entries than a function takes arguments)
      const first = parsed.entries.reduce((m, e) => Math.min(m, e.start), Infinity), last = parsed.entries.reduce((m, e) => Math.max(m, e.start), -Infinity);
      const span = parsed.entries.length ? `${new Date(first).toLocaleDateString()} – ${new Date(last).toLocaleDateString()}` : '';
      prev.innerHTML = `<div class="card stack" style="margin-bottom:12px">
        <div><b>${parsed.entries.length} entries ready</b>${span ? ` <span class="muted">(${span})</span>` : ''}</div>
        ${Object.keys(counts).length ? `<div class="muted">${Object.entries(counts).map(([k, v]) => `${v} ${esc(k.toLowerCase())}`).join(' · ')}</div>` : ''}
        ${Object.entries(parsed.skipped).map(([k, v]) => `<div class="muted">Skipping ${v} (${esc(k)})</div>`).join('')}
        ${parsed.errors.length ? `<div style="color:var(--danger)">${parsed.errors.length} row${parsed.errors.length === 1 ? '' : 's'} can't be read:</div>
          <div class="muted" style="max-height:140px;overflow:auto" tabindex="0" role="group" aria-label="Rows that can't be read">${parsed.errors.slice(0, 50).map(esc).join('<br>')}${parsed.errors.length > 50 ? '<br>…' : ''}</div>` : ''}
      </div>`;
      rev.disabled = !parsed.entries.length;
      go.hidden = !parsed.entries.length;
      go.textContent = `Import all ${parsed.entries.length} now, without reviewing`;
    };
    const rows = () => [...parsed.entries].sort((a, b) => a.start - b.start).map((e) => ({ on: true, ...e }));
    // look through the entries, untick or change any, then import
    $('#impReview', el).onclick = () => {
      if (!parsed) return;
      const babyId = +$('#impBaby', el).value, name = S.babies.find((b) => b.id === babyId)?.name || '';
      openReview({ title: 'Import', babyId, rows: rows(), head: () => `<p class="muted" style="font-size:13px;margin-top:-6px">Into ${esc(name)}'s log.</p>` });
    };
    $('#impGo', el).onclick = async () => {
      if (!parsed) return;
      review = { babyId: +$('#impBaby', el).value, rows: rows() };
      $('#impGo', el).disabled = true; $('#impGo', el).textContent = 'Importing…';
      await importReview();
    };
  });
}

// ---------------------------------------------------------------- review before importing
// One list for CSV files and scanned notes. Each row is an entry that is not
// saved yet: { on, type, start, end, data, note, raw?, flags?, edited? }. Tick or
// untick rows, tap one to change it in the same form History uses, then import
// what is ticked.
//   review = { rows, babyId, title, head() -> extra HTML under the title,
//              wire(el) for controls in that HTML, retype(i) (scans only) }
let review = null;
const REVIEW_PAGE = 200; // rows drawn at a time; a long file shows "Show more"

function openReview(opts) {
  review = { shown: REVIEW_PAGE, scroll: 0, ...opts };
  showReview();
}

function reviewRowHtml(r, i) {
  const at = DATED.has(r.type) ? dateText(recordDate(r)) : fmtTime(r.start);
  const d = describe(r), flags = r.flags || [];
  const kind = r.type === 'feed' && r.data?.method === 'solids' ? 'solids' : r.type;
  const span = TIMER_TYPES.has(r.type) && r.end > r.start;
  return `<div class="scan-row ${r.on ? '' : 'off'} ${flags.length ? 'flag' : ''}" data-t="${esc(kind)}">
    <label class="scan-on"><input type="checkbox" data-on="${i}" ${r.on ? 'checked' : ''} aria-label="Import ${at} ${esc(d.title)}"></label>
    <button type="button" class="scan-main" data-row="${i}">
      <span class="ic" aria-hidden="true">${d.icon}</span>
      <span class="scan-txt"><b>${at}${span ? ` – ${fmtTime(r.end)}` : ''}</b> ${esc(d.title)}${d.det ? `<small> · ${esc(d.det)}</small>` : ''}
        ${r.raw ? `<span class="scan-raw">“${esc(r.raw)}”</span>` : ''}
        ${r.edited ? '<span class="scan-flag ok">Changed</span>' : ''}${flags.map((f) => `<span class="scan-flag">${esc(f)}</span>`).join('')}</span>
      <span class="chev" aria-hidden="true">›</span></button>
    ${review?.retype && i >= 0 ? `<button type="button" class="scan-re" data-retype="${i}" aria-label="Aa: retype ${at} ${esc(d.title)} as text">Aa</button>` : ''}</div>`;
}

function renderReview() {
  const rv = review, el = $('#sheet'), rows = rv.rows;
  const n = rows.filter((r) => r.on).length, flagged = rows.filter((r) => r.on && r.flags?.length).length;
  const days = new Set(rows.map((r) => startOfDay(r.start)));
  let html = '', last = null;
  rows.slice(0, rv.shown).forEach((r, i) => {
    const day = startOfDay(r.start);
    if (days.size > 1 && day !== last) html += `<div class="day-h" role="heading" aria-level="4"><b>${esc(dayLabel(day))}</b></div>`;
    last = day;
    html += reviewRowHtml(r, i);
  });
  if (rows.length > rv.shown) html += `<button type="button" class="btn block" id="rvMore">Show ${Math.min(REVIEW_PAGE, rows.length - rv.shown)} more (${rows.length - rv.shown} not shown)</button>`;
  $('#rvList', el).innerHTML = html;
  $('#rvSum', el).textContent = `${rows.length} found · ${n} selected${flagged ? ` · ${flagged} to check` : ''}`;
  $('#rvGo', el).textContent = `Import ${n} ${n === 1 ? 'entry' : 'entries'}`;
  $('#rvGo', el).disabled = !n;
}

function showReview() {
  const rv = review;
  rv.editing = false;
  openSheet(`<h3>${emo('📝')}${esc(rv.title)}</h3>
    <p class="muted" id="rvSum" role="status"></p>${rv.head?.() || ''}
    <div class="rv-bar"><button type="button" class="link" id="rvAll">Select all</button><button type="button" class="link" id="rvNone">Select none</button></div>
    <div id="rvList" class="scan-list"></div>
    <p class="muted" style="font-size:13px">Tap an entry to change anything about it. Nothing is saved until you import; entries that are already there are skipped.</p>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" id="rvGo"></button></div>`, (el) => {
    renderReview();
    el.scrollTop = rv.scroll;
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#rvAll', el).onclick = () => { rv.rows.forEach((r) => (r.on = true)); renderReview(); };
    $('#rvNone', el).onclick = () => { rv.rows.forEach((r) => (r.on = false)); renderReview(); };
    $('#rvList', el).addEventListener('change', (ev) => { const i = ev.target.dataset.on; if (i != null) { rv.rows[i].on = ev.target.checked; renderReview(); } });
    $('#rvList', el).addEventListener('click', (ev) => {
      if (ev.target.closest('#rvMore')) { rv.shown += REVIEW_PAGE; return renderReview(); }
      const re = ev.target.closest('[data-retype]');
      if (re) return rv.retype(+re.dataset.retype);
      const b = ev.target.closest('[data-row]');
      if (b) editReviewRow(+b.dataset.row);
    });
    $('#rvGo', el).onclick = importReview;
    rv.wire?.(el);
  });
}

// open the usual entry form on one row; saving it changes the row, not the log
function editReviewRow(i) {
  const rv = review, r = rv.rows[i];
  rv.scroll = $('#sheet').scrollTop;
  rv.editing = true;
  draft = { done: (out) => { rv.rows[i] = { ...r, ...out, end: out.end ?? out.start, on: true, edited: true, flags: [] }; showReview(); } };
  openEdit({ type: r.type, start: r.start, end: r.end ?? r.start, data: r.data || {}, note: r.note || '' });
}

async function importReview() {
  const rv = review;
  const entries = rv.rows.filter((r) => r.on).map((r) => ({ type: r.type, start: r.start, end: r.end ?? r.start, data: r.data || {}, note: r.note || null }));
  const go = $('#rvGo');
  if (go) { go.disabled = true; go.textContent = 'Importing…'; }
  try {
    const res = await api('POST', 'import', { baby_id: rv.babyId, entries });
    review = null; closeSheet(); await refresh();
    const rejected = res.rejected ?? res.errors.length;
    toast(`Imported ${res.added}${res.duplicates ? ` · ${res.duplicates} already there` : ''}${rejected ? ` · ${rejected} rejected` : ''}`);
  } catch (err) {
    toast(err.message);
    if ($('#rvList')) renderReview(); else { const b = $('#impGo'); if (b) { b.disabled = false; b.textContent = `Import all ${rv.rows.length} now, without reviewing`; } }
  }
}
