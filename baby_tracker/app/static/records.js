'use strict';
/* Vaccine records and milestones: things that have a date, not a time. The app says
   nothing about which vaccine is due or when a milestone is expected; it only keeps
   what the family enters. Uses helpers from app.js.

   The day is kept as text in data.date ("2026-12-01"), so it stays the same day when
   the phone is in another time zone. `start` is noon of that day, for sorting. */

const DATED = new Set(['vaccine', 'milestone']);
const isDate = (v) => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v);
const noonOf = (date) => new Date(`${date}T12:00:00`).getTime();
const dayOf = (ms) => toInput(ms).slice(0, 10);
const recordDate = (e) => (isDate(e.data?.date) ? e.data.date : dayOf(e.start));
// the day it is listed under in History, whatever time zone the phone is in now
const listedDay = (e) => (DATED.has(e.type) && startOfDay(noonOf(recordDate(e)))) || startOfDay(e.start);
const dateText = (date) => new Date(`${date}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });

// Things families like to note down: no ages and no order that says what comes first.
// The ones already noted are left out; anything else can be typed.
const MILESTONES = {
  Moving: ['Holds head up', 'Rolls over', 'Sits without help', 'Crawls', 'Pulls up to stand', 'Stands alone', 'First steps'],
  'Playing and talking': ['First smile', 'First laugh', 'Babbles', 'Waves', 'Claps', 'Points at things', 'First word'],
  Firsts: ['First bath', 'First tooth', 'First solid food', 'First haircut', 'First trip', 'First swim'],
};

const vaccineDetail = (d) => [d.dose, d.provider, d.lot && `lot ${d.lot}`].filter(Boolean).join(' · ');
// "at 3 months, 1 wk": how old the child was, from the birth date
function ageThen(e) {
  const birth = baby()?.birth, date = recordDate(e);
  return birth && date >= birth ? `at ${babyAge(birth, noonOf(date)).replace(/ old$/, '')}` : '';
}
const milestoneDetail = (e) => ['Milestone', ageThen(e)].filter(Boolean).join(' · ');

const RECORDS = {
  vaccine: { icon: '💉', title: 'Vaccines', add: '+ Add vaccine', empty: 'No vaccines recorded yet.',
    about: 'Your own list of what was given. Naplet doesn\'t know which vaccines are due: ask your provider, and keep the official record too.' },
  milestone: { icon: '🌟', title: 'Milestones', add: '+ Add milestone', empty: 'No milestones noted yet.', about: '' },
};
const loadRecords = (type) => entries(0, undefined, type)
  .then((list) => list.sort((a, b) => recordDate(b).localeCompare(recordDate(a)) || b.id - a.id));

async function recordsSheet(type) {
  const r = RECORDS[type], head = `<h3><span>${emo(r.icon)} ${r.title}</span></h3>`, forBaby = S.babyId;
  openSheet(`${head}<div class="empty">Loading…</div>`);
  const mark = $('#sheet').firstChild;
  let list;
  try { list = await loadRecords(type); } catch (err) { toast(err.message); if (mark.isConnected) closeSheet(); return; }
  if (!mark.isConnected || $('#sheetWrap').hidden || S.babyId !== forBaby) return; // closed, or something else was opened meanwhile
  openSheet(`${head}
    <button type="button" class="btn primary block" id="recAdd" data-type="${type}">${r.add}</button>
    ${r.about ? `<p class="muted" style="margin:12px 2px">${r.about}</p>` : ''}
    <div class="card list-card" style="margin-top:12px">${list.map((e) => `<button type="button" class="row" data-t="${type}" data-rec="${e.id}"><span class="ic" aria-hidden="true">${r.icon}</span>
      <span class="main"><span class="ttl">${esc(describe(e).title)}</span><span class="det">${esc([type === 'vaccine' ? vaccineDetail(e.data) : ageThen(e), e.note].filter(Boolean).join(' · '))}</span></span>
      <span class="when">${esc(dateText(recordDate(e)))}</span></button>`).join('') || `<div class="empty">${r.empty}</div>`}</div>
    <div class="sheet-foot"><button type="button" class="btn block" data-close>Close</button></div>`, (el) => {
    const back = () => recordsSheet(type);
    $('#recAdd', el).onclick = () => recordSheet(type, null, { list, back });
    $$('[data-rec]', el).forEach((b) => (b.onclick = () => recordSheet(type, list.find((e) => e.id === +b.dataset.rec), { list, back })));
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
  });
}

// Something was saved or undone while a list is open (Undo after a delete): show it again
function recordsChanged() {
  const b = $('#recAdd');
  if (b && !$('#sheetWrap').hidden) recordsSheet(b.dataset.type);
}

// `list`: what is recorded already; `back`: where to go after saving or deleting;
// `same`: the day and provider of the visit that is being entered
const recordSheet = (type, entry, opts = {}) => (type === 'vaccine' ? vaccineSheet : milestoneSheet)(entry, opts);

const dateField = (date) => `<label class="field"><span>Date</span><input type="date" name="date" aria-required="true" max="${dayOf(Date.now())}" value="${esc(date)}"></label>`;
function readDate(fd, entry) {
  if (!isDate(fd.date)) throw bad('date', 'Set the date');
  if (fd.date > dayOf(Date.now())) throw bad('date', 'That date is in the future');
  // a day that wasn't changed keeps its exact moment
  return { date: fd.date, start: entry && fd.date === recordDate(entry) ? entry.start : noonOf(fd.date) };
}
// quick picks that fill in a text field
const pickChips = (field, values, label) => (values.length ? `<div class="quick" role="group" aria-label="${label}">${values.map((v) => `<button type="button" class="chip" data-fill="${field}" data-v="${esc(v)}">${esc(v)}</button>`).join('')}</div>` : '');
const wirePicks = () => $$('#sheet [data-fill]').forEach((c) => (c.onclick = () => { $(`#sheet [name="${c.dataset.fill}"]`).value = c.dataset.v; }));
const usedBefore = (list, key) => [...new Map(list.filter((e) => typeof e.data?.[key] === 'string' && e.data[key].trim()).map((e) => [e.data[key].trim().toLowerCase(), e.data[key].trim()])).values()].slice(0, 8);
// the details with only what was filled in
const filled = (d, more) => Object.fromEntries(Object.entries({ ...d, ...more }).filter(([, v]) => v !== '' && v != null));

function vaccineSheet(entry, { list = [], back = null, same = null } = {}) {
  const d = entry?.data || {}, importing = !!draft;
  let again = false, visit = null;
  formSheet(`${title('vaccine', entry ? 'Edit vaccine' : 'Vaccine')}
    ${F.text('name', 'Vaccine', d.name, 'As written on the record', true)}
    ${entry ? '' : pickChips('name', usedBefore(list, 'name'), 'Vaccines recorded before')}
    ${F.text('dose', 'Dose', d.dose, 'e.g. 1st')}
    ${dateField(entry ? recordDate(entry) : same?.date || dayOf(Date.now()))}
    ${F.text('provider', 'Provider', d.provider ?? same?.provider, 'Doctor, clinic or pharmacy')}
    ${entry || same ? '' : pickChips('provider', usedBefore(list, 'provider'), 'Providers recorded before')}
    ${F.text('lot', 'Lot number', d.lot)}
    ${F.note(entry?.note)}
    ${entry || importing ? '' : '<button type="button" class="btn block" id="vAgain">Save, and add another from this visit</button>'}
    ${F.foot(entry)}`, entry, (fd) => {
    const name = fd.name.trim();
    if (!name) throw bad('name', 'Enter the vaccine');
    const { date, start } = readDate(fd, entry);
    visit = { date, provider: fd.provider.trim() };
    return { type: 'vaccine', start, end: start, data: filled(d, { name, dose: fd.dose.trim(), date, provider: visit.provider, lot: fd.lot.trim() }), note: fd.note };
  }, async () => {
    if (!again) return back?.();
    const now = await loadRecords('vaccine').catch(() => list);
    if ($('#sheetWrap').hidden) vaccineSheet(null, { list: now, back, same: visit });
  });
  const el = $('#sheet');
  wirePicks();
  $('button[type="submit"]', el).onclick = () => { again = false; };
  if ($('#vAgain', el)) $('#vAgain', el).onclick = () => { again = true; $('form', el).requestSubmit(); };
}

function milestoneSheet(entry, { list = [], back = null } = {}) {
  const d = entry?.data || {}, have = new Set(list.map((e) => String(e.data?.name || '').trim().toLowerCase()));
  formSheet(`${title('milestone', entry ? 'Edit milestone' : 'Milestone')}
    ${F.text('name', 'Milestone', d.name, 'Pick one below, or type your own', true)}
    ${dateField(entry ? recordDate(entry) : dayOf(Date.now()))}
    ${F.note(entry?.note)}
    ${entry ? '' : Object.entries(MILESTONES).map(([group, names]) => {
    const left = names.filter((n) => !have.has(n.toLowerCase()));
    return left.length ? `<div class="pick-ttl" aria-hidden="true">${group}</div>${pickChips('name', left, group)}` : '';
  }).join('')}
    ${F.foot(entry)}`, entry, (fd) => {
    const name = fd.name.trim();
    if (!name) throw bad('name', 'Pick or type a milestone');
    const { date, start } = readDate(fd, entry);
    return { type: 'milestone', start, end: start, data: filled(d, { name, date }), note: fd.note };
  }, () => back?.());
  wirePicks();
}
