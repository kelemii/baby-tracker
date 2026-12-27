'use strict';
/* Medicine timing: when each medicine was last given, and an optional "no sooner
   than every X hours" that someone in the family typed in. The app never suggests
   a number, never says a dose is due, and only warns: what is logged stays up to
   the person. The limit is kept per child and medicine, in the child's settings
   under "med:<name>" as { hours, remind }. Uses helpers from app.js. */

// "Vitamin  D" and "vitamin d" are the same medicine. The same rule is in
// server.py (med_key) and LocalAPI.swift (medKey).
const medKey = (name) => String(name ?? '').normalize('NFC').trim().split(/\s+/).join(' ').toLowerCase();
function medLimit(key, b = baby()) {
  const v = ownKey(b?.settings, `med:${key}`) ? b.settings[`med:${key}`] : null;
  return v && typeof v === 'object' && v.hours > 0 && v.hours <= 336 ? { hours: +v.hours, remind: v.remind === true } : null;
}
const limitText = (hours) => hm(Math.round(hours * 60));
// who may change a limit: whoever may change the plan
const canSetLimit = (b = baby()) => !!b && !b.readonly && !b.addonly;
// "2:10 PM", with the day when it isn't today
const whenGiven = (ms) => `${ms >= startOfDay(Date.now()) && ms < addDays(startOfDay(Date.now()), 1) ? '' : `${new Date(ms).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}, `}${fmtTime(ms)}`;

// How far this screen can be trusted to know about doses others logged.
function syncAge() {
  if (S.local) {
    if (!S.cloud || /^Sign/.test(S.sync || '')) return { old: true, text: 'iCloud is off on this iPhone: only doses logged here are shown.' };
    if (!S.syncedAt) return { old: true, text: 'This iPhone has not heard from iCloud yet: doses logged on other phones may be missing.' };
    const old = Date.now() - S.syncedAt > 30 * MIN;
    return { old, text: `This iPhone last synced ${ago(S.syncedAt)} (${whenGiven(S.syncedAt)}).${old ? ' Doses logged on other phones since then may be missing.' : ''}` };
  }
  if ($('#sync').classList.contains('err')) return { old: true, text: `Not connected.${S.okAt ? ` Last updated at ${fmtTime(S.okAt)}.` : ''} Newer doses may be missing.` };
  return { old: false, text: S.okAt ? `Up to date at ${fmtTime(S.okAt)}.` : '' };
}
const syncLine = () => { const s = syncAge(); return s.text ? `<p class="med-sync ${s.old ? 'old' : 'muted'}">${esc(s.text)}</p>` : ''; };

// what a limit says about a dose given at `start`, looked at now
function limitLine(start, hours) {
  const until = start + hours * HOUR, early = Date.now() < until;
  return { early, text: early ? `Your ${limitText(hours)} limit: until ${whenGiven(until)}` : `Your ${limitText(hours)} limit passed at ${whenGiven(until)}` };
}

// Home: what was given in the last day, or is still within its limit
function medicineCard() {
  const shown = S.medicines.filter((m) => { const l = medLimit(m.key); return Date.now() - m.start < Math.max(DAY, (l?.hours || 0) * HOUR); });
  if (!shown.length) return '';
  return `<h2>Medicine</h2><div class="card list-card med-card">${shown.map((m) => {
    const l = medLimit(m.key), line = l && limitLine(m.start, l.hours);
    return `<button type="button" class="row med-row" data-t="medicine" data-med="${esc(m.key)}"><span class="ic" aria-hidden="true">💊</span>
      <span class="main"><span class="ttl">${esc(m.name)}</span><span class="det">${['last given ' + ago(m.start), m.dose].filter(Boolean).map(esc).join(' · ')}</span>
      ${line ? `<span class="med-limit ${line.early ? 'early' : ''}">${esc(line.text)}</span>` : ''}</span>
      <span class="when">${esc(whenGiven(m.start))}${m.created_by ? `<br><small>${esc(m.created_by)}</small>` : ''}</span></button>`;
  }).join('')}${syncLine()}</div>`;
}

// The logged dose of this medicine nearest to `start` that is less than `hours` away
// (before or after it: a dose can be added late). Asks the log, not what the page holds.
async function doseTooNear(key, start, hours, self) {
  const span = hours * HOUR;
  const near = (await entries(Math.round(start - span), Math.round(start + span), 'medicine'))
    .filter((e) => e.id !== self && medKey(e.data?.name) === key && Math.abs(e.start - start) < span);
  return near.sort((a, b) => Math.abs(a.start - start) - Math.abs(b.start - start))[0] || null;
}
function tooNearText(name, dose, start, hours) {
  const extra = [dose.data?.dose, dose.created_by && `by ${dose.created_by}`].filter(Boolean).join(', ');
  const gap = Math.abs(start - dose.start), apart = gap < MIN ? 'less than a minute' : fmtDur(gap);
  return `${name} is already logged at ${whenGiven(dose.start)}${extra ? ` (${extra})` : ''}, ${apart} ${dose.start <= start ? 'before' : 'after'} this one. That is sooner than the ${limitText(hours)} you set. Log it anyway?`;
}

function medicineSheet(entry, name = '') {
  const importing = !!draft, d = entry?.data || {}, b = baby();
  const recent = entry ? [] : S.medicines.slice(0, 8);
  const limits = !importing && canSetLimit(b);
  formSheet(`${title('medicine', entry ? 'Edit medicine' : 'Medicine')}
    ${recent.length ? `<div class="quick" role="group" aria-label="Recent medicines">${recent.map((m) => `<button type="button" class="chip" data-medpick="${esc(m.key)}" aria-pressed="false">${esc(m.name)}</button>`).join('')}</div>` : ''}
    ${F.text('name', 'Medicine', d.name ?? name, 'e.g. Vitamin D', true)}
    ${entry ? '' : '<div class="med-info" id="medInfo" aria-live="polite"></div>'}
    ${F.text('dose', 'Dose', d.dose, 'e.g. 1 drop')}
    ${F.time('start', 'Time', entry?.start ?? Date.now())}
    ${limits ? `<div class="med-set">${F.num('hours', 'No sooner than every (optional)', '', 'hours')}
      <p class="muted">Your own limit for this medicine, from its label or your doctor. Naplet doesn't suggest one; it only warns when a dose is logged sooner.</p>
      <label class="settings-row" id="medRemind"><span>Remind when that time has passed<div class="muted">On iPhones with the medicine reminder on (Settings, Reminders)</div></span>
      <input type="checkbox" class="switch" role="switch" name="remind"></label></div>` : ''}
    ${F.note(entry?.note)}${F.foot(entry)}`, entry, async (fd) => {
    const start = needTime(fd.start), key = medKey(fd.name);
    if (!key) throw bad('name', 'Enter the medicine name');
    // as it is now: another phone may have set one while this form was open
    const old = importing ? null : medLimit(key, S.babies.find((x) => x.id === b.id) || b);
    let limit = old;
    if (limits && typed) {
      const n = +fd.hours;
      if (fd.hours && !(n >= 0.25 && n <= 336)) throw bad('hours', 'Enter hours, from 0.25 up to 336 (14 days)');
      limit = fd.hours ? { hours: n, remind: 'remind' in fd } : null;
    }
    const moved = !entry || start !== entry.start || key !== medKey(d.name);
    if (limit && moved && !importing) {
      const near = await doseTooNear(key, start, limit.hours, entry?.id);
      if (near && !(await confirmSheet(tooNearText(fd.name.trim(), near, start, limit.hours), { ok: 'Log it', cancel: 'Go back' }))) return null;
    }
    // before the entry: if this fails nothing is logged, and trying again can't log it twice
    if (limits && JSON.stringify(limit) !== JSON.stringify(old)) b.settings = await api('PUT', `schedule/${b.id}`, { [`med:${key}`]: limit });
    if (limit?.remind && !old?.remind) askNotify();
    return { type: 'medicine', start, end: start, data: { ...d, name: fd.name.trim(), dose: fd.dose }, note: fd.note };
  });
  const el = $('#sheet'), field = (n) => $(`[name="${n}"]`, el);
  let typed = false, forKey = null;
  // the limit belongs to the medicine named: another name shows that one's (a figure just typed stays, for a new name)
  const showLimit = (picked) => {
    const key = medKey(field('name').value);
    if (!limits || (key === forKey && !picked)) return;
    forKey = key;
    const l = medLimit(key, b);
    if (l || !typed || picked) { field('hours').value = l ? l.hours : ''; field('remind').checked = !!l?.remind; typed = false; }
  };
  const upd = (picked = false) => {
    showLimit(picked === true);
    if (limits) $('#medRemind', el).hidden = !(+field('hours').value > 0);
    const key = medKey(field('name').value), m = S.medicines.find((x) => x.key === key), info = $('#medInfo', el);
    $$('[data-medpick]', el).forEach((c) => { const on = c.dataset.medpick === key; c.classList.toggle('sel', on); c.setAttribute('aria-pressed', on); });
    if (!info) return;
    const hours = limits ? +field('hours').value : medLimit(key, b)?.hours, start = fromInput(field('start').value);
    let html = '';
    if (m) {
      html = `<b>Last given ${esc(ago(m.start))}</b><br>${esc([whenGiven(m.start), m.dose, m.created_by && `by ${m.created_by}`].filter(Boolean).join(' · '))}`;
      if (hours > 0) {
        const line = limitLine(m.start, hours), soon = start >= m.start && start < m.start + hours * HOUR;
        html += `<br><span class="med-limit ${soon ? 'early' : ''}">${soon ? 'Sooner than your limit. ' : ''}${esc(line.text)}</span>`;
      }
    } else if (key) html = 'No dose with this name in the last 30 days.';
    if (key) html += syncLine();
    if (info.dataset.html !== html) { info.dataset.html = html; info.innerHTML = html; }
    info.hidden = !html;
  };
  $('form', el).addEventListener('input', (ev) => { if (['hours', 'remind'].includes(ev.target.name)) typed = true; upd(); });
  $('form', el).addEventListener('change', () => upd());
  $$('[data-medpick]', el).forEach((c) => (c.onclick = () => {
    field('name').value = S.medicines.find((m) => m.key === c.dataset.medpick)?.name || '';
    upd(true);
  }));
  upd();
}
