// Time picker for the log forms. The phone's built-in date-and-time picker
// can't be resized, so time fields open this one instead: large scroll wheels
// for the time, and a compact row of day buttons in place of a full calendar
// ("Other date" still opens the built-in calendar for anything older).
//
// A time field is <div data-when> holding a hidden <input> (the value, in the
// same format as datetime-local, so forms read it unchanged) and a button.

const ROW = 44; // wheel row height, px
const H12 = (() => {
  try { return /h1[12]/.test(new Intl.DateTimeFormat([], { hour: 'numeric' }).resolvedOptions().hourCycle); } catch { return true; }
})();

function whenLabel(ms) {
  if (!ms) return 'Set time';
  const t = startOfDay(Date.now());
  const day = ms >= t && ms < addDays(t, 1) ? 'Today' : ms >= addDays(t, -1) && ms < t ? 'Yesterday'
    : new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return `<span class="wd">${day}</span><span class="wsep"> · </span><span class="wt">${fmtTime(ms)}</span>`;
}

const wheel = (key, items, sel) => `<div class="wheel" data-wheel="${key}">
  ${items.map(([v, l]) => `<div class="wheel-i" data-v="${v}"${v === sel ? ' aria-selected="true"' : ''}>${l}</div>`).join('')}</div>`;

function openTimePicker(field) {
  const input = $('input', field), btn = $('.when-btn', field);
  const label = $(':scope > span', field)?.textContent || 'Time';
  let cur = fromInput(input.value) ?? Date.now();
  const today = startOfDay(Date.now());

  const hourItems = H12 ? Array.from({ length: 12 }, (_, i) => [i + 1, String(i + 1)]) : Array.from({ length: 24 }, (_, i) => [i, pad(i)]);
  const minItems = Array.from({ length: 60 }, (_, i) => [i, pad(i)]);
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, -i));
  const dayName = (d, i) => (i === 0 ? 'Today' : i === 1 ? 'Yesterday' : `${new Date(d).toLocaleDateString([], { weekday: 'short' })} ${new Date(d).getDate()}`);

  const wrap = $('#dialogWrap'), box = $('#dialog'), backdrop = $('.sheet-backdrop', wrap);
  // The picker uses the same dialog box as other dialogs. If the time field is
  // inside one (retyping a scanned entry), set that dialog's content aside and
  // put it back afterwards; otherwise close whatever dialog was open.
  const under = !wrap.hidden && box.contains(field)
    ? { nodes: [...box.childNodes], done: dialogDone, backdrop: backdrop.onclick } : null;
  if (under) under.nodes.forEach((n) => n.remove()); else dialogDone?.(false);
  box.innerHTML = `<h3>${esc(label)}</h3>
    <div class="tp-days chips">
      ${days.map((d, i) => `<button type="button" class="chip" data-day="${d}">${dayName(d, i)}</button>`).join('')}
      <label class="chip tp-other"><span>Other date</span><input type="date" max="${toInput(today).slice(0, 10)}"></label>
    </div>
    <div class="tp-wheels">
      ${wheel('h', hourItems)}<div class="tp-colon">:</div>${wheel('m', minItems)}
      ${H12 ? wheel('ap', [[0, 'AM'], [1, 'PM']]) : ''}
      <div class="tp-band" aria-hidden="true"></div>
    </div>
    <div class="hint tp-warn" hidden>That's in the future.</div>
    <div class="sheet-foot"><button type="button" class="btn" data-now>Now</button><button type="button" class="btn primary" data-done>Done</button></div>`;
  wrap.hidden = false;
  dialogDone = () => {
    if (under) { box.replaceChildren(...under.nodes); dialogDone = under.done; backdrop.onclick = under.backdrop; }
    else { wrap.hidden = true; dialogDone = null; }
  };
  backdrop.onclick = () => dialogDone();

  const wheels = Object.fromEntries($$('[data-wheel]', box).map((w) => [w.dataset.wheel, w]));
  const parts = () => { const d = new Date(cur); const h = d.getHours(); return { h: H12 ? (h % 12 || 12) : h, m: d.getMinutes(), ap: h >= 12 ? 1 : 0 }; };
  const idxOf = (w, v) => $$('.wheel-i', w).findIndex((el) => +el.dataset.v === v);

  // Show `cur`: wheel positions, selected day, warning.
  const show = (smooth) => {
    const p = parts();
    for (const [k, w] of Object.entries(wheels)) {
      const i = idxOf(w, p[k]);
      $$('.wheel-i', w).forEach((el, j) => el.classList.toggle('on', j === i));
      w.scrollTo({ top: i * ROW, behavior: smooth ? 'smooth' : 'instant' });
    }
    paint();
  };
  const paint = () => {
    if (!$('.tp-other', box)) return; // closed (a wheel can still be settling)
    const d0 = startOfDay(cur);
    $$('[data-day]', box).forEach((b) => b.classList.toggle('on', +b.dataset.day === d0));
    $('.tp-other', box).classList.toggle('on', d0 < days[6]);
    $('.tp-other span', box).textContent = d0 < days[6] ? new Date(cur).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : 'Other date';
    $('.tp-warn', box).hidden = cur <= Date.now() + MIN;
  };
  // Read the wheels back into `cur` (keeping its day).
  const read = () => {
    if (!$('.tp-other', box)) return;
    const v = (k) => { const w = wheels[k]; const items = $$('.wheel-i', w); const i = Math.max(0, Math.min(items.length - 1, Math.round(w.scrollTop / ROW))); items.forEach((el, j) => el.classList.toggle('on', j === i)); return +items[i].dataset.v; };
    let h = v('h');
    if (H12) h = (h % 12) + (v('ap') ? 12 : 0);
    const d = new Date(cur); d.setHours(h, v('m'), 0, 0); cur = d.getTime();
    paint();
  };
  for (const w of Object.values(wheels)) {
    let t;
    w.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(read, 90); }, { passive: true });
    // tap a row to move it to the middle
    w.addEventListener('click', (e) => { const it = e.target.closest('.wheel-i'); if (it) w.scrollTo({ top: idxOf(w, +it.dataset.v) * ROW, behavior: 'smooth' }); });
  }
  const setDay = (d0) => { const d = new Date(cur), n = new Date(d0); d.setFullYear(n.getFullYear(), n.getMonth(), n.getDate()); cur = d.getTime(); paint(); };
  $$('[data-day]', box).forEach((b) => (b.onclick = () => setDay(+b.dataset.day)));
  $('.tp-other input', box).onchange = (e) => { if (e.target.value) setDay(new Date(e.target.value + 'T00:00').getTime()); };
  $('[data-now]', box).onclick = () => { cur = Date.now(); show(true); };
  $('[data-done]', box).onclick = () => {
    read();
    input.value = toInput(cur);
    btn.innerHTML = whenLabel(cur);
    dialogDone(); // first, so a dialog underneath is back in place when it hears the change
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  requestAnimationFrame(() => show(false));
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-when] .when-btn');
  if (b) openTimePicker(b.closest('[data-when]'));
});
