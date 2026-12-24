'use strict';
/* Nursing and pumping.
   A nursing entry carries data.turns = [{ side: 'left' | 'right', start, end }],
   in order; end is null on the side in use now. Between turns the timer is
   paused. Without turns (some imports) the sides weren't noted and the whole
   length counts. A pumping entry carries data.left and data.right in mL, or
   data.amount when only the total is known. Uses helpers from app.js. */

const SIDES = { left: 'Left', right: 'Right' };
const otherSide = (s) => (s === 'left' ? 'right' : 'left');

// Switched off for this child (Settings, Edit baby)? That hides the buttons; what was logged stays.
const featureOn = (key, b = baby()) => b?.settings?.[key] !== false;

// A feed of any kind; and one that counts for when the next is due (solids don't).
const isFeed = (e) => e.type === 'feed' || e.type === 'nursing';
const isMilkFeed = (e) => e.type === 'nursing' || (e.type === 'feed' && e.data?.method === 'bottle');

// The turns in order. Only ones that have a time, and none runs into the next one
// or past the end: two phones may each have added one, and either may have pressed Stop.
function turnsOf(e, now = Date.now()) {
  if (e?.type !== 'nursing' || !Array.isArray(e.data?.turns)) return [];
  const stop = e.end ?? now;
  const list = e.data.turns.filter((t) => t && typeof t === 'object' && Number.isFinite(t.start) && (t.end == null || Number.isFinite(t.end)))
    .sort((a, b) => a.start - b.start);
  return list.map((t, i) => {
    const start = Math.max(e.start, t.start), end = Math.min(stop, t.end ?? stop, list[i + 1]?.start ?? stop);
    return { side: ownKey(SIDES, t.side) ? t.side : null, start, end: Math.max(start, end), open: e.end == null && t.end == null && i === list.length - 1 };
  });
}
function nursingStats(e, now = Date.now()) {
  const turns = turnsOf(e, now);
  const sum = (list) => list.reduce((a, t) => a + t.end - t.start, 0);
  return {
    turns, left: sum(turns.filter((t) => t.side === 'left')), right: sum(turns.filter((t) => t.side === 'right')),
    total: turns.length ? sum(turns) : Math.max(0, (e.end ?? now) - e.start),
    open: turns.find((t) => t.open) || null, last: turns.filter((t) => t.side).pop()?.side || null,
  };
}
const pumpedMl = (d) => (d?.left == null && d?.right == null ? +d?.amount || 0 : (+d.left || 0) + (+d.right || 0));

// the line under the title in History
function nursingDetail(e) {
  const st = nursingStats(e);
  if (e.end == null) return `${fmtDur(st.total)} · ${st.open?.side || 'paused'} · in progress`;
  const sides = st.left && st.right ? `left ${fmtDur(st.left)}, right ${fmtDur(st.right)}` : st.last || '';
  return [st.total ? fmtDur(st.total) : '', sides].filter(Boolean).join(' · ');
}
function pumpingDetail(e) {
  const d = e.data || {};
  const sides = Object.keys(SIDES).filter((s) => +d[s] > 0).map((s) => `${s} ${vol(+d[s])}`).join(', ');
  return [pumpedMl(d) ? vol(pumpedMl(d)) : '', sides, e.end > e.start ? fmtDur(e.end - e.start) : ''].filter(Boolean).join(' · ');
}

// the line on Home's Nursing button
const nursingShort = (e) => { const st = nursingStats(e); return [st.total ? fmtDur(st.total) : '', st.last && `${st.last} last`].filter(Boolean).join(' · ') || 'Nursing'; };

// ---------------------------------------------------------------- the timer
// The turns as they are stored, with the one in use closed at `now`.
const closedTurns = (e, now) => turnsOf(e, now).map(({ side, start, end }) => ({ side, start, end }));

// A tap on a side: goes on with that side, or pauses if it is the one in use. A second
// tap that comes at once is the same tap (it would pause what the first one started).
let nurseTap = 0;
async function nurseSide(entry, side) {
  if (Date.now() - nurseTap < 600) return;
  nurseTap = Date.now();
  await onLatest(entry, async (e) => {
    const now = Date.now(), open = turnsOf(e, now).find((t) => t.open);
    let turns = closedTurns(e, now);
    if (open?.side !== side) {
      // a side that was on for a moment only was a slip
      const kept = turns.filter((t) => t.end - t.start >= 3000);
      turns = [...kept, { side, start: now, end: null }];
    }
    await save({ id: e.id, data: { ...e.data, turns } }, e);
    say(open?.side === side ? 'Paused' : `${SIDES[side]} side`);
  });
}
// Stopping while paused ends the nursing when the last side ended.
const stopNursing = (entry) => onLatest(entry, async (e) => {
  const now = Date.now(), turns = closedTurns(e, now), before = JSON.parse(JSON.stringify(e.data || {}));
  const end = Math.max(e.start, turns.length ? turns[turns.length - 1].end : now);
  const saved = await save({ id: e.id, end, data: { ...e.data, turns } }, e);
  toast(`Nursing · ${nursingDetail({ type: 'nursing', start: e.start, end, data: { turns } })}`, 'Undo', async () => {
    await save({ id: e.id, end: null, data: before }, saved); // it goes on as if Stop was never pressed
    toast('Nursing goes on');
  });
});

const sideButtons = (e) => {
  const st = nursingStats(e);
  return `<div class="nurse-sides" role="group" aria-label="Side">${Object.entries(SIDES).map(([k, l]) => {
    const on = st.open?.side === k;
    return `<button type="button" class="btn nurse-side ${on ? 'on' : ''}" data-nurse="${e.id}" data-side="${k}" aria-pressed="${on}"><span class="sr">${l}, ${fmtDur(st[k])}. ${on ? 'Pause' : 'Nurse on this side'}</span>
      <span aria-hidden="true">${on ? '❚❚' : '▶\uFE0E'} ${l}</span> <b data-tick="${e.id}" data-side="${k}" aria-hidden="true"></b></button>`;
  }).join('')}</div>`;
};
const nursingNow = (st) => (st.open ? (st.open.side ? `on the ${st.open.side}` : 'nursing') : 'paused');

// the Home card for a nursing that is going on
function nursingTimerCard(e) {
  const st = nursingStats(e);
  return `<div class="card timer nurse-timer ${st.open ? '' : 'is-paused'}" data-t="nursing">
    <button type="button" class="info" data-open="${e.id}"><span class="sr">Nursing, ${fmtDur(st.total)}, ${nursingNow(st)}, since ${fmtTime(e.start)}. Open</span><div class="ttl" aria-hidden="true"><span class="pulse"></span>Nursing</div>
    <div class="sub" aria-hidden="true">${nursingNow(st)} · since ${fmtTime(e.start)}</div>
    <div class="clock" data-tick="${e.id}" aria-hidden="true"></div></button>
    <button class="btn primary" data-stop="${e.id}" aria-label="Stop nursing">Stop</button>
    ${sideButtons(e)}</div>`;
}

function runningNursingSheet(e) {
  const st = nursingStats(e);
  const again = () => { const now = S.active.find((x) => x.id === e.id); if (now) runningNursingSheet(now); else closeSheet(); };
  openSheet(`${title('nursing', 'Nursing')}
    <div class="card nurse-now"><div class="muted">${cap1(nursingNow(st))}</div><div class="clock" data-tick="${e.id}"></div></div>
    ${sideButtons(e)}
    <p class="muted" style="margin:0 2px 14px">Tap the other side to switch, or the one in use to pause. The minutes can be changed after you stop.</p>
    ${F.time('', 'Started', e.start, 'tStart')}
    <div class="sheet-foot"><button type="button" class="btn danger" id="tDiscard">Discard</button><button type="button" class="btn primary" id="tStop">Stop</button></div>`, (el) => {
    $('#tStart').onchange = async (ev) => {
      const s = fromInput(ev.target.value);
      if (!s || ev.target.value === toInput(e.start)) return; // not changed: keep its seconds
      const now = Date.now(), first = turnsOf(e, now)[0];
      try {
        if (s >= (first?.end ?? now)) throw new Error(first && !first.open ? `The first side ended at ${fmtTime(first.end)}. Pick an earlier time.` : 'That\'s in the future');
        // the first side began when the nursing did; the others stay as they are
        const turns = turnsOf(e, now).map((t, i) => ({ side: t.side, start: i ? t.start : s, end: t.open ? null : t.end }));
        await save({ id: e.id, start: s, data: { ...e.data, turns } }, e);
      } catch (err) { toast(err.message); }
      again();
    };
    $$('[data-nurse]', el).forEach((b) => (b.onclick = async () => {
      try { await nurseSide(e, b.dataset.side); } catch (err) { toast(err.message); }
      again();
    }));
    $('#tStop').onclick = async () => { closeSheet(); await stopNursing(e); };
    $('#tDiscard').onclick = async () => { closeSheet(); await remove(e); };
    tick();
  });
}

// ---------------------------------------------------------------- forms
// minutes as the form shows them; a figure that isn't retyped keeps its exact length
const minOut = (ms) => (!ms ? '' : ms < MIN ? String(Math.max(0.1, Math.round(ms / MIN * 10) / 10)) : String(Math.round(ms / MIN)));
function minIn(typed, shown, exact, field) {
  if (typed === shown) return exact;
  const n = +typed;
  if (!(n >= 0 && n <= 600)) throw bad(field, 'Enter minutes, up to 600');
  return Math.round(n * MIN);
}
const minField = (name, label, v) => F.num(name, label, v, 'min');

function nursingSheet(entry) {
  const act = entry ? (entry.end == null ? entry : null) : activeOf('nursing');
  if (act) return runningNursingSheet(act);
  const st = entry ? nursingStats(entry) : null;
  const last = entry ? null : S.last?.nursing, lastSt = last && nursingStats(last);
  const shown = { left: minOut(st?.left), right: minOut(st?.right), last: st?.last || 'right' };
  formSheet(`${title('nursing', entry ? 'Edit nursing' : 'Nursing')}
    ${entry ? '' : `<div class="nurse-sides">${Object.entries(SIDES).map(([k, l]) => `<button type="button" class="btn primary nurse-go" data-go="${k}">${emo('▶\uFE0E')} Start ${l.toLowerCase()}</button>`).join('')}</div>
      ${lastSt?.last ? `<div class="hint" id="nLast">Last time ended on the <b>${lastSt.last}</b>, ${ago(last.end)}</div>` : ''}
      <div class="hint" style="margin:16px 0 10px">— or log a past nursing —</div>`}
    ${F.time('start', 'Started', entry?.start ?? Date.now() - 30 * MIN)}
    ${st && !st.turns.length && st.total ? `<p class="muted" style="margin:0 2px 12px">${fmtDur(st.total)}, sides not noted.</p>` : ''}
    <div class="two">${minField('left', 'Left', shown.left)}${minField('right', 'Right', shown.right)}</div>
    <div class="field" id="lastSide"><span>Ended on</span>${F.seg('last', SIDES, shown.last, 'Ended on')}</div>
    ${F.note(entry?.note)}${F.foot(entry)}`, entry, (fd) => {
    const start = needTime(fd.start, 'start time');
    const two = +fd.left > 0 && +fd.right > 0;
    if (entry && fd.left === shown.left && fd.right === shown.right && (!two || fd.last === shown.last)) {
      // only the time (or the note) changed: the turns move along with it
      const by = start - entry.start, data = { ...entry.data };
      if (by > 0 && entry.end + by > Date.now() + MIN) throw new Error('That would end in the future. Check the start time.');
      if (st.turns.length) data.turns = st.turns.map((t) => ({ side: t.side, start: t.start + by, end: t.end + by }));
      return { type: 'nursing', start, end: entry.end + by, data, note: fd.note };
    }
    const ms = { left: minIn(fd.left, shown.left, st?.left || 0, 'left'), right: minIn(fd.right, shown.right, st?.right || 0, 'right') };
    if (!ms.left && !ms.right) throw bad('left', 'Enter the minutes on at least one side');
    const turns = [];
    let t = start;
    for (const side of [otherSide(fd.last), fd.last]) if (ms[side]) { turns.push({ side, start: t, end: t + ms[side] }); t += ms[side]; }
    if (t > Date.now() + MIN) throw new Error('That would end in the future. Check the start time.');
    return { type: 'nursing', start, end: t, data: { ...(entry?.data || {}), turns }, note: fd.note };
  });
  const el = $('#sheet');
  // which side was last only needs asking when both were used
  const upd = () => { $('#lastSide', el).hidden = !(+$('[name="left"]', el).value > 0 && +$('[name="right"]', el).value > 0); };
  $$('[name="left"], [name="right"]', el).forEach((i) => i.addEventListener('input', upd));
  upd();
  $$('[data-go]', el).forEach((b) => (b.onclick = async () => {
    if (b.disabled) return;
    $$('[data-go]', el).forEach((x) => (x.disabled = true)); // one timer, however many taps
    const now = Date.now();
    try {
      await save({ type: 'nursing', start: now, end: null, data: { turns: [{ side: b.dataset.go, start: now, end: null }] }, single: true });
      closeSheet(); toast(`Nursing started on the ${b.dataset.go}`);
    } catch (err) { if (err.status === 409) closeSheet(); $$('[data-go]', el).forEach((x) => (x.disabled = false)); toast(err.message); }
  }));
}

function pumpingSheet(entry) {
  const d = entry?.data || {}, unit = P().volume;
  const shown = { left: volOut(d.left), right: volOut(d.right), amount: volOut(d.left == null && d.right == null ? d.amount : null), min: minOut(entry ? entry.end - entry.start : 0) };
  formSheet(`${title('pumping', entry ? 'Edit pumping' : 'Pumping')}${F.time('start', 'Time', entry?.start ?? Date.now())}
    <div class="two">${F.num('left', 'Left', shown.left, unit)}${F.num('right', 'Right', shown.right, unit)}</div>
    <div class="two">${F.num('amount', 'Total', shown.amount, unit)}${minField('min', 'Length (optional)', shown.min)}</div>
    <p class="muted" style="margin:-4px 2px 12px">Not measured per side? Enter only the total.</p>
    ${F.note(entry?.note)}${F.foot(entry)}`, entry, (fd) => {
    const start = needTime(fd.start);
    const data = { ...d };
    delete data.left; delete data.right; delete data.amount;
    // an amount that wasn't retyped keeps its exact value (the field shows it rounded)
    const put = (k) => { if (fd[k] != null && fd[k] !== '') data[k] = d[k] != null && fd[k] === shown[k] ? d[k] : volIn(fd[k]); };
    if (fd.left || fd.right) { put('left'); put('right'); } else put('amount');
    if (!pumpedMl(data)) throw bad('left', 'Enter an amount');
    return { type: 'pumping', start, end: start + minIn(fd.min, shown.min, entry ? entry.end - entry.start : 0, 'min'), data, note: fd.note };
  });
  // with an amount for a side, the total is worked out
  const el = $('#sheet'), [left, right, total] = ['left', 'right', 'amount'].map((n) => $(`[name="${n}"]`, el));
  const upd = () => {
    const sides = left.value !== '' || right.value !== '';
    if (sides) total.value = round1((+left.value || 0) + (+right.value || 0)); else if (total.readOnly) total.value = '';
    total.readOnly = sides;
  };
  [left, right].forEach((i) => i.addEventListener('input', upd));
  upd();
}

// Settings, Edit baby: what this child's Home offers
const featureRows = (b) => `<div class="features" role="group" aria-label="Buttons on Home"><div class="features-ttl" aria-hidden="true">Buttons on Home</div><div class="card">
    ${[['nursing', 'Nursing', 'Timer and past feeds, left and right'], ['pumping', 'Pumping', 'Amounts per side']].map(([k, l, s]) => `<label class="settings-row"><span>${l}<div class="muted">${s}</div></span>
      <input type="checkbox" class="switch" role="switch" name="${k}" ${featureOn(k, b) ? 'checked' : ''}></label>`).join('')}</div>
    <p class="muted" style="margin:6px 2px 0">Off only hides the button. What was logged stays in History and still counts.</p></div>`;
// Saves the switches that were changed. `fd` is the form: a switch that is off is not in it.
async function saveFeatures(id, b, fd) {
  const change = Object.fromEntries(['nursing', 'pumping'].filter((k) => k in fd !== featureOn(k, b)).map((k) => [k, k in fd]));
  if (Object.keys(change).length) await api('PUT', `schedule/${id}`, change);
}
