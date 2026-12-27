'use strict';
/* Baby Tracker front end: plain JS, no build step. All URLs are relative so it
   works under Home Assistant's ingress path prefix. */

// ---------------------------------------------------------------- utilities
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ownKey = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// an emoji that only decorates the words next to it: shown, not read out
const emo = (e) => `<span aria-hidden="true">${e}</span>`;
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const OZ = 29.5735, LB = 453.592, IN = 2.54;

// Inside the Naplet app, the app answers these requests through this bridge: from the
// phone's database, or by passing them to the person's own server.
const localApi = () => window.webkit?.messageHandlers?.napletApi;

async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  try {
    let status, data, ok;
    if (localApi()) {
      // a JSON round trip gives the app plain values (no undefined, no Dates)
      const r = await localApi().postMessage({ method, path, body: body === undefined ? null : JSON.parse(JSON.stringify(body)) });
      ({ status, data } = r); ok = status >= 200 && status < 300;
    } else {
      let r;
      try { r = await fetch('api/' + path, opts); } catch { throw new Error("Can't reach the server. Check the connection and try again."); }
      data = await r.json().catch(() => ({})); status = r.status; ok = r.ok;
      if (!ok && !data.error) data.error = r.statusText;
    }
    if (status === 401) signedOut();
    serverAnswered(status);
    if (!ok) { const err = new Error(tooNewFor(status, data.error || 'Something went wrong')); err.status = status; throw err; }
    S.okAt = Date.now();
    $('#sync').classList.remove('err');
    if (method !== 'GET') nativeChanged();
    return data;
  } catch (e) {
    $('#sync').classList.add('err');
    throw e;
  }
}

// The phone port answers 401 once this phone has been removed in Home Assistant.
// Asking again every 20 seconds would only get this network locked out for an
// hour (see direct.py), so the page stops refreshing itself.
function signedOut() {
  if (S.signedOut) return;
  S.signedOut = true;
  toast('This phone was signed out. Pair it again from Home Assistant.');
}

const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const pad = (n) => String(n).padStart(2, '0');
function toInput(ms) { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; }
// "@<ms>" is an exact time a form kept because its field wasn't touched (see formSheet)
const fromInput = (v) => (!v ? null : v[0] === '@' ? +v.slice(1) : new Date(v).getTime());

function fmtDur(ms, secs = false) {
  ms = Math.max(0, ms);
  const h = Math.floor(ms / HOUR), m = Math.floor((ms % HOUR) / MIN), s = Math.floor((ms % MIN) / 1000);
  if (secs) return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  if (h) return `${h}h ${m}m`;
  return ms > 0 && ms < MIN ? '<1m' : `${m}m`;
}
function ago(ms) {
  const d = Date.now() - ms;
  if (d < MIN) return 'just now';
  return fmtDur(d) + ' ago';
}
function dayLabel(ms) {
  const t = startOfDay(Date.now());
  if (ms >= t) return 'Today';
  if (ms >= addDays(t, -1)) return 'Yesterday';
  return new Date(ms).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
}
function babyAge(birth, at = Date.now()) {
  if (!birth) return '';
  const b = new Date(birth + 'T00:00:00');
  // midnight to midnight, rounded: a day with a clock change is 23 or 25 hours long
  const days = Math.round((startOfDay(at) - b.getTime()) / DAY);
  if (days < 0) return `due in ${-days} days`;
  if (days < 14) return `${days} day${days === 1 ? '' : 's'} old`;
  if (days < 91) { const w = Math.floor(days / 7), d = days % 7; return `${w} weeks${d ? `, ${d} day${d === 1 ? '' : 's'}` : ''} old`; }
  const now = new Date(at); let months = (now.getFullYear() - b.getFullYear()) * 12 + now.getMonth() - b.getMonth();
  if (now.getDate() < b.getDate()) months--;
  if (months < 24) { const anchor = new Date(b); anchor.setMonth(b.getMonth() + months); const w = Math.floor((now - anchor) / (7 * DAY)); return `${months} months${w ? `, ${w} wk` : ''} old`; }
  return `${Math.floor(months / 12)} years old`;
}

// units: stored canonically as ml, grams, cm, °C
const P = () => S.prefs;
// The unit names are put into the page as they are, so only the known ones are
// kept (settings can arrive from another phone).
const UNITS = { volume: ['oz', 'ml'], weight: ['lb', 'kg'], length: ['in', 'cm'], temp: ['F', 'C'] };
function cleanPrefs(p) {
  const out = { ...(p || {}) };
  for (const [k, opts] of Object.entries(UNITS)) if (!opts.includes(out[k])) out[k] = opts[0];
  return out;
}
const round1 = (n) => String(Math.round(n * 10) / 10);
const volIn = (v) => (v === '' || v == null ? null : P().volume === 'oz' ? +v * OZ : +v);
const volOut = (ml) => (ml == null ? '' : P().volume === 'oz' ? round1(ml / OZ) : String(Math.round(ml)));
const vol = (ml) => (ml == null ? '' : `${volOut(ml)} ${P().volume}`);
const lenIn = (v) => (v === '' || v == null ? null : P().length === 'in' ? +v * IN : +v);
const lenOut = (cm) => (cm == null ? '' : P().length === 'in' ? round1(cm / IN) : round1(cm));
const len = (cm) => (cm == null ? '' : `${lenOut(cm)} ${P().length}`);
const tempIn = (v) => (v === '' || v == null ? null : P().temp === 'F' ? (+v - 32) * 5 / 9 : +v);
const tempOut = (c) => (c == null ? '' : P().temp === 'F' ? round1(c * 9 / 5 + 32) : round1(c));
function weight(g) {
  if (g == null) return '';
  if (P().weight === 'kg') return `${round1(g / 1000)} kg`;
  const totalOz = g / LB * 16; let lb = Math.floor(totalOz / 16), oz = Math.round((totalOz - lb * 16) * 10) / 10;
  if (oz >= 16) { lb++; oz = 0; }
  return `${lb} lb ${oz} oz`;
}

// ---------------------------------------------------------------- state
const S = {
  babies: [], babyId: +localStorage.getItem('babyId') || null, prefs: { volume: 'oz', weight: 'lb', length: 'in', temp: 'F' },
  active: [], last: {}, medicines: [], syncedAt: 0, user: '', today: [], foods: [], appointments: [],
  tab: 'home', histDays: 7, histFilter: 'all', sumDay: startOfDay(Date.now()), trendRange: +localStorage.getItem('trendRange') === 30 ? 30 : 7,
};
const baby = () => S.babies.find((b) => b.id === S.babyId);

const TYPES = {
  feed: { icon: '🍼', label: 'Feed' },
  nursing: { icon: '🤱', label: 'Nursing' },
  pumping: { icon: '🥛', label: 'Pumping' },
  diaper: { icon: '🧷', label: 'Diaper' },
  sleep: { icon: '😴', label: 'Sleep' },
  growth: { icon: '📏', label: 'Growth' },
  medicine: { icon: '💊', label: 'Medicine' },
  vaccine: { icon: '💉', label: 'Vaccine' },
  milestone: { icon: '🌟', label: 'Milestone' },
  temp: { icon: '🌡️', label: 'Temp' },
  tummy: { icon: '🐢', label: 'Tummy time' },
  bath: { icon: '🛁', label: 'Bath' },
  note: { icon: '📝', label: 'Note' },
};
// also for a kind of entry this version doesn't know (logged by a newer one)
const typeOf = (type) => (ownKey(TYPES, type) ? TYPES[type] : { icon: '•', label: String(type || 'Entry') });
const TIMER_TYPES = new Set(['sleep', 'tummy', 'nursing']);
const DIAPER = { wet: ['💧', 'Wet'], dirty: ['💩', 'Dirty'], mixed: ['💧💩', 'Both'], dry: ['✨', 'Dry'] };
const POOP_COLORS = { yellow: '#e8c547', green: '#7a9a3a', brown: '#8a5a2b', black: '#2a2522', red: '#c0392b', white: '#ece8dc' };
const CONTENTS = { formula: 'Formula', breastmilk: 'Milk', mixed: 'Mixed' };

const activeOf = (type) => S.active.find((e) => e.type === type);

// Text for one entry: { icon, title, det }. `title` and `det` are plain text made
// from what was typed, scanned or imported: always put them into the page with
// esc() (or textContent), never as HTML.
function describe(e) {
  const d = e.data || {};
  const t = typeOf(e.type);
  let title = t.label, det = '';
  const dur = e.end != null ? e.end - e.start : Date.now() - e.start;
  switch (e.type) {
    case 'feed':
      if (d.method === 'bottle') { title = 'Bottle'; det = `${[vol(d.amount), ownKey(CONTENTS, d.contents) && CONTENTS[d.contents]].filter(Boolean).join(' ')} · ${kcalFmt(bottleKcal(d))}`; }
      else {
        title = 'Solids';
        const items = solidItems(d);
        det = items.length ? items.map((i) => `${i.name}${i.amount ? ` ${i.amount}${i.unit ? ` ${i.unit}` : ''}` : ''}`).join(', ') : [d.food, d.amount].filter(Boolean).join(' · ');
        const served = items.length ? servedTotal(items) : 0;
        if (served > (+d.kcal || 0) + 0.05) det += ` · ${Math.round(d.kcal || 0)} of ${kcalFmt(served)}`;
        else if (d.kcal) det += ` · ${kcalFmt(d.kcal)}`;
      }
      break;
    case 'nursing': det = nursingDetail(e); break;
    case 'pumping': det = pumpingDetail(e); break;
    case 'diaper': det = (ownKey(DIAPER, d.kind) && DIAPER[d.kind][1]) || ''; if (d.color) det += ` · ${d.color}`; title = `Diaper`; break;
    case 'sleep': det = sleepDetail(e); break;
    case 'tummy': det = e.end == null ? `${fmtDur(dur)} · in progress` : fmtDur(dur); break;
    case 'growth': det = [weight(d.weight), d.length && len(d.length), d.head && `head ${len(d.head)}`].filter(Boolean).join(' · '); break;
    case 'medicine': title = d.name || 'Medicine'; det = d.dose || ''; break;
    case 'vaccine': title = d.name || 'Vaccine'; det = vaccineDetail(d); break;
    case 'milestone': title = d.name || 'Milestone'; det = milestoneDetail(e); break;
    case 'temp': det = d.value != null ? `${tempOut(d.value)}°${P().temp}` : ''; break;
  }
  if (e.note) det = det ? `${det} · ${e.note}` : e.note;
  const solids = e.type === 'feed' && d.method === 'solids';
  const icon = e.type === 'diaper' && ownKey(DIAPER, d.kind) ? DIAPER[d.kind][0].slice(0, 2) : solids ? '🥣' : t.icon;
  return { icon, title, det: String(det) };
}
// the foods of a solids entry, whatever shape its details are in
const solidItems = (d) => (Array.isArray(d?.items) ? d.items.filter((i) => i && typeof i === 'object') : []);

// ---------------------------------------------------------------- data loading
async function loadState() {
  const st = await api('GET', `state${S.babyId ? `?baby_id=${S.babyId}` : ''}`);
  if (checkServer(st)) return;
  Object.assign(S, { babies: st.babies, deletedBabies: st.deleted_babies || [], prefs: cleanPrefs(st.prefs), foods: st.foods, appointments: st.appointments || [], active: st.active, last: st.last, medicines: st.medicines || [], syncedAt: +st.synced_at || 0, binned: +st.deleted_entries || 0, user: st.user, direct: !!st.direct, local: !!st.local, sync: st.sync || '', cloud: st.cloud !== false, server: st.server || null, myName: st.my_name || '' });
  if (st.baby_id !== S.babyId) { S.babyId = st.baby_id; if (S.babyId) localStorage.setItem('babyId', S.babyId); }
  if (S.babyId) {
    // from yesterday on: last evening's sleeps count for today, also one that ended before midnight
    const day = startOfDay(Date.now()), list = await entries(addDays(day, -1));
    S.today = list.filter((e) => e.start >= day || e.end == null || e.end >= day);
    S.todaySleeps = list.filter((e) => e.type === 'sleep');
  }
  if (S.nativeBaby !== S.babyId) { S.nativeBaby = S.babyId; nativeChanged(); } // the app times reminders for this baby
  // amber while the iPhone still has changes to send to iCloud, or iCloud has a problem
  const dot = $('#sync'), waiting = S.local && /^(Waiting|iCloud problem)/.test(S.sync || '');
  dot.dataset.note = S.local ? S.sync || '' : '';
  dot.classList.toggle('wait', waiting);
  if (!dot.classList.contains('err')) { const text = dot.dataset.note || 'Connected'; dot.setAttribute('aria-label', text); dot.title = text; }
  renderHeader();
}
const cache = new Map();
// Every entry in [from, to), newest first. The server answers at most PAGE at a
// time, so a long stretch is fetched in pieces: nothing is silently left out.
const PAGE = 2000;
async function entries(from, to, type) {
  const baby = S.babyId, out = new Map();
  for (let before = to; ;) {
    const page = await api('GET', `entries?baby_id=${baby}&from=${from}${before ? `&to=${before}` : ''}${type ? `&type=${type}` : ''}&limit=${PAGE}`);
    page.forEach((e) => out.set(e.id, e));
    if (page.length < PAGE) break;
    const next = page[page.length - 1].start + 1; // again from the oldest one's own moment, in case others share it
    if (before && next >= before) break;
    before = next;
  }
  const list = [...out.values()].sort((a, b) => b.start - a.start || b.id - a.id);
  list.forEach((e) => cache.set(e.id, e));
  return list;
}

async function refresh() {
  try { await loadState(); render(); recordsChanged(); } catch (e) {
    console.error(e);
    // nothing on the page yet: say why, rather than staying blank
    if (!S.babies.length && !$('#view').firstChild) {
      $('#view').innerHTML = `<div class="card" style="margin-top:30px;text-align:center;padding:24px 18px"><p class="muted"></p><button class="btn primary" id="retry">Try again</button></div>`;
      $('#view p').textContent = e.message || "Couldn't load the log";
      $('#retry').onclick = () => { $('#view').innerHTML = ''; refresh(); };
    }
  }
}

// A change can fail (no connection, or refused for someone with view-only or
// add-only access): say why, also for buttons that don't handle errors themselves.
window.addEventListener('unhandledrejection', (ev) => { if (ev.reason?.message) toast(ev.reason.message); });

// Saves an entry: a new one, or (with an id) a change to one. A change says which
// version of the entry it was made from: `basis`, the entry as this page has it.
// If someone has changed the entry since, the answer is 409 and nothing is saved,
// so a screen that is behind can't undo what they did.
async function save(entry, basis) {
  let res;
  if (entry.id != null) {
    const { baby_id, ...body } = entry; // an entry stays with its child
    if (basis?.updated_at != null) body.seen = basis.updated_at;
    try { res = await api('PUT', `entries/${entry.id}`, body); }
    catch (err) { if (err.status === 409) await refresh(); throw err; }
    if (basis && res && typeof res === 'object') Object.assign(basis, res); // what the page holds is now this version
  } else {
    // (409: a timer of this kind is running already, started somewhere else)
    try { res = await api('POST', 'entries', { baby_id: S.babyId, ...entry }); }
    catch (err) { if (err.status === 409) await refresh(); throw err; }
  }
  await refresh();
  return res;
}
// A one-tap change to a running entry (Stop, Awake, Back asleep). If someone
// changed the entry since this page last looked, the tap is applied to their
// version instead of being refused.
async function onLatest(e, change) {
  try { return await change(e); } catch (err) {
    if (err.status !== 409) throw err;
    const latest = S.active.find((x) => x.id === e.id); // save() has refreshed
    if (!latest) throw new Error('Someone else already ended this. Nothing was changed.');
    return change(latest);
  }
}
// Deleting hides an entry and keeps it for 30 days (History > Recently deleted).
// Undo brings back the same entry; it is not logged again as a new one.
async function remove(entry, undo = true) {
  await api('DELETE', `entries/${entry.id}`);
  await refresh();
  if (undo) toast(`${describe(entry).title} deleted`, 'Undo', () => restoreEntry(entry.id));
}
async function restoreEntry(id) {
  await api('POST', `undelete/${id}`);
  await refresh();
  toast('Entry restored');
}
// The parts of an entry a form can change: what Undo puts back after an edit.
const editable = (e) => JSON.parse(JSON.stringify({ type: e.type, start: e.start, end: e.end ?? null, data: e.data || {}, note: e.note ?? null }));

// ---------------------------------------------------------------- recently deleted
const BIN_EMPTY = '<div class="empty">Nothing was deleted in the last 30 days.</div>';
async function binSheet() {
  let list;
  try { list = await api('GET', `entries?baby_id=${S.babyId}&deleted=1`); } catch (err) { return toast(err.message); }
  const left = (ms) => { const d = Math.ceil((ms - Date.now()) / 86400000); return d <= 1 ? 'last day' : `${d} days left`; };
  const since = (ms) => { const d = Math.floor((Date.now() - ms) / 86400000); return d < 1 ? ago(ms) : `${d} day${d === 1 ? '' : 's'} ago`; };
  const when = (ms) => `${new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, ${fmtTime(ms)}`;
  const whenOf = (e) => (DATED.has(e.type) ? dateText(recordDate(e)) : when(e.start));
  const item = (e) => {
    let d;
    try { d = describe(e); } catch (err) { console.error(err); d = { icon: '•', title: typeOf(e.type).label, det: '' }; }
    return `<div class="bin-row"><span class="ic" aria-hidden="true">${d.icon}</span>
      <span class="main"><div class="ttl">${esc(d.title)}</div>
        ${d.det ? `<div class="det">${esc(d.det)}</div>` : ''}<div class="det">${esc(whenOf(e))}</div>
        <div class="det">Deleted ${esc(since(e.deleted_at))} · ${esc(left(e.restore_until))}</div></span>
      ${e.can_restore === false ? '' : `<button type="button" class="btn small" data-undelete="${+e.id}" aria-label="Restore ${esc(d.title)}, ${esc(whenOf(e))}">Restore</button>`}</div>`;
  };
  openSheet(`<h3>Recently deleted</h3>
    <p class="muted" style="margin:-6px 0 12px">Deleted entries are kept for 30 days, then removed for good.</p>
    <div class="card" id="bin">${list.map(item).join('') || BIN_EMPTY}</div>
    <div class="sheet-foot"><button type="button" class="btn block" data-close>Close</button></div>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#bin').onclick = async (ev) => {
      const b = ev.target.closest('[data-undelete]');
      if (!b || b.disabled) return;
      b.disabled = true;
      try {
        await api('POST', `undelete/${b.dataset.undelete}`);
        b.closest('.bin-row').hidden = true;
        if (!$('.bin-row:not([hidden])', el)) $('#bin').innerHTML = BIN_EMPTY;
        await refresh(); // the list behind shows it again
        toast('Entry restored');
      } catch (err) { b.disabled = false; toast(err.message); }
    };
  });
}

// ---------------------------------------------------------------- render
function renderHeader() {
  const b = baby();
  $('#babyName').textContent = b ? b.name : appName();
  $('#babyAge').textContent = b ? babyAge(b.birth) : '';
  // the name is a button only when there is another baby to switch to
  const sw = $('#babySwitch'), many = S.babies.length > 1;
  sw.disabled = !many;
  if (many) { sw.setAttribute('aria-label', `${b ? `${b.name}, ${babyAge(b.birth)}` : appName()}. Switch baby`); sw.setAttribute('aria-haspopup', 'dialog'); }
  else { sw.removeAttribute('aria-label'); sw.removeAttribute('aria-haspopup'); }
}

function render() {
  $$('.tabbar button').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === S.tab);
    if (b.dataset.tab === S.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (S.tooOld) return renderTooOld();
  if (!S.babies.length) return renderWelcome();
  ({ home: renderHome, plan: renderPlan, history: renderHistory, summary: renderSummary, settings: renderSettings })[S.tab]();
}

function renderWelcome() {
  const where = phoneDataRows(); // here too, so that iCloud can be switched off before anything is logged
  $('#view').innerHTML = `<div class="card" style="margin-top:30px;text-align:center;padding:30px 20px">
    <div style="font-size:54px" aria-hidden="true">👶</div>
    <h3 style="margin:8px 0">Welcome!</h3>
    <p class="muted">Add your baby to start tracking feeds, diapers, sleep and more.</p>
    <button class="btn primary block" id="addBaby">Add baby</button></div>${where ? `<h2>Where the log is kept</h2><div class="card">${where}</div>` : ''}${deletedBabiesHtml()}`;
  $('#addBaby').onclick = () => babySheet();
  wirePhoneData();
  wireDeletedBabies();
}

// Deleted babies are kept for 30 days and can be brought back. Removing one for
// good before then is only offered inside Home Assistant (the phone port refuses it).
function deletedBabiesHtml(tag = 'h2') {
  if (!S.deletedBabies?.length) return '';
  const until = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${tag === 'h2' ? '<h2>Recently deleted</h2>' : '<h3 class="card-h">Recently deleted babies</h3>'}
    <div class="card">${S.deletedBabies.map((d) => `<div class="settings-row"><div><b>${esc(d.name)}</b>
      <div class="muted">${+d.entries} entr${+d.entries === 1 ? 'y' : 'ies'} · kept until ${esc(until(d.restore_until))}</div></div>
      <span class="row-btns"><button class="btn small" data-restore="${+d.id}" aria-label="Restore ${esc(d.name)}">Restore</button>${S.direct ? '' : `<button class="btn small danger" data-forever="${+d.id}" aria-label="Remove ${esc(d.name)} now">Remove now</button>`}</span></div>`).join('')}</div>`;
}
function wireDeletedBabies() {
  const find = (id) => S.deletedBabies.find((d) => d.id === +id);
  $$('[data-restore]').forEach((b) => (b.onclick = async () => {
    const d = find(b.dataset.restore);
    try {
      await api('POST', `restore/${d.id}`);
      S.babyId = d.id; localStorage.setItem('babyId', d.id); // show the baby that just came back
      await refresh(); toast(`${d.name} is back`);
    } catch (err) { toast(err.message); }
  }));
  $$('[data-forever]').forEach((b) => (b.onclick = async () => {
    const d = find(b.dataset.forever);
    const typed = await confirmTyped(`Remove ${d.name} and all ${d.entries} entries for good? This cannot be undone.`, d.name, 'Remove for good');
    if (!typed) return;
    try { await api('DELETE', `babies/${d.id}?forever=1&confirm=${encodeURIComponent(typed)}`); await refresh(); toast(`${d.name} removed`); }
    catch (err) { toast(err.message); }
  }));
}

function timerCard(e) {
  if (e.type === 'sleep') return sleepTimerCard(e);
  if (e.type === 'nursing') return nursingTimerCard(e);
  const t = typeOf(e.type);
  return `<div class="card timer" data-t="${esc(e.type)}">
    <button type="button" class="info" data-open="${e.id}"><span class="sr">${esc(t.label)}, ${fmtDur(Date.now() - e.start)}, since ${fmtTime(e.start)}. Open</span><div class="ttl" aria-hidden="true"><span class="pulse"></span>${esc(t.label)}</div>
    <div class="sub" aria-hidden="true">since ${fmtTime(e.start)}</div>
    <div class="clock" data-tick="${e.id}" aria-hidden="true"></div></button>
    <button class="btn primary" data-stop="${e.id}" aria-label="Stop ${esc(t.label.toLowerCase())}">Stop</button></div>`;
}

// [what it opens, colour, icon, label]
// Nursing (unless it is switched off for the child), Bottle, Solids, Diaper and Sleep are the
// big buttons, each with how long ago the last one was (see renderHome) and, when held, a few
// quick options (quick.js); these are the row under them.
const LOG_ACTIONS = [
  ['pumping', 'pumping', '🥛', 'Pumping'], ['growth', 'growth', '📏', 'Growth'], ['medicine', 'medicine', '💊', 'Medicine'],
  ['more', 'more', '➕', 'More'],
];
// The last bottle logged for this baby (by anyone), for "since last" and for the bottle form.
const lastBottle = () => S.last?.bottle || S.today.find((e) => e.type === 'feed' && e.data?.method === 'bottle' && e.end != null)
  || (S.last?.feed?.data?.method === 'bottle' ? S.last.feed : null);
function renderHome() {
  const L = S.last, T = S.today;
  const bottleLast = lastBottle(), solidsLast = L.solids, diaperLast = L.diaper, sleepLast = L.sleep;
  const activeSleep = activeOf('sleep'), activeNursing = activeOf('nursing');
  const nursing = featureOn('nursing'), actions = LOG_ACTIONS.filter(([key]) => key !== 'pumping' || featureOn('pumping'));
  const nightWake = openWake(activeSleep);
  const noSolids = L.solids === undefined && S.behind; // an add-on before 1.24 doesn't say
  // A Log button that also says how long it has been: `val` is the time, `word` what it
  // counts, and `sub` starts with the clock time it counts from.
  const big = (key, type, icon, label, val, word, sub) => `<div class="big-wrap" data-big="${key}"><button class="card since log-big" data-t="${type}" data-add="${key}">
    <div class="lbl"><span>${emo(icon)} ${label}</span></div>
    <div class="val">${val || '—'}</div>
    ${(!val ? [key === 'solids' && noSolids ? 'update the add-on' : 'nothing yet'] : word === 'ago' ? [`ago · ${sub[0]}`, sub[1]] : [`${word} since`, sub[0]]).map((line) => `<div class="sub">${line}</div>`).join('')}</button>
    <button type="button" class="quick-more" data-quick="${key}">Quick options for ${label}</button></div>`;
  const ago = (t) => { const ms = Date.now() - t, d = Math.floor(ms / DAY); return d < 2 ? fmtDur(ms) : `${d}d ${Math.floor((ms - d * DAY) / HOUR)}h`; };

  const day = daySummary(T, startOfDay(Date.now()), Infinity);
  const sleepMs = S.todaySleeps.reduce((a, e) => a + asleepOnDay(e, startOfDay(Date.now())), 0);

  paint('home', `
    ${S.active.length ? `<h2>In progress</h2><div class="stack">${S.active.map((e) => { try { return timerCard(e); } catch (err) { console.error(err); return ''; } }).join('')}</div>` : ''}
    <h2>Log</h2>
    <div class="since-grid ${nursing ? 'five' : 'four'}">
      ${!nursing ? '' : activeNursing ? big('nursing', 'nursing', '🤱', 'Nursing', ago(activeNursing.start), 'nursing', [fmtTime(activeNursing.start)])
        : big('nursing', 'nursing', '🤱', 'Nursing', L.nursing && ago(L.nursing.start), 'ago', L.nursing ? [fmtTime(L.nursing.start), nursingShort(L.nursing)] : [])}
      ${big('bottle', 'feed', '🍼', 'Bottle', bottleLast && ago(bottleLast.start), 'ago', bottleLast ? [fmtTime(bottleLast.start), esc(describe(bottleLast).det || describe(bottleLast).title)] : [])}
      ${big('solids', 'solids', '🥣', 'Solids', solidsLast && ago(solidsLast.start), 'ago', solidsLast ? [fmtTime(solidsLast.start), esc(solidItems(solidsLast.data).map((i) => i.name).filter(Boolean).join(', ') || solidsLast.data?.food || 'Solids')] : [])}
      ${big('diaper', 'diaper', '🧷', 'Diaper', diaperLast && ago(diaperLast.start), 'ago', diaperLast ? [fmtTime(diaperLast.start), esc(describe(diaperLast).det)] : [])}
      ${nightWake ? big('sleep', 'sleep', '😴', 'Sleep', ago(nightWake.start), 'awake', [fmtTime(nightWake.start)])
        : activeSleep ? big('sleep', 'sleep', '😴', 'Sleep', ago(activeSleep.start), 'asleep', [fmtTime(activeSleep.start)])
        : big('sleep', 'sleep', '😴', 'Sleep', sleepLast && ago(sleepLast.end), 'awake', sleepLast ? [fmtTime(sleepLast.end)] : [])}
    </div>
    <div class="actions ${actions.length < 4 ? 'three' : ''}" style="margin-top:10px">
      ${actions.map(([key, t, icon, label]) => `<button class="action" data-t="${t}" data-add="${key}">
        <span class="ic" aria-hidden="true">${icon}</span>${label}</button>`).join('')}
    </div>
    ${rinseCard()}
    ${petCard()}
    ${nextApptCard()}
    ${medicineCard()}
    <h2>Today</h2>
    <div class="card today-strip">
      <div><b>${day.feeds}</b><span>feeds</span></div>
      <div><b>${day.diapers}</b><span>diapers</span></div>
      <div><b>${fmtDur(sleepMs)}</b><span>sleep</span></div>
      <div><b>${vol(day.bottleMl) || '0'}</b><span>bottle</span></div>
      ${day.nursingN ? `<div><b>${fmtDur(day.nursingMs)}</b><span>nursing</span></div>` : ''}
      ${day.pumpN ? `<div><b>${vol(day.pumpMl)}</b><span>pumped</span></div>` : ''}
    </div>
    ${kcalCard(day.kcal, day.nursingN > 0)}
`);
  if ($('#rinsedBtn')) $('#rinsedBtn').onclick = markRinsed;
  if ($('#petFedBtn')) $('#petFedBtn').onclick = () => markPetFed(false);
  if ($('#petFed2Btn')) $('#petFed2Btn').onclick = () => markPetFed(true);
  tick();
}

// live timers
function tick() {
  for (const el of $$('[data-tick]')) {
    const e = S.active.find((x) => x.id === +el.dataset.tick);
    if (!e) continue;
    if (e.type === 'nursing') { el.textContent = fmtDur(nursingStats(e)[el.dataset.side || 'total'], true); continue; }
    el.textContent = fmtDur(Date.now() - (e.type === 'sleep' ? tickFrom(e) : e.start), true);
  }
}
setInterval(tick, 1000);

// ---------------------------------------------------------------- history
// S.hist is what is loaded: { key, from, list }. "Show older" fetches only the
// days it adds and keeps your place on the page.
async function renderHistory(older = false) {
  const filters = [['all', 'All'], ['feed', '🍼 Feeds'], ['diaper', '🧷 Diapers'], ['sleep', '😴 Sleep'], ['growth', '📏 Growth'], ['other', 'Other']];
  const main = ['feed', 'diaper', 'sleep', 'growth'];
  // (feeds are bottles, solids and nursing, which are two types: those are picked out below)
  const key = `${S.babyId}|${S.histFilter}`, type = main.includes(S.histFilter) && S.histFilter !== 'feed' ? S.histFilter : '';
  const from = addDays(startOfDay(Date.now()), -(S.histDays - 1));
  if (older && S.hist?.key === key && $('#hist')) {
    const more = $('#more');
    if (more) { more.disabled = true; more.textContent = 'Loading…'; }
    const added = await entries(from, S.hist.from, type);
    if (S.tab !== 'history' || S.hist?.key !== key || !$('#hist')) return;
    const have = new Set(S.hist.list.map((e) => e.id));
    S.hist.list.push(...added.filter((e) => !have.has(e.id)));
    S.hist.list.sort((a, b) => b.start - a.start || b.id - a.id);
    S.hist.from = from;
  } else {
    $('#view').innerHTML = `<div class="chips" style="margin-top:8px">${filters.map(([k, l]) => `<button class="chip ${S.histFilter === k ? 'on' : ''}" data-filter="${k}" aria-pressed="${S.histFilter === k}">${l}</button>`).join('')}</div><div id="hist"><div class="empty">Loading…</div></div>`;
    if (cache.size > 5000) cache.clear();
    const loaded = await entries(from, undefined, type);
    if (S.tab !== 'history' || !$('#hist')) return; // another tab was opened meanwhile
    S.hist = { key, from, list: loaded };
  }
  let list = S.hist.list;
  if (S.histFilter === 'other') list = list.filter((e) => !main.includes(e.type) && !isFeed(e));
  else if (S.histFilter === 'feed') list = list.filter(isFeed);
  else if (S.histFilter !== 'all') list = list.filter((e) => e.type === S.histFilter);
  const days = new Map();
  for (const e of list) { const k = listedDay(e); if (!days.has(k)) days.set(k, []); days.get(k).push(e); }
  const html = [...days].sort((a, b) => b[0] - a[0]).map(([k, es]) => `<div class="day"><div class="day-h" role="heading" aria-level="2"><b>${dayLabel(k)}</b><span>${es.length} entr${es.length === 1 ? 'y' : 'ies'}</span></div>
    <div class="card">${es.map(row).join('')}</div></div>`).join('');
  $('#hist').innerHTML = (html || `<div class="empty">No entries in the last ${S.histDays} days.</div>`) +
    `<div style="text-align:center;margin-top:14px"><button class="btn small" id="more">Show older</button></div>` +
    (S.binned ? `<div style="text-align:center;margin-top:10px"><button class="btn small" id="binOpen">Recently deleted (${S.binned})</button></div>` : '');
  $('#more').onclick = () => { S.histDays += 7; renderHistory(true); };
  if ($('#binOpen')) $('#binOpen').onclick = binSheet;
}
function row(e) {
  let d;
  // one entry that can't be shown must not take the whole list with it
  try { d = describe(e); } catch (err) { console.error(err); d = { icon: '•', title: typeOf(e.type).label, det: '' }; }
  const dur = e.end != null && e.end > e.start && TIMER_TYPES.has(e.type);
  const kind = e.type === 'feed' && e.data?.method === 'solids' ? 'solids' : e.type; // colour as on Home
  return `<button class="row" data-t="${esc(kind)}" data-edit="${e.id}">
    <span class="ic" aria-hidden="true">${d.icon}</span>
    <span class="main"><div class="ttl">${esc(d.title)}</div><div class="det">${esc(d.det)}</div></span>
    <span class="when">${DATED.has(e.type) ? '' : `${fmtTime(e.start)}${dur ? `<br>– ${fmtTime(e.end)}` : ''}${e.created_by ? '<br>' : ''}`}${e.created_by ? `<small>${esc(e.created_by)}</small>` : ''}</span></button>`;
}

// ---------------------------------------------------------------- summary
// One day, from its midnight `from`. Sleep has a day of its own: see sleepOnDay.
function daySummary(list, from, to) {
  const inDay = list.filter((e) => e.start >= from && e.start < to);
  const feeds = inDay.filter((e) => e.type === 'feed');
  const nursings = inDay.filter((e) => e.type === 'nursing').map((e) => nursingStats(e));
  const pumpings = inDay.filter((e) => e.type === 'pumping');
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const bottles = feeds.filter((e) => e.data.method === 'bottle');
  const diapers = inDay.filter((e) => e.type === 'diaper');
  const sleeps = list.filter((e) => e.type === 'sleep' && sleepOnDay(e, from));
  const sleepMs = sum(sleeps, (e) => asleepOnDay(e, from));
  const longest = sleeps.reduce((m, e) => Math.max(m, sleepStats(e).longest), 0); // longest unbroken stretch
  return {
    feeds: feeds.length + nursings.length,
    nursingN: nursings.length, nursingMs: sum(nursings, (n) => n.total), leftMs: sum(nursings, (n) => n.left), rightMs: sum(nursings, (n) => n.right),
    pumpN: pumpings.length, pumpMl: sum(pumpings, (e) => pumpedMl(e.data)), pumpLeft: sum(pumpings, (e) => +e.data.left || 0), pumpRight: sum(pumpings, (e) => +e.data.right || 0),
    bottleN: bottles.length, bottleMl: bottles.reduce((a, e) => a + (+e.data.amount || 0), 0),
    solids: feeds.filter((e) => e.data.method === 'solids').length,
    diapers: diapers.length, wet: diapers.filter((e) => ['wet', 'mixed'].includes(e.data.kind)).length,
    dirty: diapers.filter((e) => ['dirty', 'mixed'].includes(e.data.kind)).length,
    sleepMs, sleepN: sleeps.length, longest, wakes: sleeps.reduce((a, e) => a + wakesOf(e).length, 0), kcal: kcalIn(list, from, to),
    tummyMs: inDay.filter((e) => e.type === 'tummy').reduce((a, e) => a + ((e.end ?? Date.now()) - e.start), 0),
  };
}

async function renderSummary() {
  const day = S.sumDay, today = startOfDay(Date.now());
  $('#view').innerHTML = `<div class="empty">Loading…</div>`;
  const list = await entries(addDays(today, -31));
  const dayList = day < addDays(today, -29) ? await entries(addDays(day, -1), addDays(day, 1)) : list;
  if (S.tab !== 'summary' || S.sumDay !== day) return; // another tab or day was opened meanwhile
  const s = daySummary(dayList, day, addDays(day, 1));
  // one tile: what it counts, the figure, and a line of details (given in parts, so a
  // tile that has a whole row to itself can set them out beside the figure)
  const stat = (t, k, v, ...sub) => `<div class="card stat" data-t="${t}"><div class="kv"><div class="k">${k}</div><div class="v">${v}</div></div><div class="s">${sub.filter(Boolean).map((x) => `<span>${x}</span>`).join('<i> · </i>') || '—'}</div></div>`;
  S.avg7 = averages(list, today, 7); S.avg30 = averages(list, today, 30);
  $('#view').innerHTML = `
    <div class="card daynav" style="margin-top:8px">
      <button class="btn small" id="prevDay" aria-label="Previous day">‹</button><b>${dayLabel(day)}</b>
      <button class="btn small" id="nextDay" aria-label="Next day" ${day >= today ? 'disabled' : ''}>›</button></div>
    <div class="stat-grid" style="margin-top:10px">
      ${stat('feed', 'Feeds', s.feeds, s.bottleN && `${s.bottleN} bottle`, s.nursingN && `${s.nursingN} nursing`, s.solids && `${s.solids} solids`)}
      ${stat('feed', 'Calories', Math.round(s.kcal), s.nursingN ? 'nursing not counted' : (() => { const t = kcalTarget(); return t.kcal ? `target ~${t.kcal} kcal` : 'kcal (estimate)'; })())}
      ${stat('feed', 'Bottle total', vol(s.bottleMl) || '0', `${s.bottleN} bottle${s.bottleN === 1 ? '' : 's'}`)}
      ${s.nursingN || list.some((e) => e.type === 'nursing') ? stat('nursing', 'Nursing', fmtDur(s.nursingMs), `${s.nursingN} time${s.nursingN === 1 ? '' : 's'}`, s.leftMs && `left ${fmtDur(s.leftMs)}`, s.rightMs && `right ${fmtDur(s.rightMs)}`) : ''}
      ${s.pumpN || list.some((e) => e.type === 'pumping') ? stat('pumping', 'Pumped', vol(s.pumpMl) || '0', `${s.pumpN} time${s.pumpN === 1 ? '' : 's'}`, s.pumpLeft && `left ${vol(s.pumpLeft)}`, s.pumpRight && `right ${vol(s.pumpRight)}`) : ''}
      ${stat('diaper', 'Diapers', s.diapers, `${s.wet} wet`, `${s.dirty} dirty`)}
      ${stat('sleep', 'Sleep', fmtDur(s.sleepMs), `${s.sleepN} sleep${s.sleepN === 1 ? '' : 's'}`, `longest ${fmtDur(s.longest)}`, s.wakes && `woke ${s.wakes}×`)}
      ${s.tummyMs || list.some((e) => e.type === 'tummy') ? stat('tummy', 'Tummy time', fmtDur(s.tummyMs), day === today ? 'today' : 'that day') : ''}
    </div>
    <h2>Averages</h2>
    ${averagesCard(S.avg7, S.avg30)}
    <h2>Trends</h2>
    <div class="seg" id="trendRange" role="radiogroup" aria-label="Days shown">${[[7, 'Last 7 days'], [30, 'Last 30 days']].map(([v, l]) => `<label><input type="radio" name="trendRange" value="${v}" ${S.trendRange === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <div id="trends"></div>
    <button type="button" class="btn block" id="docOpen" style="margin-top:14px">${emo('🩺')} Summary for the doctor</button>`;
  $('#docOpen').onclick = () => doctorSheet();
  renderTrends(list, today);
  $$('#trendRange input').forEach((r) => (r.onchange = () => { S.trendRange = +r.value; localStorage.setItem('trendRange', r.value); renderTrends(list, today); }));
  // the whole view is drawn again: say which day it now shows
  $('#prevDay').onclick = () => { S.sumDay = addDays(day, -1); say(dayLabel(S.sumDay)); renderSummary(); };
  $('#nextDay').onclick = () => { S.sumDay = addDays(day, 1); say(dayLabel(S.sumDay)); renderSummary(); };
}

// ---------------------------------------------------------------- settings
// The Settings tab itself holds what is looked at most: the babies and the units. Under
// them is a short menu, each line with a page of its own: who sees the log, calories,
// what the phone reminds of, and where the data is kept.
const SETTINGS = [
  { id: 'family', icon: '👪', title: 'Sharing', show: () => S.local, sub: () => (!S.cloud ? 'Off while iCloud is off' : baby()?.shared ? 'Shared with you' : 'Who sees the log, and your name') },
  // (inside Home Assistant there is nobody to share with: the line opens the list of paired phones)
  { id: 'phone', icon: '📱', title: 'Phone app', show: () => !S.local && !S.direct, sub: () => 'Connect the Naplet iPhone app', open: () => phoneSheet() },
  { id: 'calories', icon: '🔥', title: 'Calories', sub: () => `Formula ${S.prefs.formula_kcal_oz ?? 20}, milk ${S.prefs.breastmilk_kcal_oz ?? 20} kcal per fl oz` },
  { id: 'quick', icon: '👆', title: 'Quick options', sub: () => 'What holding a Log button on Home offers' },
  { id: 'reminders', icon: '🔔', title: 'Reminders', sub: () => `${S.prefs.pet_time ? `Feed ${petName()} at ${fmtTime(atTime(startOfDay(Date.now()), S.prefs.pet_time))}` : 'Pet feeding is off'}${native() ? ', notifications on this phone' : ''}` },
  { id: 'data', icon: '💾', title: 'Data and backups', sub: () => (S.local ? S.sync || 'Import, export and backups' : 'Import, scan and export') },
];
// Opens a page of Settings (or the tab itself, with no id). Focus goes to the page's title,
// and on the way back to the line that led there, so a screen reader carries on from it.
function settingsGo(id) {
  const from = S.setPage;
  S.setPage = id || null;
  window.scrollTo(0, 0);
  renderSettings();
  const to = id ? $('#setTitle') : $(`[data-set="${from}"]`);
  if (to) (id ? focusText : focusOn)(to);
}
// The rows of phoneDataRows (phone.js): in Settings, and on the first screen.
function wirePhoneData() {
  $('#leaveLocal')?.addEventListener('click', () => nativeSend({ type: 'leaveLocal' }));
  $('#importServer')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true; btn.textContent = 'Copying…';
    const r = await nativeSend({ type: 'importServer' });
    btn.disabled = false; btn.textContent = 'Copy';
    toast(r?.message || "Couldn't copy");
    if (r?.ok) await refresh();
  });
  $('#useLocal')?.addEventListener('click', () => nativeSend({ type: 'useLocal' }));
  $('#cloudOn')?.addEventListener('change', async (ev) => {
    if (!ev.target.checked) { ev.target.checked = true; return cloudOffSheet(); } // off only after it was explained
    await nativeSend({ type: 'setCloud', on: true });
    toast('iCloud is on. Catching up…');
    await refresh();
  });
  $('#mirrorOn')?.addEventListener('change', async (ev) => {
    const r = await nativeSend({ type: 'setMirror', on: ev.target.checked });
    if (r) S.server = r;
    if (r?.on) toast('Sending the log to your server');
    await refresh();
  });
}
function renderSettings() {
  const seg = (key, opts) => `<div class="seg" role="radiogroup" aria-label="${key === 'temp' ? 'Temperature' : key}">${opts.map(([v, l]) => `<label><input type="radio" name="${key}" value="${v}" ${S.prefs[key] === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
  const menu = SETTINGS.filter((p) => !p.show || p.show());
  const pg = menu.find((p) => p.id === S.setPage && !p.open);
  const top = () => `<h2>Settings</h2>
    <div class="card">${S.babies.map((b) => `<div class="settings-row"><div><b>${esc(b.name)}</b><div class="muted">${b.birth ? `Born ${esc(new Date(b.birth + 'T00:00').toLocaleDateString())}` : 'No birth date'}</div></div>
      <button class="btn small" data-baby="${b.id}" aria-label="Edit ${esc(b.name)}">Edit</button></div>`).join('')}
      <div class="settings-row"><button class="link" id="addBaby">+ Add another baby</button></div></div>
    ${deletedBabiesHtml('h3')}
    <h3 class="card-h">Units</h3>
    <div class="card unit-grid" id="units">
      <div><span>Volume</span>${seg('volume', [['oz', 'oz'], ['ml', 'ml']])}</div>
      <div><span>Weight</span>${seg('weight', [['lb', 'lb'], ['kg', 'kg']])}</div>
      <div><span>Length</span>${seg('length', [['in', 'in'], ['cm', 'cm']])}</div>
      <div><span>Temperature</span>${seg('temp', [['F', '°F'], ['C', '°C']])}</div>
    </div>
    <h3 class="card-h">More</h3>
    <div class="card">${menu.map((p) => `<button type="button" class="settings-row nav-row" data-set="${p.id}">
      <span class="nav-ico">${emo(p.icon)}</span><span><b>${p.title}</b><div class="muted">${esc(p.sub())}</div></span><span class="chev" aria-hidden="true">›</span></button>`).join('')}</div>`;
  const pages = {
    family: () => sharingCard(),
    calories: () => `<div class="card" id="nutrition">
      <div class="settings-row"><span>Formula<div class="muted">kcal per fl oz</div></span><input class="mini" type="number" inputmode="decimal" step="any" name="formula_kcal_oz" aria-label="Formula, kcal per fl oz" value="${esc(S.prefs.formula_kcal_oz ?? 20)}"></div>
      <div class="settings-row"><span>Milk<div class="muted">kcal per fl oz</div></span><input class="mini" type="number" inputmode="decimal" step="any" name="breastmilk_kcal_oz" aria-label="Milk, kcal per fl oz" value="${esc(S.prefs.breastmilk_kcal_oz ?? 20)}"></div>
      <div class="settings-row"><span>Solid foods<div class="muted">${S.foods.length} foods with calories</div></span><button class="btn small" id="foodsBtn" aria-label="Edit solid foods">Edit</button></div>
    </div>`,
    reminders: () => `<h3 class="card-h">Pet</h3>
    <div class="card" id="pet">
      <div class="settings-row"><span>Morning feeding<div class="muted">Shows on Home until marked fed. Clear the time to turn it off.</div></span><input class="mini pet-in" type="time" name="pet_time" aria-label="Morning feeding time" value="${esc(S.prefs.pet_time || '')}"></div>
      <div class="settings-row"><span>Second feeding<div class="muted">Hours after the first is marked fed, for example 12. Leave empty for none.</div></span><input class="mini pet-in" type="number" inputmode="decimal" min="1" max="23" step="any" name="pet_again_hours" aria-label="Second feeding, hours after the first" placeholder="None" value="${esc(S.prefs.pet_again_hours ?? '')}"></div>
      <div class="settings-row"><span>Pet's name</span><input class="mini pet-in" type="text" name="pet_name" aria-label="Pet's name" placeholder="the pet" maxlength="30" autocomplete="off" value="${esc(S.prefs.pet_name || '')}"></div>
    </div>
    ${notifySection()}${lockScreenSection()}`,
    quick: () => quickSettings(),
    data: () => `<div class="card">
      <div class="settings-row"><span>Import from a CSV file</span><button class="btn small" id="importBtn">Import</button></div>
      ${S.local ? '' : '<div class="settings-row"><span>Scan handwritten notes<div class="muted">Photo of a paper log → entries</div></span><button class="btn small" id="scanBtn">Scan</button></div>'}
      <div class="settings-row"><span>Export ${esc(baby()?.name || '')}'s log</span><a class="btn small" href="api/export.csv?baby_id=${S.babyId}" download aria-label="Export as CSV">CSV</a></div>
      ${S.local ? '<div class="settings-row"><span>Backups on this iPhone<div class="muted">A copy of the log is saved every day</div></span><button class="btn small" id="backupBtn" aria-label="Open backups">Open</button></div>' : ''}
      ${phoneDataRows()}
      <div class="settings-row"><span class="muted">${S.local ? (S.cloud ? 'The log is stored on this iPhone. If you are signed in to iCloud, it is also kept there and shared with the people you invite.' : 'The log is stored on this iPhone and nowhere else, except in backups of the iPhone itself and on your own server if you keep one up to date.')
        : `Data is stored on your Home Assistant server and included in its backups.${S.user ? ` Signed in as ${esc(S.user)}.` : ''}`}</span></div>
    </div>`,
  };
  $('#view').innerHTML = pg ? `<button type="button" class="link set-back" id="setBack"><span aria-hidden="true">‹ </span>Settings</button>
    <h2 id="setTitle">${pg.title}</h2>
    ${pages[pg.id]()}` : top();
  $('#setBack')?.addEventListener('click', () => settingsGo());
  $$('[data-set]').forEach((b) => (b.onclick = () => { const p = menu.find((x) => x.id === b.dataset.set); if (p.open) p.open(); else settingsGo(p.id); }));
  // (the tab and each page have only some of these)
  $('#addBaby')?.addEventListener('click', () => babySheet());
  wireDeletedBabies();
  $('#importBtn')?.addEventListener('click', () => importSheet());
  $('#scanBtn')?.addEventListener('click', () => scanSheet());
  $('#foodsBtn')?.addEventListener('click', () => foodsSheet());
  $('#backupBtn')?.addEventListener('click', backupSheet);
  $('#phoneBtn')?.addEventListener('click', phoneSheet);
  wirePhoneData();
  $('#shareBaby')?.addEventListener('click', async () => {
    const r = await nativeSend({ type: 'share', baby: S.babyId });
    if (!r?.ok) toast(r?.message || "Couldn't share");
  });
  $('#peopleBaby')?.addEventListener('click', () => nativeSend({ type: 'people', baby: S.babyId }));
  $('#myName')?.addEventListener('change', async (ev) => {
    await nativeSend({ type: 'setName', name: ev.target.value });
    await refresh();
  });
  wireNotify();
  wireLockScreen();
  wireQuickSettings();
  const on = (sel, fn) => { const el = $(sel); if (el) el.onchange = fn; };
  on('#nutrition', async (ev) => {
    if (!ev.target.name) return;
    try { S.prefs = cleanPrefs(await api('PUT', 'prefs', { [ev.target.name]: ev.target.value })); toast('Saved'); }
    catch (err) { toast(err.message); ev.target.value = S.prefs[ev.target.name]; }
  });
  on('#pet', async (ev) => {
    if (!ev.target.name) return;
    try { S.prefs = cleanPrefs(await api('PUT', 'prefs', { [ev.target.name]: ev.target.value })); toast('Saved');
      if (ev.target.name !== 'pet_name' && ev.target.value) await askNotify();
      wireNotify(); }
    catch (err) { toast(err.message); ev.target.value = S.prefs[ev.target.name] || ''; }
  });
  $$('[data-baby]').forEach((b) => (b.onclick = () => babySheet(S.babies.find((x) => x.id === +b.dataset.baby))));
  on('#units', async (ev) => {
    try { S.prefs = cleanPrefs(await api('PUT', 'prefs', { [ev.target.name]: ev.target.value })); toast('Saved'); }
    catch (err) { toast(err.message); renderSettings(); } // back to what is really saved
  });
}

// ---------------------------------------------------------------- sheets (forms)
function openSheet(html, mount) {
  $('#sheet').innerHTML = html;
  $('#sheetWrap').hidden = false; // (a11y.js: the page behind stops scrolling and can't be reached)
  mount?.($('#sheet'));
  // What the form holds as it opens: taken as soon as whoever opened it has finished
  // filling it in (the rest of this turn), and before anything can be typed.
  const form = $('#sheet form');
  sheetSnap = null;
  if (form) queueMicrotask(() => { if (form.isConnected) sheetSnap = { form, state: formState(form) }; });
}
// Everything typed or chosen in a form. (data-nodraft: a switch that is a setting of the
// form itself, saved as it is flipped.)
let sheetSnap = null;
const formState = (form) => JSON.stringify($$('input, select, textarea', form).filter((i) => i.dataset.nodraft == null)
  .map((i) => (['checkbox', 'radio'].includes(i.type) ? i.checked : i.value)));
const sheetChanged = () => { const form = $('#sheet form'); return !!form && sheetSnap?.form === form && !form.dataset.busy && formState(form) !== sheetSnap.state; };
// Closing without Save or Cancel (a tap outside, a swipe down, Escape, the x): a form
// that was changed asks first, so a slip of the thumb doesn't lose what was entered.
let dismissing = false;
async function dismissSheet() {
  if (dismissing) return;
  if (sheetChanged()) {
    dismissing = true;
    const go = await confirmSheet('Close without saving what you entered?', { ok: 'Discard', cancel: 'Keep editing', danger: true }).finally(() => (dismissing = false));
    if (!go) return;
  } else if (newWakeRow()?.dataset.touched) {
    dismissing = true;
    if (!await leaveNewWake().finally(() => (dismissing = false))) return;
  }
  closeSheet();
}
function closeSheet() {
  draft = null;
  // closing an entry form opened from the import list goes back to the list, not out of it
  if (review?.editing) return showReview();
  review = null;
  $('#sheetWrap').hidden = true;
}
// the backdrop, and any close button a sheet didn't wire itself (one that did has
// already run closeSheet; running it again here would close the import list too)
$('#sheetWrap').addEventListener('click', (e) => {
  if (e.target.dataset.close == null || e.target.onclick) return;
  if (e.target.classList.contains('sheet-backdrop')) dismissSheet(); else closeSheet();
});

// Swipe down to close: drag the sheet by its top, or from anywhere while its
// content is scrolled to the top. A long or quick drag closes it; a short one
// springs back.
function swipeToClose(sheet, close) {
  const backdrop = sheet.parentElement.querySelector('.sheet-backdrop');
  let y0 = null, dy = 0, dragging = false, samples = [];
  const reset = () => { sheet.style.transform = ''; sheet.style.transition = ''; backdrop.style.opacity = ''; };
  sheet.addEventListener('touchstart', (e) => {
    y0 = null;
    if (e.touches.length !== 1) return;
    const nearTop = e.touches[0].clientY - sheet.getBoundingClientRect().top < 60;
    // dragging on a text field selects text; scrolled content scrolls
    if (!nearTop && (sheet.scrollTop > 0 || e.target.closest('input, textarea, select, .wheel, .chips'))) return;
    y0 = e.touches[0].clientY; dy = 0; dragging = false; samples = [[Date.now(), 0]];
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (y0 == null) return;
    dy = e.touches[0].clientY - y0;
    const now = Date.now();
    samples.push([now, dy]);
    while (samples.length > 2 && now - samples[0][0] > 100) samples.shift(); // keep the last ~100 ms
    if (!dragging) {
      if (dy < -6) { y0 = null; return; } // moving up: let the sheet scroll
      if (dy < 6) return;
      dragging = true;
      sheet.style.transition = 'none';
    }
    e.preventDefault();
    const d = Math.max(0, dy);
    sheet.style.transform = `translateY(${d}px)`;
    backdrop.style.opacity = String(Math.max(0.2, 1 - d / 400));
  }, { passive: false });
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    if (!dragging) return;
    dragging = false;
    // speed of the end of the gesture, so a slow drag finished with a flick counts
    const [t1, d1] = samples[0];
    const quick = dy > 40 && (dy - d1) / Math.max(1, Date.now() - t1) > 0.5;
    sheet.style.transition = 'transform .2s ease-out';
    if (dy > 120 || quick) {
      sheet.style.transform = 'translateY(100%)';
      backdrop.style.transition = 'opacity .2s'; backdrop.style.opacity = '0';
      setTimeout(() => { close(); reset(); backdrop.style.transition = ''; }, 200);
    } else {
      sheet.style.transform = '';
      backdrop.style.opacity = '';
      setTimeout(reset, 200);
    }
  };
  sheet.addEventListener('touchend', end);
  sheet.addEventListener('touchcancel', end);
}
swipeToClose($('#sheet'), dismissSheet);

// A small confirmation sheet (in place of the browser's confirm(), which can't
// be swiped away). Opens on top of whatever sheet is open; resolves true/false.
let dialogDone = null;
function confirmSheet(message, { ok = 'OK', cancel = 'Cancel', danger = false } = {}) {
  dialogDone?.(false);
  return new Promise((resolve) => {
    const wrap = $('#dialogWrap'), box = $('#dialog');
    box.innerHTML = `<p class="dialog-msg"></p>
      <div class="sheet-foot"><button type="button" class="btn" data-no></button><button type="button" class="btn ${danger ? 'danger-fill' : 'primary'}" data-yes></button></div>`;
    $('.dialog-msg', box).textContent = message;
    $('[data-no]', box).textContent = cancel;
    $('[data-yes]', box).textContent = ok;
    wrap.hidden = false;
    dialogDone = (v) => { wrap.hidden = true; dialogDone = null; resolve(v); };
    $('[data-no]', box).onclick = () => dialogDone(false);
    $('[data-yes]', box).onclick = () => dialogDone(true);
    $('.sheet-backdrop', wrap).onclick = () => dialogDone(false);
  });
}
swipeToClose($('#dialog'), () => dialogDone?.(false));

// A confirmation that needs `expected` (a name) typed in. Resolves to what was
// typed, or false. The server checks the name again.
function confirmTyped(message, expected, ok = 'Delete') {
  dialogDone?.(false);
  return new Promise((resolve) => {
    const wrap = $('#dialogWrap'), box = $('#dialog');
    box.innerHTML = `<p class="dialog-msg"></p>
      <label class="field"><span class="typed-ask"></span><input type="text" id="typedName" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <div class="sheet-foot"><button type="button" class="btn" data-no>Cancel</button><button type="button" class="btn danger-fill" data-yes disabled></button></div>`;
    $('.dialog-msg', box).textContent = message;
    $('.typed-ask', box).textContent = `Type “${expected}” to confirm`;
    const input = $('#typedName', box), yes = $('[data-yes]', box);
    yes.textContent = ok;
    input.oninput = () => { yes.disabled = input.value.trim().toLowerCase() !== expected.trim().toLowerCase(); };
    wrap.hidden = false;
    dialogDone = (v) => { wrap.hidden = true; dialogDone = null; resolve(v); };
    $('[data-no]', box).onclick = () => dialogDone(false);
    yes.onclick = () => dialogDone(input.value);
    $('.sheet-backdrop', wrap).onclick = () => dialogDone(false);
  });
}

// `need` marks a field the form can't be saved without. `group` names a set of
// choices for a screen reader. A time field's button is read as its label and
// its time together ("Time, Today · 3:15 PM").
let whenSeq = 0;
const F = {
  time: (name, label, ms, id = '') => { const n = ++whenSeq; return `<div class="field" data-when><span id="whenL${n}">${label}</span><input type="hidden" name="${name}"${id ? ` id="${id}"` : ''}${ms ? ` data-exact="${+ms}"` : ''} value="${ms ? toInput(ms) : ''}"><button type="button" class="when-btn" id="whenB${n}" aria-labelledby="whenL${n} whenB${n}" aria-haspopup="dialog">${whenLabel(ms)}</button></div>`; },
  num: (name, label, val, unit = '', step = 'any', need = false) => `<label class="field"><span>${label}</span><div class="unit"><input type="number" inputmode="decimal" step="${step}" min="0" name="${name}" value="${esc(val ?? '')}"${need ? ' aria-required="true"' : ''}>${unit ? `<em>${unit}</em>` : ''}</div></label>`,
  text: (name, label, val, ph = '', need = false) => `<label class="field"><span>${label}</span><input type="text" name="${name}" value="${esc(val ?? '')}" placeholder="${esc(ph)}"${need ? ' aria-required="true"' : ''}></label>`,
  note: (val) => `<label class="field"><span>Note</span><textarea name="note" placeholder="Optional">${esc(val ?? '')}</textarea></label>`,
  seg: (name, opts, sel, group = '') => `<div class="seg" role="radiogroup"${group ? ` aria-label="${group}"` : ''}>${Object.entries(opts).map(([v, l]) => `<label><input type="radio" name="${name}" value="${v}" ${sel === v ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`,
  pick: (name, opts, sel, cls = '', group = '') => `<div class="pick ${cls}" role="radiogroup"${group ? ` aria-label="${group}"` : ''}>${Object.entries(opts).map(([v, [i, l]]) => `<label><input type="radio" name="${name}" value="${v}" ${sel === v ? 'checked' : ''}><span><i aria-hidden="true">${i}</i>${l}</span></label>`).join('')}</div>`,
  foot: (entry, label = 'Save') => `<div class="sheet-foot">${entry?.id ? '<button type="button" class="btn danger" data-del>Delete</button>' : '<button type="button" class="btn" data-close>Cancel</button>'}<button class="btn primary" type="submit">${label}</button></div>`,
};
const title = (type, text) => `<h3>${emo(typeOf(type).icon)}${esc(text)}</h3>`;

// While set, the next entry form edits an entry that is not saved yet (a row of
// the import list, see import.js): { done(entry) } gets what the form built
// instead of it being saved.
let draft = null;

// Wires a <form> inside the sheet: submit -> build(entry from FormData) -> save.
// `after` runs once it was saved, or the entry deleted (to go back to a list, say).
function formSheet(html, entry, build, after) {
  const d = draft; draft = null;
  openSheet(`<form novalidate>${html}</form>`, (el) => {
    const form = $('form', el);
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (form.dataset.busy) return; // a second tap while the first is still being saved
      const fd = Object.fromEntries(new FormData(form));
      // Editing: a time that wasn't touched keeps its seconds (the picker works in whole minutes).
      if (entry) for (const i of $$('input[type="hidden"][data-exact]', form)) if (i.name && i.value === toInput(+i.dataset.exact)) fd[i.name] = `@${i.dataset.exact}`;
      form.dataset.busy = '1';
      try {
        const out = await build(fd); // (a medicine asks first when it is sooner than its limit)
        if (!out) return;
        if (d) return d.done(out);
        const before = entry?.id != null ? editable(entry) : null;
        const saved = await save({ ...(entry?.id != null ? { id: entry.id } : {}), ...out }, entry);
        closeSheet();
        const label = typeOf(out.type || entry.type).label;
        // Undo after an edit puts the entry back as it was. (If someone changes it
        // in between, the usual "changed since" answer stops the undo.)
        if (before && saved?.id != null) toast(`${label} saved`, 'Undo', async () => { await save({ id: saved.id, ...before }, saved); toast('Change undone'); });
        else toast(`${label} saved`);
        after?.();
      } catch (err) {
        if (err.status === 409) closeSheet(); // the list behind now shows their version
        toast(err.message);
      } finally { delete form.dataset.busy; }
    };
    const del = $('[data-del]', el);
    if (del) del.onclick = async () => { closeSheet(); await remove(entry); after?.(); };
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
  });
}
function needTime(v, label = 'time') { const t = fromInput(v); if (!t) throw new Error(`Please set the ${label}`); return t; }
// An Error for a field of the open form that is empty or wrong; the field is marked too (flag, in a11y.js).
const bad = (field, msg) => new Error(flag(typeof field === 'string' ? $(`#sheet [name="${field}"]`) : field, msg));

// ----- feed
function feedSheet(entry, method) {
  method = method || entry?.data.method || 'bottle';
  if (!['bottle', 'solids'].includes(method)) method = 'bottle';
  const d = entry?.data || {};
  if (method === 'solids') {
    formSheet(`<h3>${emo('🥣')}${entry ? 'Edit solids' : 'Solids'}</h3>` + F.time('start', 'Time', entry?.start ?? Date.now()) +
      solidsBody(entry) + F.note(entry?.note) + F.foot(entry), entry, (fd) => {
      const start = needTime(fd.start);
      const items = readSolidItems($('#sheet'));
      if (!items.length) throw bad($('#sheet .i-name'), 'Enter at least one food');
      const kcal = eatenTotal(items); // what was eaten; each item keeps what was served
      return { type: 'feed', start, end: start, data: { method, items, kcal, food: items.map((i) => i.name).join(', ') }, note: fd.note };
    });
    wireSolids($('#sheet'));
    return;
  }
  const presets = P().volume === 'oz' ? [2, 3, 4, 5, 6, 8] : [60, 90, 120, 150, 180, 240];
  // A new bottle starts as the last one: same amount, same contents.
  const last = entry ? null : lastBottle()?.data;
  const same = last && +last.amount > 0 ? volOut(last.amount) : '';
  formSheet(title('feed', entry ? 'Edit bottle' : 'Bottle') + F.time('start', 'Time', entry?.start ?? Date.now()) +
    F.seg('contents', CONTENTS, d.contents || (ownKey(CONTENTS, last?.contents) ? last.contents : '') || localStorage.getItem('lastContents') || 'formula', 'Contents') +
    F.num('amount', 'Amount', entry ? volOut(d.amount) : same, P().volume, 'any', true) +
    `<div class="quick" role="group" aria-label="Usual amounts">${same !== '' ? `<button type="button" class="chip" data-amt="${esc(same)}" data-same aria-pressed="false">Same as last · ${esc(same)} ${P().volume}</button>` : ''}${presets.map((p) => `<button type="button" class="chip" data-amt="${p}" aria-pressed="false">${p} ${P().volume}</button>`).join('')}</div>` +
    `<div class="hint" id="bKcal" role="status" style="text-align:left;margin:-4px 2px 12px"></div>` + F.note(entry?.note) + F.foot(entry), entry, (fd) => {
    const start = needTime(fd.start);
    if (!fd.amount) throw bad('amount', 'Enter an amount');
    localStorage.setItem('lastContents', fd.contents);
    // an amount that wasn't retyped keeps its exact value (the field shows it rounded)
    const amount = d.amount != null && d.method === method && fd.amount === volOut(d.amount) ? d.amount
      : same !== '' && fd.amount === String(same) ? +last.amount : volIn(fd.amount);
    return { type: 'feed', start, end: start, data: { ...(d.method === method ? d : {}), method, contents: fd.contents, amount }, note: fd.note };
  });
  const el = $('#sheet'), form = $('form', el);
  const upd = () => {
    const input = $('input[name="amount"]', form);
    if (!input || !form.isConnected) return; // the sheet has moved on
    const amt = volIn(input.value), contents = $('input[name="contents"]:checked', form)?.value;
    $('#bKcal', form).textContent = amt ? `≈ ${kcalFmt(bottleKcal({ method: 'bottle', amount: amt, contents }))}` : '';
    // outline the amount shortcut that matches what's entered
    $$('[data-amt]', form).forEach((b) => b.setAttribute('aria-pressed', b.classList.toggle('sel', input.value !== '' && +b.dataset.amt === +input.value)));
  };
  form.addEventListener('input', upd); form.addEventListener('change', upd); form.addEventListener('click', () => setTimeout(upd));
  upd();
  $$('[data-amt]', el).forEach((b) => (b.onclick = () => { $('input[name="amount"]', el).value = b.dataset.amt; }));
}

// ----- timers (sleep / tummy)
function timerSheet(type, entry) {
  const act = entry ? (entry.end == null ? entry : null) : activeOf(type);
  if (act && type === 'sleep') {
    const w = openWake(act);
    openSheet(`${title(type, 'Sleep')}
      <div class="card sleep-now ${w ? 'is-awake' : ''}"><div class="muted">${w ? `Awake since ${fmtTime(w.start)}` : `Asleep${wakesOf(act).length ? '' : ` since ${fmtTime(act.start)}`}`}</div>
        <div class="clock" data-tick="${act.id}"></div></div>
      ${wakesOf(act).length ? `${sleepStatsHtml(act)}<div class="card">${sleepBar(act)}</div>${sleepTimeline(act)}` : ''}
      ${F.time('', 'Went to sleep', act.start, 'tStart')}
      ${liveWakesField(act)}
      <div class="sheet-foot"><button class="btn danger" id="tDiscard">Discard</button>
        <button class="btn" id="tWake">${w ? `${emo('😴')} Back asleep` : `${emo('👀')} Awake`}</button><button class="btn primary" id="tStop">Stop</button></div>`, (el) => {
      $('#tStart').onchange = async (ev) => {
        const s = fromInput(ev.target.value);
        if (!s || s > Date.now() || ev.target.value === toInput(act.start)) return; // not changed: keep its seconds
        try { await save({ id: act.id, start: s }, act); tick(); } catch (err) { toast(err.message); redrawSleep(act.id); }
      };
      wireLiveWakes(el, act);
      $('#tWake').onclick = async () => { if (!await leaveNewWake()) return; closeSheet(); await (w ? markAsleep(act) : markAwake(act)); };
      $('#tStop').onclick = async () => { if (!await leaveNewWake()) return; closeSheet(); await stopSleep(act); };
      $('#tDiscard').onclick = async () => { closeSheet(); await remove(act); };
      tick();
    });
    return;
  }
  if (act) {
    openSheet(`${title(type, TYPES[type].label)}
      <div class="card" style="text-align:center;margin-bottom:14px"><div class="muted">In progress</div><div class="clock" style="font-size:40px;font-weight:800" data-tick="${act.id}"></div></div>
      ${F.time('', 'Started', act.start, 'tStart')}
      <div class="sheet-foot"><button class="btn danger" id="tDiscard">Discard</button><button class="btn primary" id="tStop">Stop</button></div>`, (el) => {
      $('#tStart').onchange = async (ev) => {
        const s = fromInput(ev.target.value);
        if (!s || s > Date.now() || ev.target.value === toInput(act.start)) return; // not changed: keep its seconds
        try { await save({ id: act.id, start: s }, act); tick(); } catch (err) { toast(err.message); timerSheet(type); }
      };
      $('#tStop').onclick = async () => { closeSheet(); await stopTimer(act); };
      $('#tDiscard').onclick = async () => { closeSheet(); await remove(act); };
      tick();
    });
    return;
  }
  const isEdit = !!entry;
  formSheet(`${title(type, isEdit ? `Edit ${TYPES[type].label.toLowerCase()}` : TYPES[type].label)}
    ${isEdit ? '' : `<button type="button" class="btn primary block" id="tGo" style="padding:18px;font-size:18px">${emo('▶')} Start timer</button>
      <div class="hint" style="margin:16px 0 10px">— or log a past ${TYPES[type].label.toLowerCase()} —</div>`}
    ${isEdit && wakesOf(entry).length ? `${sleepStatsHtml(entry)}<div class="card" style="margin-bottom:14px">${sleepBar(entry)}</div>` : ''}
    <div class="two">${F.time('start', 'Start', entry?.start ?? Date.now() - HOUR)}${F.time('end', 'End', entry?.end ?? Date.now())}</div>
    ${type === 'sleep' ? wakesField(entry) : ''}
    ${canResumeSleep(entry) ? '<button type="button" class="btn block" id="tResume" style="margin-bottom:14px"><span aria-hidden="true">↺</span> Resume this sleep</button>' : ''}
    ${F.note(entry?.note)}${F.foot(entry)}`, entry, (fd) => {
    const start = needTime(fd.start, 'start time'), end = needTime(fd.end, 'end time');
    if (end < start) throw new Error('End must be after start');
    if (end > Date.now() + MIN && end !== entry?.end) throw new Error('That would end in the future. Check the times.');
    const data = { ...(entry?.data || {}) };
    if (type === 'sleep') data.wakes = readWakes(fd, start, end);
    return { type, start, end, data, note: fd.note };
  });
  if (type === 'sleep') wireWakes($('#sheet'));
  const res = $('#tResume');
  if (res) res.onclick = () => resumeSleep(entry);
  const go = $('#tGo');
  if (go) go.onclick = async () => {
    if (go.disabled) return;
    go.disabled = true; // one timer, however many taps
    try { await save({ type, start: Date.now(), end: null, data: {}, single: true }); closeSheet(); toast(`${TYPES[type].label} timer started`); }
    catch (err) { if (err.status === 409) closeSheet(); go.disabled = false; toast(err.message); }
  };
}
async function stopTimer(e) {
  if (e.type === 'sleep') return stopSleep(e);
  if (e.type === 'nursing') return stopNursing(e);
  await onLatest(e, (x) => save({ id: x.id, end: Math.max(Date.now(), x.start) }, x));
  toast(`${typeOf(e.type).label} · ${fmtDur(Date.now() - e.start)}`);
}

// ----- simple event forms
function diaperSheet(entry) {
  const d = entry?.data || {};
  const colors = Object.fromEntries(Object.entries(POOP_COLORS).map(([k, c]) => [k, [`<span class="swatch" style="background:${c}"></span>`, k]]));
  formSheet(title('diaper', entry ? 'Edit diaper' : 'Diaper') + F.pick('kind', DIAPER, d.kind || 'wet', '', 'Kind') +
    `<div class="field" id="colorField"><span>Color (optional)</span>${F.pick('color', colors, d.color, 'colors', 'Color (optional). Choose the same one again to clear it')}</div>` +
    F.time('start', 'Time', entry?.start ?? Date.now()) + F.note(entry?.note) + F.foot(entry), entry, (fd) => {
    const start = needTime(fd.start);
    const data = { ...d, kind: fd.kind };
    if (fd.color && !$('#colorField').hidden) data.color = fd.color; else delete data.color;
    return { type: 'diaper', start, end: start, data, note: fd.note };
  });
  // tapping a selected color again clears it
  $$('input[name="color"]', $('#sheet')).forEach((r) => r.addEventListener('click', function () {
    if (this.dataset.was === '1') { this.checked = false; this.dataset.was = ''; } else { $$('input[name="color"]').forEach((x) => (x.dataset.was = '')); this.dataset.was = '1'; }
  }));
  if (d.color) { const r = $$('input[name="color"]', $('#sheet')).find((x) => x.value === d.color); if (r) r.dataset.was = '1'; }
  // The colours are for a dirty diaper. (An older entry that has one on a wet diaper still shows it.)
  const showColors = () => {
    const kind = $('#sheet input[name="kind"]:checked')?.value;
    $('#colorField').hidden = !(['dirty', 'mixed'].includes(kind) || (kind === d.kind && d.color));
  };
  $$('#sheet input[name="kind"]').forEach((r) => r.addEventListener('change', showColors));
  showColors();
}

function growthSheet(entry) {
  const d = entry?.data || {};
  // what each weight field shows; a weight that isn't retyped keeps its exact value
  const tot = d.weight != null ? d.weight / LB * 16 : null;
  const shown = d.weight == null ? {} : { kg: round1(d.weight / 1000), lb: String(Math.floor(tot / 16)), oz: round1(tot % 16) };
  let wField;
  if (P().weight === 'kg') wField = F.num('kg', 'Weight', shown.kg ?? '', 'kg');
  else wField = `<div class="two">${F.num('lb', 'Weight', shown.lb ?? '', 'lb', '1')}${F.num('oz', '<span aria-hidden="true">&nbsp;</span><span class="sr">Ounces</span>', shown.oz ?? '', 'oz')}</div>`;
  formSheet(title('growth', entry ? 'Edit growth' : 'Growth') + F.time('start', 'Date', entry?.start ?? Date.now()) + wField +
    `<div class="two">${F.num('length', 'Length', lenOut(d.length), P().length)}${F.num('head', 'Head circ.', lenOut(d.head), P().length)}</div>` +
    F.note(entry?.note) + F.foot(entry), entry, (fd) => {
    const start = needTime(fd.start, 'date');
    let w = null;
    if (P().weight === 'kg') w = fd.kg ? (fd.kg === shown.kg ? d.weight : +fd.kg * 1000) : null;
    else if (fd.lb || fd.oz) w = fd.lb === shown.lb && fd.oz === shown.oz ? d.weight : ((+fd.lb || 0) * 16 + (+fd.oz || 0)) / 16 * LB;
    if (w == null && !fd.length && !fd.head) throw bad(P().weight === 'kg' ? 'kg' : 'lb', 'Enter at least one measurement');
    const same = (typed, stored) => (stored != null && typed === lenOut(stored) ? stored : lenIn(typed));
    return { type: 'growth', start, end: start, data: { ...d, weight: w, length: same(fd.length, d.length), head: same(fd.head, d.head) }, note: fd.note };
  });
}

function otherSheet(type, entry) {
  const d = entry?.data || {};
  let body = '';
  if (type === 'temp') body = F.num('value', 'Temperature', tempOut(d.value), '°' + P().temp, 'any', true);
  formSheet(title(type, (entry ? 'Edit ' : '') + typeOf(type).label) + F.time('start', 'Time', entry?.start ?? Date.now()) + body +
    F.note(entry?.note) + F.foot(entry), entry, (fd) => {
    const start = needTime(fd.start);
    let data = { ...d };
    if (type === 'temp') { if (!fd.value) throw bad('value', 'Enter a temperature'); data = { ...d, value: d.value != null && fd.value === tempOut(d.value) ? d.value : tempIn(fd.value) }; }
    if (type === 'note' && !fd.note) throw bad('note', 'Write a note');
    return { type, start, end: start, data, note: fd.note };
  });
}

function moreSheet() {
  openSheet(`<h3>More</h3><div class="actions">${['tummy', 'temp', 'bath', 'note'].map((t) => `<button class="action" data-t="${t}" data-more="${t}"><span class="ic" aria-hidden="true">${TYPES[t].icon}</span>${TYPES[t].label}</button>`).join('')}
    ${Object.entries(RECORDS).map(([t, r]) => `<button class="action" data-t="${t}" data-records="${t}"><span class="ic" aria-hidden="true">${r.icon}</span>${r.title}</button>`).join('')}
    <button class="action" data-appts><span class="ic" aria-hidden="true">🩺</span>Appointments</button></div>
    <div class="sheet-foot"><button class="btn block" data-close>Close</button></div>`, (el) => {
    $$('[data-more]', el).forEach((b) => (b.onclick = () => openAdd(b.dataset.more)));
    $$('[data-records]', el).forEach((b) => (b.onclick = () => recordsSheet(b.dataset.records)));
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
  });
}

function babySheet(b) {
  openSheet(`<form><h3>${b ? 'Edit baby' : 'Add baby'}</h3>
    ${F.text('name', 'Name', b?.name, "Baby's name", true)}
    <label class="field"><span>Birth date (or due date)</span><input type="date" name="birth" value="${esc(b?.birth || '')}"></label>
    ${featureRows(b)}
    <div class="sheet-foot">${b ? '<button type="button" class="btn danger" id="delBaby">Delete</button>' : '<button type="button" class="btn" data-close>Cancel</button>'}<button class="btn primary">Save</button></div></form>`, (el) => {
    $$('[data-close]', el).forEach((x) => (x.onclick = closeSheet));
    $('form', el).onsubmit = async (ev) => {
      ev.preventDefault();
      const form = ev.target, { nursing, pumping, ...fd } = Object.fromEntries(new FormData(form));
      const features = { ...(nursing && { nursing }), ...(pumping && { pumping }) };
      if (!fd.name.trim()) return toast(flag(form.elements.namedItem('name'), 'Enter a name'));
      if (form.dataset.busy) return; // a second tap would add the baby twice
      form.dataset.busy = '1';
      try {
        if (b) { await api('PUT', `babies/${b.id}`, fd); await saveFeatures(b.id, b, features); } else {
          const nb = await api('POST', 'babies', fd);
          S.babyId = nb.id; localStorage.setItem('babyId', nb.id);
          await saveFeatures(nb.id, nb, features);
        }
        closeSheet(); await refresh();
      } catch (err) { toast(err.message); } finally { delete form.dataset.busy; }
    };
    const del = $('#delBaby', el);
    if (del) del.onclick = async () => {
      const typed = await confirmTyped(`Delete ${b.name}? ${b.name} and everything logged for them will disappear from the app now. `
        + `For 30 days you can bring them back under Settings → Babies. After that they are removed for good.`, b.name);
      if (!typed) return;
      try { await api('DELETE', `babies/${b.id}?confirm=${encodeURIComponent(typed)}`); } catch (err) { return toast(err.message); }
      if (S.babyId === b.id) { S.babyId = null; localStorage.removeItem('babyId'); }
      closeSheet(); await refresh();
      toast(`${b.name} deleted`, 'Undo', async () => {
        try { await api('POST', `restore/${b.id}`); S.babyId = b.id; localStorage.setItem('babyId', b.id); await refresh(); } catch (err) { toast(err.message); }
      });
    };
  });
}

function babyPicker() {
  if (S.babies.length < 2) return;
  openSheet(`<h3>Switch baby</h3><div class="stack">${S.babies.map((b) => `<button class="btn block" data-pick="${b.id}" style="text-align:left"${b.id === S.babyId ? ' aria-current="true"' : ''}>${b.id === S.babyId ? `${emo('✓')} ` : ''}${esc(b.name)} <span class="muted">${babyAge(b.birth)}</span></button>`).join('')}</div>`, (el) => {
    $$('[data-pick]', el).forEach((x) => (x.onclick = async () => { S.babyId = +x.dataset.pick; localStorage.setItem('babyId', S.babyId); closeSheet(); await refresh(); }));
  });
}

function openAdd(type) {
  if (type === 'feed') { // the kind that was last logged
    const nursed = activeOf('nursing') || S.last?.nursing;
    if (nursed && featureOn('nursing') && nursed.start >= (S.last?.feed?.start ?? 0)) return nursingSheet();
    return feedSheet(null, S.last?.feed?.data?.method);
  }
  if (type === 'nursing') return nursingSheet();
  if (type === 'pumping') return pumpingSheet();
  if (type === 'bottle') return feedSheet(null, 'bottle');
  if (type === 'solids') return feedSheet(null, 'solids');
  if (type === 'diaper') return diaperSheet();
  if (TIMER_TYPES.has(type)) return timerSheet(type);
  if (type === 'growth') return growthSheet();
  if (type === 'medicine') return medicineSheet();
  if (type === 'more') return moreSheet();
  return otherSheet(type);
}
function openEdit(e) {
  if (e.type === 'feed') return feedSheet(e);
  if (e.type === 'nursing') return nursingSheet(e);
  if (e.type === 'pumping') return pumpingSheet(e);
  if (e.type === 'diaper') return diaperSheet(e);
  if (TIMER_TYPES.has(e.type)) return timerSheet(e.type, e);
  if (e.type === 'growth') return growthSheet(e);
  if (e.type === 'medicine') return medicineSheet(e);
  if (DATED.has(e.type)) return recordSheet(e.type, e);
  return otherSheet(e.type, e);
}

// ---------------------------------------------------------------- toast
let toastTimer;
const UNDO_MS = 8000; // how long a message with a button (Undo) stays
function toast(msg, action, fn) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
  t.hidden = false;
  say(action ? `${msg}. ${action} is available.` : msg);
  if (action) $('button', t).onclick = () => { t.hidden = true; fn(); };
  clearTimeout(toastTimer);
  const later = () => { toastTimer = setTimeout(() => (t.hidden = true), action ? UNDO_MS : 2200); };
  later();
  // it stays while its button has focus (reached with a keyboard or a screen reader)
  t.onfocusin = () => clearTimeout(toastTimer);
  t.onfocusout = () => { clearTimeout(toastTimer); later(); };
}

// ---------------------------------------------------------------- events
document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-add],[data-edit],[data-open],[data-stop],[data-wake],[data-resume],[data-nurse],[data-med],[data-filter],[data-tab]');
  if (!el || el.closest('#sheet')) return;
  if (el.dataset.wake || el.dataset.resume) {
    const e = S.active.find((x) => x.id === +(el.dataset.wake || el.dataset.resume));
    if (e) return el.dataset.wake ? markAwake(e) : markAsleep(e);
  }
  if (el.dataset.nurse) { const e = S.active.find((x) => x.id === +el.dataset.nurse); if (e) return nurseSide(e, el.dataset.side); }
  if (el.dataset.tab) {
    // a tab opens on today and the last week, not where it was left days ago
    if (el.dataset.tab !== S.tab) { S.sumDay = startOfDay(Date.now()); S.histDays = 7; }
    S.tab = el.dataset.tab; S.setPage = null; window.scrollTo(0, 0); return render();
  }
  if (el.dataset.add) return openAdd(el.dataset.add);
  if (el.dataset.med) return medicineSheet(null, S.medicines.find((m) => m.key === el.dataset.med)?.name);
  if (el.dataset.filter) { S.histFilter = el.dataset.filter; return renderHistory(); }
  if (el.dataset.stop) { const e = S.active.find((x) => x.id === +el.dataset.stop); if (e) return stopTimer(e); }
  const id = +(el.dataset.edit || el.dataset.open);
  // The newest copy this page holds: Home's and History's are fetched at different
  // moments, and a form opened from the older one would be refused as out of date.
  const e = [S.active.find((x) => x.id === id), S.today.find((x) => x.id === id), cache.get(id)]
    .filter(Boolean).sort((a, b) => (b.updated_at || 0) - (a.updated_at || 0))[0];
  if (e) openEdit(e);
});
$('#babySwitch').onclick = babyPicker;
// The dot in the corner, in words. On the iPhone app it is what iCloud is doing.
function syncText() {
  if ($('#sync').classList.contains('err')) return 'Not connected: the last change or refresh did not get through';
  if (S.local) return S.sync || 'Saved on this iPhone';
  return S.okAt ? `Up to date. Last checked at ${fmtTime(S.okAt)}` : 'Connected';
}
$('#sync').onclick = () => toast(syncText());

// keep in sync with other caregivers
const typing = () => ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
document.addEventListener('visibilitychange', () => { if (!document.hidden && $('#sheetWrap').hidden && !S.signedOut && !typing()) refresh(); });
setInterval(() => { if (!document.hidden && $('#sheetWrap').hidden && !S.signedOut && ['home', 'plan'].includes(S.tab)) refresh(); }, 20000);
// Escape closes what is open, for a keyboard
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (!$('#dialogWrap').hidden) dialogDone?.(false); else if (!$('#sheetWrap').hidden) dismissSheet();
});

// once every script of the page is in (this one is the first of several)
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh); else refresh();
