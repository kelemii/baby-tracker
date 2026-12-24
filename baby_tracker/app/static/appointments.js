'use strict';
/* Appointments: a list of future (and past) appointments per baby, with the next
   one shown on the Home screen. Uses helpers from app.js. */

const APPT_KINDS = ['Checkup', 'Vaccines', 'Sick visit', 'Specialist', 'Dentist', 'Hearing / vision'];

function apptWhen(ms) {
  return `${new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtTime(ms)}`;
}
function apptRel(ms) {
  const now = Date.now();
  if (ms <= now) return now - ms < HOUR ? 'now' : 'past';
  const days = Math.round((startOfDay(ms) - startOfDay(now)) / DAY);
  if (days === 0) return `today, in ${fmtDur(ms - now)}`;
  if (days === 1) return 'tomorrow';
  if (days < 14) return `in ${days} days`;
  if (days < 60) return `in ${Math.round(days / 7)} weeks`;
  return `in ${Math.round(days / 30)} months`;
}
const nextAppt = () => (S.appointments || []).find((a) => a.start >= Date.now() - HOUR);

function nextApptCard() {
  const a = nextAppt();
  if (!a) return '';
  const soon = a.start - Date.now() < 2 * DAY;
  return `<h2>Next appointment</h2>
    <button class="card appt-card ${soon ? 'soon' : ''}" data-appts>
      <span class="ic" aria-hidden="true">🩺</span>
      <span class="main"><span class="ttl">${esc(a.title)}</span>
        <span class="det">${apptWhen(a.start)}${a.location ? ` · ${esc(a.location)}` : ''}</span></span>
      <span class="when">${apptRel(a.start)}</span></button>`;
}

async function apptListSheet() {
  openSheet(`<h3><span>${emo('🩺')} Appointments</span></h3><div class="empty">Loading…</div>`);
  let list;
  try { list = await api('GET', `appointments?baby_id=${S.babyId}`); }
  catch (err) { toast(err.message); return closeSheet(); }
  const cut = Date.now() - HOUR;
  const upcoming = list.filter((a) => a.start >= cut);
  const past = list.filter((a) => a.start < cut).reverse();
  const rowHtml = (a) => `<button class="row" data-appt="${a.id}">
      <span class="ic" aria-hidden="true">🩺</span>
      <span class="main"><div class="ttl">${esc(a.title)}</div><div class="det">${esc([a.location, a.notes].filter(Boolean).join(' · '))}</div></span>
      <span class="when">${new Date(a.start).toLocaleDateString([], { month: 'short', day: 'numeric', year: a.start < cut ? 'numeric' : undefined })}<br>${fmtTime(a.start)}${a.start >= cut ? `<br><small>${apptRel(a.start)}</small>` : ''}</span></button>`;
  openSheet(`<h3><span>${emo('🩺')} Appointments</span></h3>
    <button class="btn primary block" id="apptAdd">+ Add appointment</button>
    <button type="button" class="btn block" id="apptDoc">Summary for the doctor</button>
    <h2>Upcoming</h2>
    <div class="card list-card">${upcoming.map(rowHtml).join('') || '<div class="empty">Nothing scheduled.</div>'}</div>
    ${past.length ? `<h2>Past</h2><div class="card list-card past-list">${past.slice(0, 20).map(rowHtml).join('')}</div>` : ''}
    <div class="sheet-foot"><button class="btn block" data-close>Close</button></div>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#apptAdd', el).onclick = () => apptSheet();
    $('#apptDoc', el).onclick = () => doctorSheet();
    $$('[data-appt]', el).forEach((b) => (b.onclick = () => apptSheet(list.find((a) => a.id === +b.dataset.appt))));
  });
}

function apptSheet(a) {
  // default for a new one: tomorrow at 9:00
  const def = new Date(); def.setDate(def.getDate() + 1); def.setHours(9, 0, 0, 0);
  openSheet(`<form novalidate><h3><span>${emo('🩺')} ${a ? 'Edit appointment' : 'New appointment'}</span></h3>
    ${F.text('title', 'What', a?.title, 'e.g. 4-month checkup', true)}
    <div class="quick" role="group" aria-label="Kinds of appointment">${APPT_KINDS.map((k) => `<button type="button" class="chip" data-kind="${esc(k)}">${esc(k)}</button>`).join('')}</div>
    <label class="field"><span>Date and time</span><input type="datetime-local" name="start" aria-required="true" value="${toInput(a?.start ?? def.getTime())}"></label>
    ${F.text('location', 'Where / with whom', a?.location, 'e.g. Dr. Patel, Main St Pediatrics')}
    <label class="field"><span>Notes</span><textarea name="notes" placeholder="Questions to ask, things to bring…">${esc(a?.notes ?? '')}</textarea></label>
    <div class="sheet-foot">${a ? '<button type="button" class="btn danger" id="apptDel">Delete</button>' : '<button type="button" class="btn" id="apptBack">Cancel</button>'}<button class="btn primary">Save</button></div></form>`, (el) => {
    const form = $('form', el);
    $$('[data-kind]', el).forEach((c) => (c.onclick = () => { const t = $('input[name=title]', form); t.value = c.dataset.kind; t.focus(); }));
    if ($('#apptBack', el)) $('#apptBack', el).onclick = apptListSheet;
    if ($('#apptDel', el)) $('#apptDel', el).onclick = async () => {
      if (!(await confirmSheet(`Delete "${a.title}"?`, { ok: 'Delete', danger: true }))) return;
      try { await api('DELETE', `appointments/${a.id}`); await refresh(); apptListSheet(); toast('Appointment deleted'); }
      catch (err) { toast(err.message); }
    };
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      const fd = Object.fromEntries(new FormData(form));
      const start = fromInput(fd.start);
      if (!fd.title.trim()) return toast(flag(form.elements.namedItem('title'), 'Enter what the appointment is'));
      if (!start) return toast(flag(form.elements.namedItem('start'), 'Set the date and time'));
      const body = { baby_id: S.babyId, title: fd.title, start, location: fd.location, notes: fd.notes };
      if (form.dataset.busy) return; // a second tap would add it twice
      form.dataset.busy = '1';
      try {
        if (a) await api('PUT', `appointments/${a.id}`, body); else await api('POST', 'appointments', body);
        await refresh(); apptListSheet(); toast('Appointment saved');
      } catch (err) { toast(err.message); delete form.dataset.busy; }
    };
  });
}

document.addEventListener('click', (ev) => {
  if (ev.target.closest('[data-appts]')) apptListSheet();
  const one = ev.target.closest('[data-appt-open]');
  if (one) { const a = (S.appointments || []).find((x) => x.id === +one.dataset.apptOpen); if (a) apptSheet(a); }
});
