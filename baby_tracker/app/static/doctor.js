'use strict';
/* Doctor summary: what was logged between two days, as a page to print or to share as a
   PDF. It only counts and lists. It doesn't judge anything, and it says how many days an
   average is taken from, so days nobody logged don't look like days without a feed.
   Uses helpers from app.js, trends.js, nursing.js and records.js. */

const DOC_PARTS = {
  feeding: 'Feeding', diapers: 'Diapers', sleep: 'Sleep', growth: 'Growth', temps: 'Temperatures',
  medicines: 'Medicines', vaccines: 'Vaccines', milestones: 'Milestones', notes: 'Notes people wrote',
};
const DOC_MAX = 366; // days
// Notes can be private, so they are only in when someone asks for them, each time.
const docParts = () => {
  let off = [];
  try { off = JSON.parse(localStorage.getItem('docOff')) || []; } catch { /* nothing kept */ }
  return new Set(Object.keys(DOC_PARTS).filter((k) => k !== 'notes' && !(Array.isArray(off) && off.includes(k))));
};
const dayMs = (date) => new Date(`${date}T00:00:00`).getTime();
const dayCount = (from, to) => Math.round((dayMs(to) - dayMs(from)) / DAY) + 1; // both days counted
const shortDate = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });

// `opts`: what was chosen before, when coming back from the preview
async function doctorSheet(opts = {}) {
  const today = dayOf(Date.now()), back = (n) => dayOf(addDays(startOfDay(Date.now()), 1 - n));
  const parts = opts.parts || docParts(), forBaby = S.babyId;
  let { from = back(14), to = today, visit } = opts;
  if (visit === undefined) {
    openSheet(`<h3>${emo('🩺')} Doctor summary</h3><div class="empty">Loading…</div>`);
    const mark = $('#sheet').firstChild;
    // the last visit in the list of appointments; without it that choice is just not there
    const past = await api('GET', `appointments?baby_id=${S.babyId}`).then((l) => l.filter((a) => a.start < startOfDay(Date.now())), () => []);
    if (!mark.isConnected || $('#sheetWrap').hidden || S.babyId !== forBaby) return;
    visit = past.sort((a, b) => b.start - a.start)[0] || null;
    if (visit && dayCount(dayOf(visit.start), today) > DOC_MAX) visit = null;
  }
  const quick = [[back(7), '7 days'], [back(14), '14 days'], [back(30), '30 days'], visit && [dayOf(visit.start), `Since ${visit.title}, ${shortDate(visit.start)}`]].filter(Boolean);
  openSheet(`<form novalidate><h3>${emo('🩺')} Doctor summary</h3>
    <p class="muted" style="margin:-6px 0 14px">What was logged between two days, to print or share as a PDF.</p>
    <div class="quick" role="group" aria-label="Period">${quick.map(([f, l]) => `<button type="button" class="chip" data-from="${f}">${esc(l)}</button>`).join('')}</div>
    <div class="two"><label class="field"><span>From</span><input type="date" name="from" data-nodraft max="${today}" value="${esc(from)}"></label>
      <label class="field"><span>To</span><input type="date" name="to" data-nodraft max="${today}" value="${esc(to)}"></label></div>
    <div class="features" role="group" aria-label="What to include"><div class="features-ttl" aria-hidden="true">Include</div>
      <div class="doc-parts">${Object.entries(DOC_PARTS).map(([k, l]) => `<label class="doc-part"><input type="checkbox" name="${k}" data-nodraft ${parts.has(k) ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div></div>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Preview</button></div></form>`, (el) => {
    const form = $('form', el), f = form.elements;
    const mark = () => $$('[data-from]', el).forEach((c) => { const on = f.to.value === today && f.from.value === c.dataset.from; c.classList.toggle('sel', on); c.setAttribute('aria-pressed', on); });
    $$('[data-from]', el).forEach((c) => (c.onclick = () => { f.from.value = c.dataset.from; f.to.value = today; mark(); }));
    f.from.onchange = f.to.onchange = mark;
    mark();
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (form.dataset.busy) return;
      const btn = $('.primary', form);
      try {
        from = f.from.value; to = f.to.value;
        if (!isDate(from)) throw bad('from', 'Set the first day');
        if (!isDate(to)) throw bad('to', 'Set the last day');
        if (to > today) throw bad('to', 'The last day is in the future');
        if (from > to) throw bad('from', 'The first day is after the last day');
        if (dayCount(from, to) > DOC_MAX) throw bad('from', 'Choose a year at most');
        const chosen = new Set(Object.keys(DOC_PARTS).filter((k) => f[k].checked));
        if (!chosen.size) throw new Error('Choose something to include');
        localStorage.setItem('docOff', JSON.stringify(Object.keys(DOC_PARTS).filter((k) => !chosen.has(k))));
        form.dataset.busy = '1'; btn.disabled = true;
        const html = reportHtml(await reportData(from, to, chosen));
        if (form.isConnected && !$('#sheetWrap').hidden && S.babyId === forBaby) reportSheet(html, { from, to, parts: chosen, visit });
      } catch (err) { toast(err.message); } finally { delete form.dataset.busy; btn.disabled = false; }
    };
  });
}

// ---------------------------------------------------------------- the numbers
async function reportData(from, to, parts) {
  const start = dayMs(from), end = addDays(dayMs(to), 1), today = startOfDay(Date.now());
  // (a day earlier too: the first day's night began the evening before)
  const [list, growth, vaccines, milestones] = await Promise.all([
    entries(addDays(start, -1), end),
    parts.has('growth') ? entries(0, end, 'growth') : [],
    parts.has('vaccines') ? loadRecords('vaccine') : [],
    parts.has('milestones') ? loadRecords('milestone') : [],
  ]);
  // each day with only its own entries (a sleep is in every day it touches, and the one its night counts for), so that a
  // year doesn't go through the whole list once per day
  const byDay = new Map();
  for (const e of list) {
    const last = e.type === 'sleep' ? Math.min(Math.max(e.end ?? Date.now(), nightDay(e) ?? 0), end - 1) : e.start;
    for (let d = startOfDay(e.start); d <= Math.max(last, e.start); d = addDays(d, 1)) { if (!byDay.has(d)) byDay.set(d, []); byDay.get(d).push(e); }
  }
  const days = [];
  for (let d = start; d < end; d = addDays(d, 1)) days.push({ d, partial: d >= today, s: daySummary(byDay.get(d) || [], d, addDays(d, 1)) });
  const inside = list.filter((e) => e.start >= start).reverse(); // oldest first
  const dated = (l) => l.filter((e) => recordDate(e) >= from && recordDate(e) <= to).reverse();
  const before = growth.filter((e) => e.start < start)[0]; // to compare with
  return { from, to, parts, days, inside, before, growth: growth.filter((e) => e.start >= start).reverse(), vaccines: dated(vaccines), milestones: dated(milestones) };
}

// What makes a day count for a topic: something of it was logged that day.
const DOC_LOGGED = { feeding: (s) => s.feeds > 0, diapers: (s) => s.diapers > 0, sleep: (s) => s.sleepMs > 0 };
const meanOf = (days, topic, key) => {
  const on = days.filter((x) => DOC_LOGGED[topic](x.s));
  return on.length ? on.reduce((a, x) => a + x.s[key], 0) / on.length : null;
};

// ---------------------------------------------------------------- the page
const repTable = (label, head, rows, cls = '') => `<div class="r-scroll" role="group" aria-label="${label}" tabindex="0"><table class="${cls}"><thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
  <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
// pounds and ounces with the metric weight beside them, which is what most charts use
const weightBoth = (g) => (P().weight === 'kg' ? weight(g) : `${weight(g)} (${(g / 1000).toFixed(2)} kg)`);

function reportHtml(r) {
  const b = baby(), { parts, days, inside } = r, out = [];
  const has = (k) => parts.has(k), withNotes = has('notes');
  const full = days.filter((x) => !x.partial), all = days.length;
  const section = (t, html) => out.push(`<section><h5>${t}</h5>${html}</section>`);
  const none = '<p>Nothing logged in this period.</p>';
  const nursing = days.some((x) => x.s.nursingN), noteOf = (e) => (withNotes ? [esc(e.note || '')] : []), noteHead = withNotes ? ['Note'] : [];
  const longMeds = new Set(); // given too often to list each time
  const when = (e) => `${esc(shortDate(e.start))}, ${fmtTime(e.start)}`;

  // averages, each with the number of days it is taken from
  const topic = (key, title, lines, extra = '') => {
    if (!has(key)) return;
    const any = days.some((x) => DOC_LOGGED[key](x.s)), on = full.filter((x) => DOC_LOGGED[key](x.s));
    if (!any) return section(title, none);
    const m = (k) => meanOf(full, key, k);
    section(title, (on.length ? `<dl>${lines(m).filter(Boolean).map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
      <p class="r-small">Average per day over the ${on.length === 1 ? 'one complete day' : `${on.length} complete days`} with ${title.toLowerCase()} logged, of ${full.length}.</p>` : '<p>No complete day yet, so no average.</p>') + extra);
  };
  topic('feeding', 'Feeding', (m) => [
    ['Feeds', avgNum(m('feeds'))],
    m('bottleN') > 0 && ['Bottles', `${avgNum(m('bottleN'))}, ${vol(m('bottleMl'))} in all`],
    m('nursingN') > 0 && ['Nursing', `${avgNum(m('nursingN'))}, ${fmtDur(m('nursingMs'))} in all`],
    m('solids') > 0 && ['Solids', avgNum(m('solids'))],
  ]);
  const colors = {};
  inside.filter((e) => e.type === 'diaper' && e.data?.color).forEach((e) => { const c = String(e.data.color); colors[c] = (colors[c] || 0) + 1; });
  topic('diapers', 'Diapers', (m) => [['Changes', avgNum(m('diapers'))], ['Wet', avgNum(m('wet'))], ['Dirty', avgNum(m('dirty'))]],
    `<p class="r-small">A diaper that was both counts as wet and as dirty.${Object.keys(colors).length ? ` Stool colors noted: ${Object.entries(colors).map(([c, n]) => `${esc(c)} ${n}`).join(', ')}.` : ''}</p>`);
  topic('sleep', 'Sleep', (m) => [['Sleep in 24 hours', fmtDur(m('sleepMs'))], ['Longest stretch in the period', fmtDur(Math.max(...days.map((x) => x.s.longest)))]],
    '<p class="r-small">A night counts for the day it ends in, from bedtime on.</p>');

  // day by day; a long period week by week
  if (['feeding', 'diapers', 'sleep'].some((k) => has(k) && days.some((x) => DOC_LOGGED[k](x.s)))) {
    const weekly = all > 31, groups = [];
    if (weekly) for (let i = 0; i < full.length; i += 7) groups.push(full.slice(i, i + 7)); else days.forEach((x) => groups.push([x]));
    const n = (key, k, f = avgNum) => (g) => { const v = meanOf(g, key, k); return v == null ? '–' : f(v); };
    const cols = [
      ...(has('feeding') ? [['Feeds', n('feeding', 'feeds')], ['Bottles', n('feeding', 'bottleMl', (v) => vol(v) || '0')], nursing && ['Nursing', n('feeding', 'nursingMs', fmtDur)], ['Solids', n('feeding', 'solids')]] : []),
      ...(has('diapers') ? [['Wet', n('diapers', 'wet')], ['Dirty', n('diapers', 'dirty')]] : []),
      ...(has('sleep') ? [['Sleep', n('sleep', 'sleepMs', fmtDur)]] : []),
    ].filter(Boolean);
    const name = (g) => (g.length > 1 ? `${shortDate(g[0].d)} – ${shortDate(g[g.length - 1].d)}` : `${shortDate(g[0].d)}${g[0].partial ? ' (so far)' : ''}`);
    section(weekly ? 'Week by week' : 'Day by day', `${repTable(weekly ? 'Week by week' : 'Day by day', [weekly ? 'Week' : 'Day', ...cols.map((c) => c[0])], groups.map((g) => [esc(name(g)), ...cols.map((c) => c[1](g))]), 'r-num')}
      <p class="r-small">${weekly ? 'Averages per day, from the days with something logged. ' : ''}– means nothing of that kind was logged.</p>`);
  }

  if (has('growth')) {
    const row = (e, old) => [`${esc(dateText(dayOf(e.start)))}${old ? ' (before this period)' : ''}`, esc(ageThen(e).replace(/^at /, '')) || '–', e.data?.weight != null ? weightBoth(+e.data.weight) : '–', e.data?.length ? len(+e.data.length) : '–', e.data?.head ? len(+e.data.head) : '–', ...noteOf(e)];
    const rows = [...(r.before ? [row(r.before, true)] : []), ...r.growth.map((e) => row(e))];
    section('Growth', rows.length ? repTable('Growth', ['Date', 'Age', 'Weight', 'Length', 'Head', ...noteHead], rows) : none);
  }
  const temps = inside.filter((e) => e.type === 'temp' && e.data?.value != null);
  if (has('temps')) section('Temperatures', temps.length ? repTable('Temperatures', ['When', 'Temperature', ...noteHead], temps.map((e) => [when(e), `${tempOut(+e.data.value)}°${P().temp}`, ...noteOf(e)])) : none);
  if (has('medicines')) {
    const meds = new Map();
    inside.filter((e) => e.type === 'medicine').forEach((e) => { const k = medKey(e.data?.name); if (!meds.has(k)) meds.set(k, []); meds.get(k).push(e); });
    const doses = (l) => {
      if (l.length <= 20) return l.map((e) => `<span class="r-dose">${when(e)}${e.data?.dose ? `: ${esc(e.data.dose)}` : ''}${withNotes && e.note ? ` (${esc(e.note)})` : ''}</span>`).join('; ');
      longMeds.add(medKey(l[0].data?.name));
      const used = [...new Set(l.map((e) => String(e.data?.dose || '').trim()).filter(Boolean))];
      return `On ${new Set(l.map((e) => startOfDay(e.start))).size} days, first ${when(l[0])}, last ${when(l[l.length - 1])}${used.length ? `. Doses: ${esc(used.join(', '))}` : ''}`;
    };
    section('Medicines', meds.size ? repTable('Medicines', ['Medicine', 'Times', 'Given'], [...meds.values()].map((l) => [esc(l[l.length - 1].data?.name || 'Medicine'), l.length, doses(l)])) : none);
  }
  if (has('vaccines')) section('Vaccines', r.vaccines.length ? repTable('Vaccines', ['Date', 'Vaccine', 'Dose', 'Provider', 'Lot', ...noteHead], r.vaccines.map((e) => [esc(dateText(recordDate(e))), ...['name', 'dose', 'provider', 'lot'].map((k) => esc(e.data?.[k] || '–')), ...noteOf(e)])) : none);
  if (has('milestones')) section('Milestones', r.milestones.length ? repTable('Milestones', ['Date', 'Milestone', 'Age', ...noteHead], r.milestones.map((e) => [esc(dateText(recordDate(e))), esc(e.data?.name || 'Milestone'), esc(ageThen(e).replace(/^at /, '')) || '–', ...noteOf(e)])) : none);
  if (withNotes) {
    // the lists above have theirs beside each line, and a topic that was left out has none here either
    const of = { feed: 'feeding', nursing: 'feeding', diaper: 'diapers', sleep: 'sleep' }, listed = new Set(['vaccine', 'milestone', 'growth', 'temp']);
    const notes = inside.filter((e) => e.note && !listed.has(e.type) && (!of[e.type] || has(of[e.type])) && (e.type !== 'medicine' || longMeds.has(medKey(e.data?.name))));
    section('Notes', notes.length ? repTable('Notes', ['When', 'About', 'Note'], notes.map((e) => [when(e), e.type === 'note' ? '' : esc(e.type === 'feed' ? (e.data?.method === 'solids' ? 'Solids' : 'Bottle') : typeOf(e.type).label), esc(e.note)])) : none);
  }
  const born = b.birth && r.to >= b.birth;
  return `<h4>${esc(b.name)}</h4>
    <p>${[b.birth && `${born ? 'Born' : 'Due'} ${esc(dateText(b.birth))}`, born && esc(babyAge(b.birth, noonOf(r.to)))].filter(Boolean).join(' · ')}</p>
    <p><b>${esc(dateText(r.from))} to ${esc(dateText(r.to))}</b> (${all} day${all === 1 ? '' : 's'})</p>
    ${out.join('')}
    <p class="r-small r-end">Made with Naplet on ${esc(dateText(dayOf(Date.now())))} from what the family logged. Not a medical record, and things may be missing.</p>`;
}

// ---------------------------------------------------------------- preview, print, share
function reportSheet(html, opts) {
  openSheet(`<h3>${emo('🩺')} Doctor summary</h3><div class="report" id="report">${html}</div>
    <div class="sheet-foot"><button type="button" class="btn" id="docBack">Back</button><button type="button" class="btn primary" id="docOut">${native() ? 'Share PDF' : 'Print or save as PDF'}</button></div>
    ${native() ? '' : '<p class="muted doc-hint">If nothing happens in the Home Assistant app, open Home Assistant in a web browser.</p>'}`, (el) => {
    $('#docBack', el).onclick = () => doctorSheet(opts);
    $('#docOut', el).onclick = async (ev) => {
      const b = ev.currentTarget;
      if (b.disabled) return;
      b.disabled = true;
      try { await printOut(html, `${baby()?.name || 'Baby'} ${opts.from} to ${opts.to}`); } catch (err) { toast(err.message); } finally { b.disabled = false; }
    };
  });
  $('#sheet').scrollTop = 0;
}

// The page is put beside the app's own and is the only thing that prints (style.css).
async function printOut(html, name) {
  $('#printout')?.remove();
  const el = document.createElement('div');
  el.id = 'printout'; el.className = 'report'; el.innerHTML = html;
  const put = () => document.body.append(el);
  if (native()) {
    // the app makes the PDF from it, with its own margins, and opens the share sheet
    if (!(await nativeSend({ type: 'caps' }))?.pdf) throw new Error('Update the Naplet app on this iPhone to share a PDF');
    put();
    try { if (!(await nativeSend({ type: 'pdf', name }))) throw new Error("Couldn't make the PDF"); } finally { el.remove(); }
    return;
  }
  el.insertAdjacentHTML('afterbegin', '<style>@page { margin: 14mm; }</style>');
  put();
  const old = document.title;
  document.title = name; // the file name a browser suggests
  // Some browsers only read the page after print() has returned: it goes with the next touch.
  const tidy = () => { el.remove(); document.title = old; ['pointerdown', 'keydown'].forEach((t) => document.removeEventListener(t, tidy, true)); };
  ['pointerdown', 'keydown'].forEach((t) => document.addEventListener(t, tidy, true));
  window.print();
}
