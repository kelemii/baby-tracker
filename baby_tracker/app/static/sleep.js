'use strict';
/* Night wakes inside one sleep. A sleep entry can carry data.wakes =
   [{ start, end }] (end is null while he's awake right now). The sleep's
   start..end is the whole stretch "in bed"; actual sleep is that minus the
   wakes. Uses helpers from app.js. */

const wakesOf = (e) => (e?.type === 'sleep' && Array.isArray(e.data?.wakes) ? [...e.data.wakes].sort((a, b) => a.start - b.start) : []);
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
  const settled = aw.filter((s) => !s.open); // wakes he's gone back to sleep from
  return {
    segs, span: (e.end ?? now) - e.start, asleep: sum(sl), awake: sum(aw), wakes: wakesOf(e).length,
    longest: Math.max(0, ...sl.map(len)), backToSleep: settled.length ? sum(settled) / settled.length : 0,
  };
}
// actual sleep of one entry inside [from, to)
const asleepIn = (e, from, to) => sleepSegments(e).filter((s) => s.kind === 'sleep')
  .reduce((a, s) => a + Math.max(0, Math.min(s.end, to) - Math.max(s.start, from)), 0);

// ---------------------------------------------------------------- actions
async function markAwake(e) {
  if (openWake(e)) return;
  await save({ id: e.id, data: { ...e.data, wakes: [...wakesOf(e), { start: Date.now(), end: null }] } });
  toast('Awake · tap "Back asleep" when he settles');
}
async function markAsleep(e) {
  const w = openWake(e);
  if (!w) return;
  const now = Date.now();
  await save({ id: e.id, data: { ...e.data, wakes: wakesOf(e).map((x) => (x === w ? { ...x, end: now } : x)) } });
  toast(`Back asleep · awake ${fmtDur(now - w.start)}`);
}
// Stopping while awake ends the sleep when he woke (that wake was the morning).
async function stopSleep(e) {
  const w = openWake(e), now = Date.now();
  const end = w ? Math.max(e.start, w.start) : Math.max(now, e.start);
  const wakes = wakesOf(e).filter((x) => x !== w);
  await save({ id: e.id, end, data: { ...e.data, wakes } });
  const st = sleepStats({ ...e, end, data: { ...e.data, wakes } });
  toast(`Sleep · ${fmtDur(st.asleep)} asleep${st.wakes ? ` · woke ${st.wakes}×` : ''}`);
}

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

// a horizontal bar: asleep pieces in the sleep colour, wakes in amber
function sleepBar(e) {
  const st = sleepStats(e), span = Math.max(1, st.span);
  return `<div class="sleepbar" role="img" aria-label="${fmtDur(st.asleep)} asleep, awake ${st.wakes} times">
      ${st.segs.map((s) => `<i class="${s.kind}" style="left:${((s.start - e.start) / span) * 100}%;width:${((s.end - s.start) / span) * 100}%"></i>`).join('')}</div>
    <div class="sleepbar-axis"><span>${fmtTime(e.start)}</span><span class="legend"><i class="sleep"></i>Asleep <i class="awake"></i>Awake</span><span>${e.end ? fmtTime(e.end) : 'now'}</span></div>`;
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
    <div class="info" data-open="${e.id}"><div class="ttl"><span class="pulse"></span>${w ? 'Awake' : 'Asleep'}</div>
    <div class="sub">${w ? `woke ${fmtTime(w.start)}` : `since ${fmtTime(e.start)}${n ? ` · woke ${n}×` : ''}`}</div>
    <div class="clock" data-tick="${e.id}"></div></div>
    <div class="timer-btns">
      ${w ? `<button class="btn" data-resume="${e.id}">😴 Back asleep</button>` : `<button class="btn" data-wake="${e.id}">👀 Awake</button>`}
      <button class="btn primary" data-stop="${e.id}">Stop</button></div></div>`;
}
// what the running clock counts: time awake during a wake, else time since bed
const tickFrom = (e) => openWake(e)?.start ?? e.start;

// ---------------------------------------------------------------- forms
// Wakes in the past-sleep form: each has "woke" and "back asleep" times.
let wakeSeq = 0;
const wakeRow = (w) => {
  const i = wakeSeq++;
  return `<div class="wake-row card" data-wake-row="${i}"><div class="two">${F.time(`wake_s_${i}`, 'Woke', w.start)}${F.time(`wake_e_${i}`, 'Back asleep', w.end)}</div>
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
  };
  rows.addEventListener('click', (ev) => { if (ev.target.classList.contains('x')) ev.target.closest('.wake-row').remove(); });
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
