// Time picker for the log forms. The phone's built-in date-and-time picker
// can't be resized, so time fields open this one instead: large scroll wheels
// for the time, and a compact row of day buttons in place of a full calendar
// ("Other date" still opens the built-in calendar for anything older).
//
// A time field is <div data-when> holding a hidden <input> (the value, in the
// same format as datetime-local, so forms read it unchanged) and a button.
//
// To VoiceOver and a keyboard each wheel is one slider ("Hour, 9"): swipe up or
// down, or the arrow keys, change it. WebKit turns VoiceOver's swipes on a
// slider into arrow-key presses, so one key handler serves both. The rows of
// numbers inside are hidden from screen readers; they repeat hundreds of times.

const ROW = 44; // wheel row height, px
const GLIDE = 450; // ms a flicked wheel takes to lose most of its speed, much as a list on iPhone does
const SNAP = 120; // the same for the last half row, and for a move without a flick
const FASTEST = 10 / ROW; // rows per ms: about 100 rows for one flick
const calm = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches; // no gliding then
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

// Hour and minute wheels go round (59 is followed by 00): their numbers are
// written three times, and the strip is drawn so that the chosen one is always
// in the middle copy. `now` is the value it opens on; `big` is how far Page Up
// and Page Down go.
const wheel = (key, name, items, loop, now, big) => `<div class="wheel" data-wheel="${key}" data-n="${items.length}" data-loop="${loop ? 1 : ''}" data-big="${big}"
  role="slider" tabindex="0" aria-label="${name}" aria-orientation="vertical" aria-valuemin="${items[0][0]}" aria-valuemax="${items[items.length - 1][0]}"
  aria-valuenow="${now}" aria-valuetext="${items.find(([v]) => v === now)?.[2] ?? now}">
  <div class="wheel-strip">${Array(loop ? 3 : 1).fill(
    items.map(([v, l, say]) => `<div class="wheel-i" data-v="${v}" data-say="${say ?? l}" aria-hidden="true">${l}</div>`).join('')).join('')}</div></div>`;

// Makes one wheel turn. The wheel is moved here, by the finger and then by its
// own speed, and not by the browser's scrolling. A wheel that scrolls has to be
// put onto a row by a script once it stops, and that correction could arrive
// while a second swipe was already under way and pull the wheel from under the
// finger. Here a finger always takes the wheel over from wherever it is.
//
// `pos` is the place in rows: a whole number is a row in the middle. On a wheel
// that goes round it has no ends and is drawn modulo the number of values.
// `onRest` is called when the wheel has stopped on a row after being moved by
// hand or by a key.
function spinWheel(w, onRest) {
  const n = +w.dataset.n, loop = !!w.dataset.loop, base = loop ? n : 0;
  const strip = $('.wheel-strip', w), rows = $$('.wheel-i', w);
  const mod = (a) => ((a % n) + n) % n;
  const clamp = (a) => (loop ? a : Math.max(0, Math.min(n - 1, a)));
  const index = (p) => (loop ? mod(Math.round(p)) : clamp(Math.round(p)));
  let pos = 0, raf = 0, aim = null; // aim: { to, tau, quiet } while it glides
  const draw = () => {
    const i = index(pos), row = rows[base + i];
    strip.style.transform = `translate3d(0, ${-(loop ? base + i + pos - Math.round(pos) : pos) * ROW}px, 0)`;
    if (row.classList.contains('on')) return;
    $('.wheel-i.on', w)?.classList.remove('on'); row.classList.add('on');
    w.setAttribute('aria-valuenow', row.dataset.v); w.setAttribute('aria-valuetext', row.dataset.say);
  };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; aim = null; };
  const land = (to) => { stop(); pos = loop ? mod(to) : clamp(to); draw(); };
  // Glide to row `to`, losing speed all the way; the last half row goes quicker,
  // as a wheel drops into its notch.
  const glide = (to, tau, quiet) => {
    stop();
    if (tau <= SNAP && calm()) { land(to); if (!quiet) onRest(); return; }
    aim = { to, tau, quiet };
    let last = performance.now();
    const step = (now) => {
      if (!w.isConnected) return stop(); // the picker was closed
      const left = aim.to - pos, dt = Math.min(64, now - last);
      last = now;
      pos = aim.to - left * Math.exp(-dt / (Math.abs(left) <= 0.5 ? Math.min(aim.tau, SNAP) : aim.tau));
      if (Math.abs(aim.to - pos) * ROW < 0.5) { land(to); if (!quiet) onRest(); return; }
      draw();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  };

  let drag = null; // the finger on the wheel
  w.addEventListener('pointerdown', (e) => {
    if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    // what it was doing when caught: still turning, and how fast (rows per ms)
    const turning = !!aim && Math.abs(aim.to - pos) > 0.5, speed = aim ? (aim.to - pos) / aim.tau : 0;
    stop();
    drag = { id: e.pointerId, y0: e.clientY, p0: pos, moved: false, turning, speed, track: [] };
    try { w.setPointerCapture(e.pointerId); } catch { /* an older browser: the moves still arrive while on the wheel */ }
  });
  w.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.abs(e.clientY - drag.y0) < 4) return; // a tap may wobble
      drag.moved = true; drag.y0 = e.clientY; // follow the finger from here, without a jump
    }
    drag.track.push([e.timeStamp, e.clientY]);
    while (drag.track.length > 2 && e.timeStamp - drag.track[0][0] > 100) drag.track.shift(); // the last ~100 ms
    const p = drag.p0 - (e.clientY - drag.y0) / ROW, c = clamp(p);
    pos = c + (p - c) * 0.3; // past the first or last value it drags stiffly
    draw();
  });
  const lift = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    try { w.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    if (!d.moved) {
      // A tap. On a turning wheel it only stops it; on a still one it brings the tapped row to the middle.
      const r = w.getBoundingClientRect();
      const by = d.turning || e.type === 'pointercancel' ? 0 : Math.round((e.clientY - r.top - r.height / 2) / ROW);
      return glide(clamp(Math.round(pos) + by), SNAP);
    }
    // the speed of the end of the gesture, in rows per ms; none if the finger rested before lifting
    const [t1, y1] = d.track[0], [t2, y2] = d.track[d.track.length - 1];
    let v = e.type === 'pointercancel' || t2 === t1 || e.timeStamp - t2 > 80 ? 0 : (y1 - y2) / (t2 - t1) / ROW;
    if (Math.abs(v) * ROW < 0.25) v = 0; // placed, not flicked
    else if (d.turning && d.speed * v > 0) v += d.speed; // a second flick the same way adds to the first
    v = Math.max(-FASTEST, Math.min(FASTEST, v));
    const to = clamp(Math.round(pos + v * GLIDE));
    glide(to, v ? Math.max(SNAP, Math.min(GLIDE, Math.abs(to - pos) / Math.abs(v))) : SNAP);
  };
  w.addEventListener('pointerup', lift);
  w.addEventListener('pointercancel', lift);
  // the sheet underneath must not scroll or be dragged shut by a finger on a wheel
  w.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  // a mouse wheel or trackpad turns it too, and it drops onto a row when that stops
  let wt;
  w.addEventListener('wheel', (e) => {
    if (e.ctrlKey || drag) return;
    e.preventDefault();
    stop();
    const p = pos + (e.deltaMode === 1 ? e.deltaY : e.deltaY / ROW);
    pos = loop ? p : Math.max(-0.4, Math.min(n - 0.6, p));
    draw();
    clearTimeout(wt);
    wt = setTimeout(() => { if (!drag && !aim) glide(clamp(Math.round(pos)), SNAP); }, 120);
  }, { passive: false });
  // Arrow keys (and VoiceOver's swipe up and down) step the value; Home and End
  // go to the first and last; Page Up and Page Down take bigger steps. The
  // wheel jumps there at once, so what is read out is already the new time.
  w.addEventListener('keydown', (e) => {
    const big = +w.dataset.big, v = index(aim ? aim.to : pos);
    const to = { ArrowUp: v + 1, ArrowRight: v + 1, ArrowDown: v - 1, ArrowLeft: v - 1, PageUp: v + big, PageDown: v - big, Home: 0, End: n - 1 }[e.key];
    if (to == null || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    land(to); // hours and minutes go round (59 is followed by 0); AM and PM stop at the ends
    onRest();
  });
  return {
    // the chosen value: where the wheel is, or where it is gliding to
    value: () => +rows[base + index(aim ? aim.to : pos)].dataset.v,
    // show value `v`, at once or (smooth) by the shorter way round
    show: (v, smooth) => {
      const i = rows.slice(0, n).findIndex((el) => +el.dataset.v === v);
      if (!smooth || calm()) return land(i);
      const from = Math.round(pos), by = i - index(from);
      glide(from + (loop ? mod(by + (n >> 1)) - (n >> 1) : by), SNAP, true);
    },
  };
}

function openTimePicker(field) {
  const input = $('input', field), btn = $('.when-btn', field);
  const label = $(':scope > span', field)?.textContent || 'Time';
  let cur = fromInput(input.value) ?? Date.now();
  const today = startOfDay(Date.now());

  // [value, as shown, as read out]
  const hourItems = H12 ? Array.from({ length: 12 }, (_, i) => [i + 1, String(i + 1)]) : Array.from({ length: 24 }, (_, i) => [i, pad(i), String(i)]);
  const minItems = Array.from({ length: 60 }, (_, i) => [i, pad(i), String(i)]);
  const p0 = new Date(cur), h0 = p0.getHours();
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
      ${days.map((d, i) => `<button type="button" class="chip" data-day="${d}" aria-pressed="false">${dayName(d, i)}</button>`).join('')}
      <label class="chip tp-other"><span>Other date</span><input type="date" aria-label="Other date" max="${toInput(today).slice(0, 10)}"></label>
    </div>
    <div class="tp-wheels" role="group" aria-label="Time">
      ${wheel('h', 'Hour', hourItems, true, H12 ? (h0 % 12 || 12) : h0, 3)}<div class="tp-colon" aria-hidden="true">:</div>${wheel('m', 'Minute', minItems, true, p0.getMinutes(), 10)}
      ${H12 ? wheel('ap', 'AM or PM', [[0, 'AM'], [1, 'PM']], false, h0 >= 12 ? 1 : 0, 1) : ''}
      <div class="tp-band" aria-hidden="true"></div>
    </div>
    <div class="hint tp-warn" aria-hidden="true" hidden>That's in the future.</div>
    <div class="sr" role="status" data-warn></div>
    <span class="sr" id="tpSum"></span>
    <div class="sheet-foot"><button type="button" class="btn" data-now>Now</button><button type="button" class="btn primary" data-done aria-describedby="tpSum">Done</button></div>`;
  wrap.hidden = false;
  dialogDone = () => {
    if (under) { box.replaceChildren(...under.nodes); dialogDone = under.done; backdrop.onclick = under.backdrop; }
    else { wrap.hidden = true; dialogDone = null; }
  };
  backdrop.onclick = () => dialogDone();

  const wheels = Object.fromEntries($$('[data-wheel]', box).map((w) => [w.dataset.wheel, spinWheel(w, () => read())]));
  const parts = () => { const d = new Date(cur); const h = d.getHours(); return { h: H12 ? (h % 12 || 12) : h, m: d.getMinutes(), ap: h >= 12 ? 1 : 0 }; };

  // Show `cur`: wheel positions, selected day, warning.
  const show = (smooth) => {
    const p = parts();
    for (const [k, w] of Object.entries(wheels)) w.show(p[k], smooth);
    paint();
  };
  const paint = () => {
    const d0 = startOfDay(cur);
    $$('[data-day]', box).forEach((b) => b.setAttribute('aria-pressed', b.classList.toggle('on', +b.dataset.day === d0)));
    $('.tp-other', box).classList.toggle('on', d0 < days[6]);
    $('.tp-other span', box).textContent = d0 < days[6] ? new Date(cur).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : 'Other date';
    const late = cur > Date.now() + MIN, warn = $('[data-warn]', box);
    $('.tp-warn', box).hidden = !late;
    // the warning is read out when it appears: from an element that is always there, as say() does
    if (warn.textContent !== (late ? "That's in the future." : '')) warn.textContent = late ? "That's in the future." : '';
    // the whole choice in words, read with the Done button
    const sum = `${dayLabel(d0)}, ${fmtTime(cur)}`;
    if ($('#tpSum', box).textContent !== sum) $('#tpSum', box).textContent = sum;
  };
  // Read the wheels back into `cur` (keeping its day).
  const read = () => {
    if (!$('.tp-other', box)) return; // closed (a wheel can still be settling)
    let h = wheels.h.value();
    if (H12) h = (h % 12) + (wheels.ap.value() ? 12 : 0);
    const d = new Date(cur); d.setHours(h, wheels.m.value(), 0, 0); cur = d.getTime();
    paint();
  };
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
  show(false);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-when] .when-btn');
  if (b) openTimePicker(b.closest('[data-when]'));
});
