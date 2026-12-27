/* Backups on the iPhone (Naplet used on its own; the phone side is Backup.swift).
   A copy of the whole log is saved on the phone once a day. This is the screen
   for looking at the copies and bringing lost entries back from one.
   Uses helpers from app.js. Home Assistant has its own backups, so the add-on
   does not offer this. */

const BACKUP_KIND = { auto: 'Daily copy', manual: 'Made by you', 'before-restore': 'Before a restore', 'before-join': 'Before joining a shared log' };
const backupWhen = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const backupSize = (b) => (b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1048576).toFixed(1)} MB`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function backupSheet() {
  let o;
  try { o = await api('GET', 'backups'); } catch (err) { return toast(err.message); }
  const item = (b) => `<button type="button" class="row" data-backup="${esc(b.name)}">
    <span class="main"><div class="ttl">${esc(backupWhen(b.at))}</div>
      <div class="det">${esc(BACKUP_KIND[b.kind] || 'Copy')} · ${esc(plural(+b.entries, 'entry', 'entries'))} · ${esc(backupSize(+b.size))}</div></span>
    <span class="when" aria-hidden="true">›</span></button>`;
  openSheet(`<h3>Backups on this iPhone</h3>
    <p class="muted" style="margin:-6px 0 12px">A copy of the whole log is saved on this iPhone once a day, when you open the app. The last ${+o.keep_daily || 7} days are kept, and one copy a week for ${+o.keep_weekly || 5} weeks.</p>
    <p class="muted" style="margin:0 0 12px">Use a copy to bring back entries that were lost or changed by mistake, on this phone or on someone else's. The copies stay on this phone: if the phone is lost, your log comes back from ${S.cloud ? "iCloud or from the iPhone's own backup" : "the iPhone's own backup"}, not from here.</p>
    ${o.error ? `<p class="warn" role="alert">The last copy could not be made: ${esc(o.error)}</p>` : ''}
    <div class="card" id="backups">${o.backups.map(item).join('') || '<div class="empty">No copies yet. The first one is made the next time you open the app.</div>'}</div>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Close</button><button type="button" class="btn primary" id="backupNow">Back up now</button></div>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#backupNow').onclick = async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true; btn.textContent = 'Copying…';
      try { await api('POST', 'backups'); toast('Copy saved'); } catch (err) { toast(err.message); }
      backupSheet();
    };
    $('#backups').onclick = (ev) => {
      const b = ev.target.closest('[data-backup]');
      if (b) backupRestoreSheet(o.backups.find((x) => x.name === b.dataset.backup));
    };
  });
}

// What restoring one copy would do, and the button that does it.
async function backupRestoreSheet(b) {
  if (!b) return;
  let p;
  try { p = await api('GET', `backups/${encodeURIComponent(b.name)}`); } catch (err) { toast(err.message); return backupSheet(); }
  const kids = p.children || [];
  const line = (c) => {
    if (c.skipped) return `<div class="settings-row"><span><b>${esc(c.name)}</b><div class="muted">${esc(c.skipped)}</div></span></div>`;
    const parts = [];
    if (c.added) parts.push(`${c.name} is no longer on this phone and would be added again`);
    if (c.missing) parts.push(`${plural(c.missing, 'entry', 'entries')} to bring back`);
    if (c.appointments) parts.push(`${plural(c.appointments, 'appointment', 'appointments')} to bring back`);
    if (!c.added && !c.missing && !c.appointments) parts.push('Nothing is missing');
    if (c.changed) parts.push(`${plural(c.changed, 'entry was', 'entries were')} changed since`);
    if (c.binned) parts.push(`${plural(c.binned, 'entry is', 'entries are')} in Recently deleted and can be restored from History`);
    return `<div class="settings-row"><span><b>${esc(c.name)}</b>${parts.map((t) => `<div class="muted">${esc(t)}</div>`).join('')}</span></div>`;
  };
  const can = kids.filter((c) => !c.skipped);
  const lost = can.reduce((n, c) => n + c.missing + c.appointments + (c.added ? 1 : 0), 0);
  const changed = can.reduce((n, c) => n + c.changed, 0);
  openSheet(`<h3>Restore from a copy</h3>
    <p class="muted" style="margin:-6px 0 12px">${esc(BACKUP_KIND[b.kind] || 'Copy')} from ${esc(backupWhen(b.at))}</p>
    <div class="card">${kids.map(line).join('') || '<div class="empty">This copy holds nothing that can be restored here.</div>'}</div>
    <p class="muted" style="margin:12px 0">Restoring brings back what is in this copy and is now gone. Everything logged since stays. A new copy of the log as it is now is saved first.</p>
    ${changed ? `<label class="check"><input type="checkbox" id="backupChanged"> Also put the ${esc(plural(changed, 'changed entry', 'changed entries'))} back as ${changed === 1 ? 'it was' : 'they were'}</label>` : ''}
    <div class="sheet-foot"><button type="button" class="btn" id="backupBack">Back</button><button type="button" class="btn primary" id="backupRestore"${lost ? '' : ' disabled'}>Restore</button></div>`, () => {
    $('#backupBack').onclick = backupSheet;
    const go = $('#backupRestore'), box = $('#backupChanged');
    if (box) box.onchange = () => { go.disabled = !(lost || box.checked); };
    go.onclick = async () => {
      go.disabled = true; go.textContent = 'Restoring…';
      try {
        const r = await api('POST', `backups/${encodeURIComponent(b.name)}/restore`, { changed: !!box?.checked });
        const done = (r.children || []).filter((c) => !c.skipped);
        const n = done.reduce((s, c) => s + c.missing + (r.changed ? c.changed : 0), 0);
        closeSheet();
        await refresh();
        toast(n ? `${plural(n, 'entry', 'entries')} restored` : 'Restored');
      } catch (err) { toast(err.message); backupSheet(); }
    };
  });
}
