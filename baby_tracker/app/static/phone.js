'use strict';
/* Phone app pairing: create / revoke per-phone tokens for the iPhone app's
   direct connection. Only available inside Home Assistant (ingress); the
   direct port refuses these endpoints. Uses helpers from app.js. */

// Settings, "Sharing" (the iPhone app on its own): who else sees this log, and the name they see on what you add.
function sharingCard() {
  if (!S.cloud) return `<div class="card"><div class="settings-row"><span class="muted">Logs are shared through iCloud, which is switched off for Naplet on this iPhone. Turn it on under Data and backups to share a log or change who sees it.</span></div></div>`;
  return `<div class="card">
      ${baby()?.shared ? `<div class="settings-row"><span>${esc(baby().name)}<div class="muted">Shared with you${baby().readonly ? ', view only' : baby().addonly ? ', you can add and change what you added' : ''}</div></span></div>`
        : baby() ? `<div class="settings-row"><span>Share ${esc(baby().name)}<div class="muted">Invite family to view or add to this log</div></span>
        <button class="btn small" id="shareBaby">Share</button></div>
        <div class="settings-row"><span>Who can do what<div class="muted">Full access, add only, or view only for each person</div></span>
        <button class="btn small" id="peopleBaby">Set</button></div>` : ''}
      <label class="settings-row"><span>Your name<div class="muted">Shown to others on what you log</div></span>
        <input type="text" class="mini name-in" id="myName" value="${esc(S.myName)}" placeholder="Your name" maxlength="40"></label></div>`;
}
// Settings, "Data and backups": the iPhone app can send its own server a copy of
// every change, whenever it can reach it (at home, or away with the VPN on).
function mirrorRow() {
  const sv = S.server;
  if (!sv) return '';
  if (!sv.host) return `<div class="settings-row"><span>Keep my server up to date<div class="muted">To connect, open Baby in Home Assistant on this iPhone, create a setup link under Settings, Phone app, and open it in Naplet.</div></span></div>`;
  return `<label class="settings-row"><span>Keep my server up to date<div class="muted">${esc(sv.on ? sv.status || 'On' : `Sends every change to ${sv.host} when this iPhone can reach it`)}</div></span>
      <input type="checkbox" class="switch" role="switch" id="mirrorOn" ${sv.on ? 'checked' : ''}></label>`;
}
// Settings, "Data and backups": where the iPhone app keeps the log.
function phoneDataRows() {
  if (S.local) return `<label class="settings-row"><span>Keep the log in iCloud<div class="muted">${esc(S.cloud ? S.sync || 'On' : 'Off. The log is only on this iPhone')}</div></span>
      <input type="checkbox" class="switch" role="switch" id="cloudOn" ${S.cloud ? 'checked' : ''}></label>
      <div class="settings-row"><span>Use my own server<div class="muted">Shows the log on your server instead of the one on this iPhone</div></span>
      <button class="btn small" id="leaveLocal">Own server</button></div>
      <div class="settings-row"><span>Copy my server's log<div class="muted">Brings children, history, appointments and settings onto this iPhone. The server isn't changed.</div></span>
      <button class="btn small" id="importServer">Copy</button></div>${mirrorRow()}`;
  if (S.direct && native()) return `<div class="settings-row"><span>Use Naplet on this iPhone<div class="muted">Shows the log kept on this iPhone, and in iCloud if that is on. Your server's log is not changed.</div></span>
      <button class="btn small" id="useLocal">Switch</button></div>`;
  return '';
}

// What switching iCloud off does, before it does it.
function cloudOffSheet() {
  const theirs = S.babies.filter((b) => b.shared).map((b) => b.name);
  const names = theirs.length > 1 ? `${theirs.slice(0, -1).join(', ')} and ${theirs[theirs.length - 1]}` : theirs[0];
  const points = [
    'The log stays on this iPhone. From now on nothing you log is sent to iCloud, and nothing new comes from it.',
    'Sharing stops. People you share a log with keep what is in iCloud now, but don\'t see what you log after this, and what they log doesn\'t reach you. The same goes for your other devices.',
    ...(theirs.length ? [`The log of ${names} is shared with you. You can still look at it here, but it stops updating and you can't add to it or change it.`] : []),
    'Nothing is deleted from iCloud.',
    'If this iPhone is lost, so is what you log from now on, unless it is in a backup of the iPhone itself. Naplet doesn\'t change those backups, and they may be kept in iCloud.',
    ...(S.server?.on ? ['Your own server is still kept up to date.'] : []),
    'You can switch it on again at any time. What was logged here and what is new in iCloud are then put together.',
  ];
  openSheet(`<h3>Turn off iCloud for Naplet?</h3>
    <ul class="plain-list">${points.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
    <div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger-fill" id="cloudOff">Turn off</button></div>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $('#cloudOff', el).onclick = async (ev) => {
      ev.currentTarget.disabled = true;
      const r = await nativeSend({ type: 'setCloud', on: false });
      closeSheet();
      toast(r && r.on === false ? 'iCloud is off for Naplet on this iPhone' : "Couldn't switch iCloud off");
      await refresh();
    };
  });
}

// ---------------------------------------------------------------- the log on a server
// The iPhone app shows these screens itself, so they can be newer than the add-on that
// answers them. (Inside Home Assistant both come from the add-on.)
// NEEDS: the oldest add-on that has everything these screens use. Raise it when they
// start to use something new of the server's. OLDEST: before it a deleted entry was gone
// at once, and "Recently deleted" would list everything: those are not shown at all.
const NEEDS = '1.24.0', OLDEST = '1.16.0';
const onServer = (st = S) => !!localApi() && !st.local;
const older = (a, b) => { const [x, y] = [a, b].map((v) => v.split('.').map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]; return false; };
// An add-on says its version from 1.25.0 on. An older one is known by what it sends.
function serverVersion(st) {
  if (/^\d+\.\d+\.\d+$/.test(st.version || '')) return st.version;
  if (!('deleted_entries' in st)) return '1.0.0';
  if (st.baby_id == null || 'solids' in (st.last || {})) return NEEDS;
  return OLDEST;
}
// True if the add-on is too old to show its log at all.
function checkServer(st) {
  const v = onServer(st) ? serverVersion(st) : NEEDS;
  S.behind = older(v, NEEDS);
  S.tooOld = older(v, OLDEST);
  serverNote();
  return S.tooOld;
}
function serverAnswered(status) {
  S.offline = !status;
  serverNote();
}
function serverNote() {
  const el = $('#srvNote');
  const text = !onServer() || !S.okAt ? '' : S.offline ? `Can't reach your server. This is the log as it was at ${fmtTime(S.okAt)}.`
    : S.behind && !S.tooOld ? 'Some things here need a newer Baby Tracker add-on. Update it in Home Assistant.' : '';
  if (el.textContent !== text) el.textContent = text;
  el.hidden = !text;
}
// after an error that the older add-on may be the reason for
const tooNewFor = (status, said) => (S.behind && [400, 404, 405].includes(status)
  ? `${said.replace(/\.$/, '')}. Your Baby Tracker add-on is older than this app: updating it in Home Assistant may help.` : said);
function renderTooOld() {
  $('#view').innerHTML = `<div class="card" style="margin-top:30px;text-align:center;padding:24px 18px">
    <h2 style="margin:0 0 8px">Update the add-on</h2>
    <p>The Baby Tracker add-on on your server is too old for this app. In Home Assistant, open Settings, Add-ons, Baby Tracker and update it. Your log stays as it is.</p>
    <button type="button" class="btn primary block" id="oldRetry">Try again</button>
    <button type="button" class="btn block" id="oldLocal" style="margin-top:10px">Keep a log on this iPhone instead</button></div>`;
  $('#oldRetry').onclick = refresh;
  $('#oldLocal').onclick = () => nativeSend({ type: 'useLocal' });
}

async function phoneSheet() {
  openSheet(`<h3><span>${emo('📱')} Phone app</span></h3><div class="empty">Loading…</div>`);
  let data;
  try { data = await api('GET', 'devices'); }
  catch (err) { toast(err.message); return closeSheet(); }
  const d = data.direct;
  if (!d.enabled) {
    return openSheet(`<h3><span>${emo('📱')} Phone app</span></h3>
      <p class="muted">The iPhone app connects straight to this add-on over HTTPS on its own port, so it is off until you turn it on:</p>
      <ol class="steps">
        <li>In Home Assistant open <b>Settings → Add-ons → Baby Tracker → Configuration</b>.</li>
        <li>Turn on <b>Phone app access</b>.</li>
        <li>Under <b>Network</b>, enter a port for "Phone app (HTTPS)", for example <b>8443</b>.</li>
        <li>Save and restart the add-on, then come back here.</li>
      </ol>
      ${d.error ? `<p class="warn">The listener could not start: ${esc(d.error)}</p>` : ''}
      <p class="muted">Read the network guide in the project's docs before opening this port to the internet.</p>
      <div class="sheet-foot"><button class="btn block" data-close>Close</button></div>`, (el) => $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet)));
  }
  const url = localStorage.getItem('directUrl') || `https://${location.hostname}:${d.port}`;
  openSheet(`<h3><span>${emo('📱')} Phone app</span></h3>
    <h2>Paired phones</h2>
    <div class="card list-card">${data.devices.map((v) => `<div class="settings-row"><div><b>${esc(v.name)}</b>
      <div class="muted">${v.last_used ? `Last used ${ago(v.last_used)}` : 'Not used yet'}${v.created_by ? ` · added by ${esc(v.created_by)}` : ''}</div></div>
      <button class="btn small danger" data-revoke="${v.id}" aria-label="Remove ${esc(v.name)}">Remove</button></div>`).join('') || '<div class="empty">No phones yet.</div>'}</div>
    <h2>Add a phone</h2>
    <form id="pairForm" novalidate>
      <label class="field"><span>Phone name</span><input name="name" maxlength="40" placeholder="e.g. Mom's iPhone" required aria-required="true"></label>
      <label class="field"><span>Address the phone will use</span><input name="url" type="url" inputmode="url" autocapitalize="off" value="${esc(url)}"></label>
      <p class="muted">Use the Pi's address as your phone reaches it (over the VPN, this is its local IP) and the port you set in the add-on's Network settings.</p>
      <div class="sheet-foot"><button type="button" class="btn" data-close>Close</button><button class="btn primary">Create setup link</button></div>
    </form>`, (el) => {
    $$('[data-close]', el).forEach((b) => (b.onclick = closeSheet));
    $$('[data-revoke]', el).forEach((b) => (b.onclick = async () => {
      const v = data.devices.find((x) => x.id === +b.dataset.revoke);
      if (!(await confirmSheet(`Remove ${v.name}? It will be signed out straight away.`, { ok: 'Remove', danger: true }))) return;
      try { await api('DELETE', `devices/${v.id}`); toast('Removed'); phoneSheet(); } catch (err) { toast(err.message); }
    }));
    $('#pairForm', el).onsubmit = async (ev) => {
      ev.preventDefault();
      const f = new FormData(ev.target);
      const name = f.get('name').trim();
      let addr = f.get('url').trim().replace(/\/+$/, '');
      if (!name) return toast(flag(ev.target.elements.namedItem('name'), 'Give the phone a name'));
      if (!/^https:\/\/[^/\s]+$/i.test(addr)) return toast(flag(ev.target.elements.namedItem('url'), 'Address should look like https://192.168.1.10:8443'));
      try {
        const dev = await api('POST', 'devices', { name });
        localStorage.setItem('directUrl', addr);
        pairResult(dev, addr);
      } catch (err) { toast(err.message); }
    };
  });
}

function pairResult(dev, addr) {
  const pin = dev.direct.self_signed ? dev.direct.pin : '';
  const link = `babytracker://pair?url=${encodeURIComponent(addr)}&token=${encodeURIComponent(dev.token)}${pin ? `&pin=${pin}` : ''}`;
  openSheet(`<h3><span>${emo('📱')} ${esc(dev.name)}</span></h3>
    <p>On that iPhone, with the Naplet app installed, either tap the button below (if you're on that phone now) or copy the setup link and paste it into the app.</p>
    <a class="btn primary block" href="${esc(link)}">Open in Naplet</a>
    <button class="btn block" id="copyLink">Copy setup link</button>
    <textarea class="setup-link" readonly rows="4" aria-label="Setup link">${esc(link)}</textarea>
    <p class="warn">This link is shown only once. It works like a password: anyone who has it can use the tracker until you remove the phone here.</p>
    <div class="sheet-foot"><button class="btn block" data-done>Done</button></div>`, (el) => {
    $('[data-done]', el).onclick = () => phoneSheet();
    $('#copyLink', el).onclick = async () => {
      const ta = $('.setup-link', el);
      try { await navigator.clipboard.writeText(link); }
      catch { ta.select(); document.execCommand('copy'); }
      toast('Copied');
    };
  });
}

// ---------------------------------------------------------------- iPhone app bridge
// Inside the iPhone app, window.webkit.messageHandlers.bt talks to the app,
// which schedules this phone's reminder notifications. In a browser or in
// Home Assistant none of this shows.
const native = () => window.webkit?.messageHandlers?.bt;
// The iPhone app is called Naplet; in Home Assistant this is the Baby Tracker add-on.
const appName = () => (native() ? 'Naplet' : 'Baby Tracker');
if (native()) document.title = document.getElementById('babyName').textContent = appName();
function nativeSend(msg) {
  const n = native();
  if (!n) return Promise.resolve(null);
  try { return Promise.resolve(n.postMessage(msg)).catch(() => null); } catch { return Promise.resolve(null); }
}
// something was logged or changed: let the app reschedule its reminders
let nativeTimer;
function nativeChanged() {
  if (!native()) return;
  clearTimeout(nativeTimer);
  nativeTimer = setTimeout(() => nativeSend({ type: 'changed', ...nativeConfig() }), 400);
}

// what the app needs to time reminders without the page open (plan settings resolved
// to this baby's age defaults)
function nativeConfig() {
  const b = baby();
  if (!b) return { baby: null };
  const c = planConfig(b);
  return { baby: b.id, name: b.name, rinse_after: +c.rinse_after, bath: c.bath, feed_interval: +c.feed_interval };
}

// A reminder was just switched on, or Allow was tapped: the first time, the iPhone app has
// iOS ask whether notifications are allowed. By itself the app asks only on a new iPhone of
// someone who had them, after joining a shared log, and for a medicine reminder that someone
// else switched on (Reminders.swift).
const askNotify = () => nativeSend({ type: 'askNotify', ...nativeConfig() });

function notifySection() {
  if (!native()) return '';
  return `<h3 class="card-h">Notifications on this phone</h3>
    <div class="card" id="notify"><div class="settings-row"><span class="muted">Loading…</span></div></div>`;
}

async function wireNotify() {
  const box = $('#notify');
  if (!box) return;
  const st = await nativeSend({ type: 'getNotify' });
  if (!st || !box.isConnected) return;
  const row = (key, title, sub) => `<label class="settings-row"><span>${title}<div class="muted">${sub}</div></span>
    <input type="checkbox" class="switch" role="switch" data-n="${key}" ${st[key] ? 'checked' : ''}></label>`;
  const c = planConfig(baby());
  box.innerHTML = `${st.permission === 'ask' ? `<div class="settings-row"><span>Not allowed yet<div class="muted">None of these are sent until you allow notifications for Naplet.</div></span>
      <button type="button" class="btn small" id="nAllow" aria-label="Allow notifications">Allow</button></div>` : ''}
    ${row('rinse', 'Rinse the bottle', `${hm(c.rinse_after)} after each bottle`)}
    ${row('bath', 'Bath time', `Every day at ${fmtTime(atTime(startOfDay(Date.now()), c.bath))} unless a bath is logged`)}
    ${row('feed', 'Next feed', `${hm(c.feed_interval)} after the last bottle${featureOn('nursing') ? ' or nursing' : ''} (Plan settings)`)}
    ${row('medicine', 'Medicine', 'When a limit you set has passed, for medicines with the reminder on')}
    ${S.local && S.cloud ? row('others', 'What others log', 'When someone you share with adds something') : ''}
    ${S.prefs.pet_time ? row('pet', `Feed ${esc(petName())}`, `Every day at ${fmtTime(atTime(startOfDay(Date.now()), S.prefs.pet_time))}, again an hour later, until marked fed${+S.prefs.pet_again_hours ? `. A second feeding ${+S.prefs.pet_again_hours} hour${+S.prefs.pet_again_hours === 1 ? '' : 's'} after the first` : ''}`) : ''}
    ${st.permission === 'denied' ? `<div class="settings-row"><span class="warn">Notifications are turned off for Naplet in iPhone Settings.</span>
      <button class="btn small" id="nSettings">Open</button></div>` : ''}
    <div class="settings-row"><span class="muted">Sent by this phone for ${esc(baby()?.name || 'this baby')}${S.babies.length > 1 ? ', medicine for every child' : ''}. They follow what's logged here; something logged on another phone is picked up the next time this app refreshes, which iPhone does every so often in the background.</span></div>`;
  $$('[data-n]', box).forEach((i) => (i.onchange = async () => {
    const res = await nativeSend({ type: 'setNotify', key: i.dataset.n, on: i.checked, ...nativeConfig() });
    if (res && res.permission === 'denied' && i.checked) toast('Allow notifications for Naplet in iPhone Settings');
    wireNotify();
  }));
  $('#nAllow')?.addEventListener('click', async () => { await askNotify(); wireNotify(); });
  $('#nSettings')?.addEventListener('click', () => nativeSend({ type: 'openSettings' }));
}

// ---------------------------------------------------------------- what shows on the Lock Screen
// Which running timers this iPhone shows on its Lock Screen (Live Activities). The app keeps
// the choice, for this phone only. Empty in an app that is too old to know of it.
const lockScreenSection = () => (native() ? '<div id="lockScreen"></div>' : '');

async function wireLockScreen() {
  const box = $('#lockScreen');
  if (!box) return;
  let st = await nativeSend({ type: 'getLockScreen' });
  if (!st?.from || !st.until || !box.isConnected) return;
  const row = (key, title, sub) => `<label class="settings-row"><span>${title}<div class="muted">${sub}</div></span>
    <input type="checkbox" class="switch" role="switch" data-lock="${key}" ${st[key] ? 'checked' : ''}></label>`;
  const time = (key, title, name) => `<div class="settings-row" data-lock-time><span>${title}</span>
    <input class="mini pet-in" type="time" data-lock="${key}" aria-label="${name}" value="${esc(st[key])}"></div>`;
  box.innerHTML = `<h3 class="card-h">Lock Screen on this phone</h3>
    <div class="card">
    ${st.allowed ? '' : `<div class="settings-row"><span class="warn">Live Activities are turned off for Naplet in iPhone Settings, so nothing shows on the Lock Screen.</span>
      <button type="button" class="btn small" id="lockSettings" aria-label="Open iPhone Settings">Open</button></div>`}
    ${row('sleep', 'Sleep', '<span id="lockWhen"></span>')}
    ${time('from', 'Sleep starts from', 'Show a sleep that starts from')}
    ${time('until', 'and before', 'Show a sleep that starts before')}
    ${row('nursing', 'Nursing', 'At any time of day')}
    <div class="settings-row"><span class="muted">Shows a running timer, with its buttons, on the Lock Screen and in the Dynamic Island, for every child.</span></div></div>`;
  const show = () => {
    const at = (hhmm) => fmtTime(atTime(startOfDay(Date.now()), hhmm));
    $('#lockWhen', box).textContent = !st.sleep ? 'Not shown' : st.from === st.until ? 'Every sleep, whenever it starts' : `A sleep that starts between ${at(st.from)} and ${at(st.until)}`;
    $$('[data-lock-time]', box).forEach((r) => (r.hidden = !st.sleep));
  };
  show();
  // (changed in place, not drawn again: a time is also reported while its wheels are still open)
  $$('[data-lock]', box).forEach((i) => (i.onchange = async () => {
    const key = i.dataset.lock, on = i.type === 'checkbox';
    if (on || i.value) {
      const res = await nativeSend({ type: 'setLockScreen', [key]: on ? i.checked : i.value });
      if (res) st = res; else toast("Couldn't save that");
      if (res && i.value !== st[key] && !on) return; // turned further meanwhile: that change follows
    }
    if (on) i.checked = st[key]; else i.value = st[key]; // also after "Reset", which empties a time
    show();
  }));
  $('#lockSettings', box)?.addEventListener('click', () => nativeSend({ type: 'openSettings' }));
}
