'use strict';
/* Night wakes inside one sleep. A sleep entry can carry data.wakes =
   [{ start, end }] (end is null during a wake that is still going). The sleep's
   start..end is the whole stretch "in bed"; actual sleep is that minus the
   wakes. Uses helpers from app.js. */

// Only wakes that have a time: one that doesn't (a damaged entry from another phone) is left out.
const wakesOf = (e) => (e?.type === 'sleep' && Array.isArray(e.data?.wakes)
  ? e.data.wakes.filter((w) => w && typeof w === 'object' && Number.isFinite(w.start) && (w.end == null || Number.isFinite(w.end))).sort((a, b) => a.start - b.start) : []);
const openWake = (e) => { const w = wakesOf(e); const last = w[w.length - 1]; return e?.end == null && last && last.end == null ? last : null; };

// The sleep split into alternating asleep / awake pieces.
function sleepSegments(e, now = Date.now()) {
  const end = e.end ?? now, segs = [];
  let t = e.start;
  for (const w of wakesOf(e)) {
    const ws = Math.max(t, Math.min(w.start, end)), we = Math.min(end, w.end ?? now);
    if (ws > t) segs.push({ kind: 'sleep', start: t, end: ws });
    if (we > ws) segs.push({ kind: 'awake', start: ws, end: we, open: w.end == null });
    t = Math.max(t, we);
  }
  if (end > t) segs.push({ kind: 'sleep', start: t, end });
  return segs;
}
function sleepStats(e, now = Date.now()) {
  const segs = sleepSegments(e, now);
  const len = (s) => s.end - s.start, sum = (a) => a.reduce((x, s) => x + len(s), 0);
  const sl = segs.filter((s) => s.kind === 'sleep'), aw = segs.filter((s) => s.kind === 'awake');
  const settled = aw.filter((s) => !s.open); // wakes that ended in going back to sleep
  return {
    segs, span: (e.end ?? now) - e.start, asleep: sum(sl), awake: sum(aw), wakes: wakesOf(e).length,
    longest: Math.max(0, ...sl.map(len)), backToSleep: settled.length ? sum(settled) / settled.length : 0,
  };
}
// ---------------------------------------------------------------- which day a sleep counts for
// A night counts whole for the day it ends in, from bedtime on, and not for the evening it
// began: a sleep that starts at 7 PM or later, or from 5 PM if it runs past midnight.
// (sensors.py has the same rule for Home Assistant: keep them in step.)
const NIGHT_FROM = 19, EVENING_FROM = 17;
// the day (its midnight) a night sleep counts for; null for any other sleep
function nightDay(e, now = Date.now()) {
  const next = addDays(startOfDay(e.start), 1), h = new Date(e.start).getHours();
  return h >= NIGHT_FROM || (h >= EVENING_FROM && (e.end ?? now) > next) ? next : null;
}
// the part of a sleep that counts for `day`, as [from, to), or null
function sleepOnDay(e, day, now = Date.now()) {
  const next = addDays(day, 1), night = nightDay(e, now);
  if (night === day) return [e.start, next];
  return (night == null || night < day) && e.start < next && (e.end ?? now) > day ? [day, next] : null;
}
// actual sleep (night wakes left out) of one entry that counts for `day`
function asleepOnDay(e, day, now = Date.now()) {
  const part = sleepOnDay(e, day, now);
  return !part ? 0 : sleepSegments(e, now).filter((s) => s.kind === 'sleep')
    .reduce((a, s) => a + Math.max(0, Math.min(s.end, part[1]) - Math.max(s.start, part[0])), 0);
}

// ---------------------------------------------------------------- actions
// Each of these works from the entry as the page has it. If someone else has
// changed the sleep since (logged a wake from their phone), onLatest does it
// again on their version, so nothing they logged is lost.
const markAwake = (e) => onLatest(e, async (e) => {
  if (openWake(e)) return;
  await save({ id: e.id, data: { ...e.data, wakes: [...wakesOf(e), { start: Date.now(), end: null }] } }, e);
  toast('Awake · tap "Back asleep" once settled');
});
const markAsleep = (e) => onLatest(e, async (e) => {
  const w = openWake(e);
  if (!w) return;
  const now = Date.now();
  await save({ id: e.id, data: { ...e.data, wakes: wakesOf(e).map((x) => (x === w ? { ...x, end: now } : x)) } }, e);
  toast(`Back asleep · awake ${fmtDur(now - w.start)}`);
});
// Stopping while awake ends the sleep where that wake began (that wake was the morning).
const stopSleep = (e) => onLatest(e, async (e) => {
  const w = openWake(e), now = Date.now(), from = e.start;
  const end = w ? Math.max(from, w.start) : Math.max(now, from);
  const wakes = wakesOf(e).filter((x) => x !== w);
  const data = { ...e.data, wakes };
  await save({ id: e.id, end, data }, e);
  const st = sleepStats({ type: 'sleep', start: from, end, data });
  toast(`Sleep · ${fmtDur(st.asleep)} asleep${st.wakes ? ` · woke ${st.wakes}×` : ''}`);
});

// ---------------------------------------------------------------- display
const durShort = (ms) => fmtDur(ms);

// summary line for history and the timer card
function sleepDetail(e) {
  const st = sleepStats(e);
  if (e.end == null) {
    const w = openWake(e);
    return w ? `awake since ${fmtTime(w.start)}${st.wakes > 1 ? ` · woke ${st.wakes}×` : ''}` : `${fmtDur(st.span)} · in progress${st.wakes ? ` · woke ${st.wakes}×` : ''}`;
  }
  return st.wakes ? `${fmtDur(st.asleep)} asleep · woke ${st.wakes}× · ${fmtDur(st.span)} in bed` : fmtDur(st.span);
}

// ---------------------------------------------------------------- resume a stopped sleep
// Only the baby's latest sleep, only when no sleep is running, and not one that
// ended in the future.
const canResumeSleep = (e) => e?.type === 'sleep' && e.id != null && e.end != null && e.end <= Date.now()
  && !activeOf('sleep') && S.last?.sleep?.id === e.id;

// Puts the sleep back in progress. A gap of a few minutes is taken as a mistaken
// Stop; for a longer one, asks whether it was slept through or was a
// night wake that is over now.
async function resumeSleep(e) {
  const now = Date.now(), gap = now - e.end;
  const go = async (wakes) => {
    closeSheet();
    try {
      await save({ id: e.id, end: null, data: { ...e.data, wakes } }, e);
      toast('Sleep resumed');
    } catch (err) { toast(err.message); }
  };
  if (gap < 5 * MIN) return go(wakesOf(e));
  openSheet(`<h3>${emo(TYPES.sleep.icon)}Resume sleep</h3>
    <p class="muted" style="margin:0 0 14px">It was stopped at ${fmtTime(e.end)}, ${fmtDur(gap)} ago. What happened since then?</p>
    <button type="button" class="btn primary block" id="rsSlept" style="margin-bottom:10px">${emo('😴')} Asleep the whole time</button>
    <button type="button" class="btn block" id="rsWoke" style="margin-bottom:10px">${emo('👀')} Woke up, and is back asleep now<br><small>logs the ${fmtDur(gap)} as a night wake</small></button>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button></div>`, (el) => {
    $('#rsSlept', el).onclick = () => go(wakesOf(e));
    $('#rsWoke', el).onclick = () => go([...wakesOf(e), { start: e.end, end: now }]);
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
  });
}

// a horizontal bar: asleep pieces in the sleep colour, wakes in amber
function sleepBar(e) {
  const st = sleepStats(e), span = Math.max(1, st.span);
  return `<div class="sleepbar" role="img" aria-label="${fmtDur(st.asleep)} asleep, awake ${st.wakes} times">
      ${st.segs.map((s) => `<i class="${s.kind}" style="left:${((s.start - e.start) / span) * 100}%;width:${((s.end - s.start) / span) * 100}%"></i>`).join('')}</div>
    <div class="sleepbar-axis"><span>${fmtTime(e.start)}</span><span class="legend" aria-hidden="true"><i class="sleep"></i>Asleep <i class="awake"></i>Awake</span><span>${e.end ? fmtTime(e.end) : 'now'}</span></div>`;
}

function sleepStatsHtml(e) {
  const st = sleepStats(e);
  const cell = (k, v) => `<div><span>${k}</span><b>${v}</b></div>`;
  return `<div class="sleep-stats">
    ${cell('Asleep', fmtDur(st.asleep))}${cell('In bed', fmtDur(st.span))}${cell('Woke', `${st.wakes}×`)}
    ${cell('Longest stretch', fmtDur(st.longest))}${cell('Back to sleep', st.backToSleep ? `${fmtDur(st.backToSleep)} avg` : '—')}${cell('Awake total', fmtDur(st.awake))}
  </div>`;
}

// one line per stretch: asleep / awake, with times and length
function sleepTimeline(e) {
  const st = sleepStats(e);
  if (st.segs.length < 2) return '';
  return `<div class="card list-card sleep-lines">${st.segs.map((s) => `<div class="sl ${s.kind}">
      <i></i><span class="t">${fmtTime(s.start)} – ${s.open || (s.end >= Date.now() - 1000 && e.end == null) ? 'now' : fmtTime(s.end)}</span>
      <span class="k">${s.kind === 'sleep' ? 'Asleep' : 'Awake'}</span><b>${fmtDur(s.end - s.start)}</b></div>`).join('')}</div>`;
}

// the Home card for a running sleep
function sleepTimerCard(e) {
  const w = openWake(e), n = wakesOf(e).length;
  return `<div class="card timer sleep-timer ${w ? 'is-awake' : ''}" data-t="sleep">
    <button type="button" class="info" data-open="${e.id}"><span class="sr">${w ? `Awake ${fmtDur(Date.now() - w.start)}, woke ${fmtTime(w.start)}` : `Asleep ${fmtDur(Date.now() - e.start)}, since ${fmtTime(e.start)}${n ? `, woke ${n} time${n === 1 ? '' : 's'}` : ''}`}. Open</span><div class="ttl" aria-hidden="true"><span class="pulse"></span>${w ? 'Awake' : 'Asleep'}</div>
    <div class="sub" aria-hidden="true">${w ? `woke ${fmtTime(w.start)}` : `since ${fmtTime(e.start)}${n ? ` · woke ${n}×` : ''}`}</div>
    <div class="clock" data-tick="${e.id}" aria-hidden="true"></div></button>
    <div class="timer-btns">
      ${w ? `<button class="btn" data-resume="${e.id}">${emo('😴')} Back asleep</button>` : `<button class="btn" data-wake="${e.id}">${emo('👀')} Awake</button>`}
      <button class="btn primary" data-stop="${e.id}" aria-label="Stop sleep">Stop</button></div></div>`;
}
// what the running clock counts: time awake during a wake, else time since bed
const tickFrom = (e) => openWake(e)?.start ?? e.start;

// ---------------------------------------------------------------- forms
// Wakes in the past-sleep form: each has "woke" and "back asleep" times.
let wakeSeq = 0;
const wakeRow = (w) => {
  const i = wakeSeq++;
  return `<div class="wake-row card" data-wake-row="${i}" role="group" aria-label="Night wake"><div class="two">${F.time(`wake_s_${i}`, 'Woke', w.start)}${F.time(`wake_e_${i}`, 'Back asleep', w.end)}</div>
    <button type="button" class="x" aria-label="Remove wake">×</button></div>`;
};
function wakesField(entry) {
  return `<div class="field"><span>Night wakes</span><div id="wakeRows">${wakesOf(entry).filter((w) => w.end != null).map(wakeRow).join('')}</div>
    <button type="button" class="link" id="addWake">+ Add a wake</button></div>`;
}
function wireWakes(el) {
  const rows = $('#wakeRows', el);
  $('#addWake', el).onclick = () => {
    const s = fromInput($('input[name="start"]', el).value) ?? Date.now() - HOUR, e = fromInput($('input[name="end"]', el).value) ?? Date.now();
    const mid = s + (e - s) / 2;
    rows.insertAdjacentHTML('beforeend', wakeRow({ start: mid, end: Math.min(e, mid + 15 * MIN) }));
    $('.when-btn', rows.lastElementChild).focus({ preventScroll: true }); // a screen reader goes on from the new row
  };
  rows.addEventListener('click', (ev) => { if (ev.target.classList.contains('x')) ev.target.closest('.wake-row').remove(); });
}
// ---------------------------------------------------------------- wakes of a running sleep
// In the running sleep's sheet, so a wake can be logged, or its times corrected,
// after it happened. Changing a time or removing a wake saves at once. A new wake
// is saved when "Add wake" is pressed, so a half-entered one never marks the baby awake.
const liveWakeRow = (w, i) => `<div class="wake-row card" role="group" aria-label="Night wake" ${i < 0 ? 'data-pending' : `data-live="${i}"`} data-s="${esc(w.start ?? '')}" data-e="${esc(w.end ?? '')}">
    <div class="two">${F.time('', 'Woke', w.start)}${F.time('', 'Back asleep', w.end)}</div>
    ${i < 0 ? '<button type="button" class="btn small primary" data-add-live style="margin:0 0 10px">Add wake</button>' : ''}
    <button type="button" class="x" aria-label="Remove wake">×</button></div>`;

function liveWakesField(e) {
  return `<div class="field" id="liveWakes"><span>Night wakes</span>
    <div id="liveRows">${wakesOf(e).map(liveWakeRow).join('')}</div>
    <button type="button" class="link" id="addLive">+ Add a wake that already happened</button>
    <p class="muted" style="font-size:13px;margin:2px 0 0">Tap a time to correct it. Leave “Back asleep” unset if this wake is still going.</p></div>`;
}

// Wakes in time order, or an Error saying what is wrong with them.
function checkWakes(wakes, start, now) {
  const out = wakes.map((w) => ({ start: w.start, end: w.end ?? null })).sort((a, b) => (a.start || 0) - (b.start || 0));
  out.forEach((w, i) => {
    if (!w.start) throw new Error('Set when the wake began');
    if (w.start < start) throw new Error('A wake can\'t be before the sleep started');
    if (w.start > now + MIN || (w.end != null && w.end > now + MIN)) throw new Error('That\'s in the future');
    if (w.end != null && w.end <= w.start) throw new Error('"Back asleep" must be after "Woke"');
    if (w.end == null && i < out.length - 1) throw new Error('Only the latest wake can be still going. Set when the earlier one ended.');
    if (i && w.start < out[i - 1].end) throw new Error('Wakes overlap');
  });
  return out;
}

// The new wake being entered in the running sleep's sheet, if there is one.
const newWakeRow = () => $('#sheet [data-pending]');
// Going on without a new wake whose times were set asks first. True: go on.
const leaveNewWake = async () => !newWakeRow()?.dataset.touched
  || confirmSheet('The new wake has not been added. Go on without it?', { ok: 'Discard', cancel: 'Keep editing', danger: true });
// Shows the running sleep's sheet as it is now. The new wake moves over as it stands:
// the row itself, so a time picker open on it still sets it.
function redrawSleep(id) {
  if ($('#sheetWrap').hidden || !$('#liveRows')) return; // closed meanwhile, or another sheet is open
  if (activeOf('sleep')?.id !== id) return closeSheet();
  const row = newWakeRow(), top = $('#sheet').scrollTop;
  timerSheet('sleep');
  if (row) { $('#liveRows').append(row); $('#addLive').hidden = true; }
  $('#sheet').scrollTop = top;
}

function wireLiveWakes(el, e) {
  const rows = $('#liveRows', el), add = $('#addLive', el);
  // an unset "Back asleep" reads better as what it means
  const label = () => $$('.wake-row', rows).forEach((row) => { const [, b] = $$('input[type="hidden"]', row); if (!b.value) $('.when-btn', b.parentElement).textContent = row.hasAttribute('data-pending') ? 'Still awake (tap to set)' : 'Still awake'; });
  // a row's times; one that wasn't touched keeps its exact stored time (the picker works in whole minutes)
  const readRow = (row) => {
    const [s, b] = $$('input[type="hidden"]', row).map((i) => i.value);
    const keep = (v, orig) => (orig && toInput(+orig) === v ? +orig : fromInput(v));
    return { start: keep(s, row.dataset.s), end: keep(b, row.dataset.e) };
  };
  // `added`: the new row, when it is part of what is saved. Until it is, it stays in the form.
  const commit = async (wakes, added) => {
    try {
      await save({ id: e.id, data: { ...e.data, wakes: checkWakes(wakes, e.start, Date.now()) } }, e);
      added?.remove();
    } catch (err) { toast(err.message); }
    redrawSleep(e.id);
  };
  const saved = (except) => $$('[data-live]', rows).filter((r) => r !== except).map(readRow);
  label();
  rows.addEventListener('change', (ev) => {
    const row = ev.target.closest('.wake-row');
    if (!row) return;
    if (row.hasAttribute('data-pending')) { row.dataset.touched = 1; return label(); }
    commit(saved());
  });
  rows.addEventListener('click', (ev) => {
    const row = ev.target.closest('.wake-row');
    if (!row) return;
    if (ev.target.closest('[data-add-live]')) return commit([...saved(), readRow(row)], row);
    if (!ev.target.classList.contains('x')) return;
    if (row.hasAttribute('data-pending')) { row.remove(); add.hidden = false; } else commit(saved(row));
  });
  add.onclick = () => {
    // start a little before now (or before the wake that is still going)
    const before = openWake(e)?.start ?? Date.now();
    rows.insertAdjacentHTML('beforeend', liveWakeRow({ start: Math.max(e.start, before - 15 * MIN), end: null }, -1));
    add.hidden = true;
    label();
    rows.lastElementChild.scrollIntoView({ block: 'nearest' });
    $('.when-btn', rows.lastElementChild).focus({ preventScroll: true }); // a screen reader goes on from the new row
  };
}

function readWakes(fd, start, end) {
  const out = [];
  for (const k of Object.keys(fd)) {
    const m = k.match(/^wake_s_(\d+)$/);
    if (!m) continue;
    const s = fromInput(fd[k]), e = fromInput(fd[`wake_e_${m[1]}`]);
    if (!s || !e) throw new Error('Set both times for each wake');
    if (e <= s) throw new Error('"Back asleep" must be after "Woke"');
    if (s < start || e > end) throw new Error('Wakes must be inside the sleep');
    out.push({ start: s, end: e });
  }
  out.sort((a, b) => a.start - b.start);
  for (let i = 1; i < out.length; i++) if (out[i].start < out[i - 1].end) throw new Error('Wakes overlap');
  return out;
}
