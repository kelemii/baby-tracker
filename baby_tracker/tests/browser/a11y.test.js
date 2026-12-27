// Checks what a screen reader (VoiceOver) and a keyboard need from the screens,
// in a browser against the real server with a database in a temporary folder:
// the time picker worked with keys alone, sheets that take focus, keep it and
// give it back, the page behind a sheet out of reach, a name on every control
// of every tab and sheet, and a refresh that leaves unchanged parts of Home alone.
//
// It reads the browser's accessibility tree, which is what VoiceOver is given.
// It cannot run VoiceOver itself.
//
// Needs Node and Playwright with Chromium, as ui.test.js does.
// Run: node baby_tracker/tests/browser/a11y.test.js
// If axe-core can be found (npm i axe-core somewhere, then NODE_PATH or
// AXE_CORE=<its folder>), every tab and sheet is also put through it, and
// anything it rates serious or critical fails. Without it that part is skipped.
// THEME=dark runs it all with the dark colours (axe checks contrast as drawn).
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = +process.env.TEST_PORT || 18098, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-a11y-'));
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}
const api = async (method, p, body) => {
  const r = await fetch(BASE + 'api/' + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
let axeSource = null;
for (const from of [process.env.AXE_CORE && path.join(process.env.AXE_CORE, 'axe.min.js'), 'axe-core/axe.min.js']) {
  if (!from || axeSource) continue;
  try { axeSource = fs.readFileSync(require.resolve(from), 'utf8'); } catch { /* not installed: skipped */ }
}

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light' });
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  const key = (k, times = 1) => (async () => { for (let i = 0; i < times; i++) await page.keyboard.press(k); })();
  const active = (sel) => page.evaluate((s) => !!document.activeElement?.closest(s), sel);
  const isActive = (sel) => page.evaluate((s) => document.activeElement === document.querySelector(s), sel);
  // Tab until focus is on something matching `sel` (false if it never gets there)
  const tabTo = async (sel, max = 60) => { for (let i = 0; i < max; i++) { await key('Tab'); if (await page.evaluate((s) => !!document.activeElement?.matches(s), sel)) return true; } return false; };
  const closed = () => page.waitForSelector('#sheetWrap', { state: 'hidden' });

  // ---- a baby with a bit of everything logged, so every screen has its parts
  const baby = (await api('POST', 'babies', { name: 'Mia', birth: new Date(Date.now() - 200 * 86400e3).toISOString().slice(0, 10) })).body.id;
  await api('POST', 'babies', { name: 'Leo' });
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const now = Date.now(), ago = (min) => now - min * 60e3;
  const post = (e) => api('POST', 'entries', { baby_id: baby, ...e });
  for (let d = 1; d <= 9; d++) {
    const t = day0.getTime() - d * 86400e3;
    await post({ type: 'feed', start: t + 8 * 3600e3, data: { method: 'bottle', amount: 120 + d, contents: 'formula' } });
    await post({ type: 'diaper', start: t + 9 * 3600e3, data: { kind: d % 2 ? 'wet' : 'mixed' } });
  }
  await post({ type: 'feed', start: ago(150), data: { method: 'bottle', amount: 150, contents: 'formula' } });
  await post({ type: 'feed', start: ago(90), data: { method: 'solids', items: [{ name: 'Banana', amount: '2', unit: 'tbsp', tsp: 6, kcal: 30 }], kcal: 30, food: 'Banana' } });
  await post({ type: 'diaper', start: ago(80), data: { kind: 'dirty', color: 'yellow' } });
  const nap = (await post({ type: 'sleep', start: ago(70), end: ago(20), data: { wakes: [{ start: ago(50), end: ago(45) }] } })).body;
  await post({ type: 'growth', start: ago(300), data: { weight: 7200, length: 66 } });
  await post({ type: 'medicine', start: ago(200), data: { name: 'Vitamin D', dose: '1 drop' } });
  await post({ type: 'temp', start: ago(190), data: { value: 37.2 } });
  await post({ type: 'bath', start: ago(1500), data: {} });
  await post({ type: 'note', start: ago(1400), data: {}, note: 'First laugh' });
  await api('POST', 'appointments', { baby_id: baby, title: 'Checkup', start: now + 3 * 86400e3, location: 'Dr. Patel' });
  await api('POST', 'appointments', { baby_id: baby, title: 'Vaccines', start: now - 20 * 86400e3 });
  await api('PUT', 'prefs', { pet_time: '00:01', pet_name: 'Rex' });
  await page.addInitScript((id) => { if (!localStorage.getItem('babyId')) localStorage.setItem('babyId', id); }, baby);
  await page.goto(BASE);
  await page.waitForSelector('[data-add="bottle"]');

  // ---------------------------------------------------------------- sheets: focus in, kept in, given back
  await page.focus('[data-add="bottle"]');
  await key('Enter');
  await page.waitForSelector('#sheet form');
  check(await active('#sheet'), 'opening a sheet with the keyboard moves focus into it');
  check(await page.evaluate(() => { const s = document.querySelector('#sheet'); return s.getAttribute('role') === 'dialog' && document.getElementById(s.getAttribute('aria-labelledby'))?.textContent.includes('Bottle'); }), 'the sheet is a dialog named by its title');
  check(await page.evaluate(() => ['.topbar', '#view', '.tabbar'].every((s) => document.querySelector(s).inert)), 'the page behind an open sheet is inert');
  check(await page.evaluate(() => { const el = document.querySelector('[data-add="diaper"]'); el.focus(); return document.activeElement !== el; }), 'and a button behind it cannot take focus');
  let inside = true;
  for (let i = 0; i < 45; i++) { await key(i % 9 === 8 ? 'Shift+Tab' : 'Tab'); inside = inside && await active('#sheet'); }
  check(inside, 'Tab and Shift+Tab stay inside the sheet');
  await key('Escape');
  await closed();
  check(await isActive('[data-add="bottle"]'), 'Escape closes it and focus is back on the button that opened it');
  check(await page.evaluate(() => ['.topbar', '#view', '.tabbar', '#sheetWrap'].every((s) => !document.querySelector(s).inert)), 'and the page is no longer inert');
  await key('Enter');
  await page.waitForSelector('#sheet .sheet-x');
  check(await page.evaluate(() => document.querySelector('#sheet .sheet-x').getAttribute('aria-label') === 'Close'), 'a sheet has a Close button with a name');
  await tabTo('.sheet-x');
  await key('Enter');
  await closed();
  check(await isActive('[data-add="bottle"]'), 'the Close button closes it and focus is back on the opener');
  // an iPhone does not focus a button that is tapped: the opener is found from the tap
  await page.evaluate(() => { document.activeElement.blur(); document.querySelector('[data-add="diaper"]').click(); });
  await page.waitForSelector('#sheet form');
  await page.click('#sheet .sheet-backdrop', { position: { x: 5, y: 5 }, force: true }).catch(() => {});
  if (!(await page.locator('#sheetWrap').isHidden())) await page.evaluate(() => document.querySelector('#sheetWrap .sheet-backdrop').click());
  await closed();
  check(await isActive('[data-add="diaper"]'), 'a sheet opened by a tap gives focus back to what was tapped, also when closed by the backdrop');

  // ---------------------------------------------------------------- time picker, keys only
  await page.focus('[data-add="bottle"]');
  await key('Enter');
  await page.waitForSelector('#sheet .when-btn');
  const whenName = await page.evaluate(() => { const b = document.querySelector('#sheet .when-btn'); return b.getAttribute('aria-labelledby').split(' ').map((id) => document.getElementById(id).textContent).join(' '); });
  check(/^Time Today · \d/.test(whenName), 'the time field is read as its label and its value: ' + JSON.stringify(whenName));
  check(await tabTo('.when-btn'), 'the time field can be reached with Tab');
  await key('Enter');
  await page.waitForSelector('#dialog [data-wheel]');
  check(await active('#dialog') && await page.evaluate(() => document.querySelector('#sheetWrap').inert), 'the picker takes focus and the form under it is inert');
  // each wheel in the accessibility tree: role, name, value
  const ax = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes.filter((x) => !x.ignored);
  const prop = (node, name) => node.properties?.find((p) => p.name === name)?.value?.value;
  let tree = await ax();
  const sliders = tree.filter((x) => x.role?.value === 'slider');
  const h12 = sliders.length === 3;
  check(sliders.map((s) => s.name?.value).join('|') === (h12 ? 'Hour|Minute|AM or PM' : 'Hour|Minute'), 'each wheel is a slider with a name: ' + sliders.map((s) => s.name?.value).join(', '));
  const texts = await page.evaluate(() => [...document.querySelectorAll('#dialog [role="slider"]')].map((w) => w.getAttribute('aria-valuetext')));
  check(sliders.every((s, i) => s.value?.value != null && prop(s, 'valuemin') != null && prop(s, 'valuemax') != null && /^(\d+|AM|PM)$/.test(texts[i])), 'and a value: ' + sliders.map((s, i) => `${s.name?.value} ${s.value?.value} (read as "${texts[i]}", ${prop(s, 'valuemin')} to ${prop(s, 'valuemax')})`).join(', '));
  const rowsExposed = tree.filter((x) => x.role?.value === 'StaticText' && /^\d\d$/.test(x.name?.value || '')).length;
  check(rowsExposed === 0 && await page.evaluate(() => [...document.querySelectorAll('.wheel-i')].every((r) => r.getAttribute('aria-hidden') === 'true')), 'the repeated rows of numbers are hidden from screen readers');
  // yesterday, 7:05 in the morning
  check(await tabTo('[data-day]:nth-of-type(2)'), 'the day buttons can be reached with Tab');
  await key('Enter');
  check(await page.evaluate(() => [...document.querySelectorAll('#dialog [data-day]')].map((b) => b.getAttribute('aria-pressed')).join() === 'false,true,false,false,false,false,false'), 'the chosen day is marked as pressed');
  check(await page.evaluate(() => document.querySelector('.tp-other input').getAttribute('aria-label') === 'Other date'), '"Other date" has a label');
  const val = (w) => page.evaluate((k) => { const el = document.querySelector(`[data-wheel="${k}"]`); return [el.getAttribute('aria-valuenow'), el.getAttribute('aria-valuetext'), document.querySelector(`[data-wheel="${k}"] .wheel-i.on`)?.textContent].join(' '); }, w);
  check(await tabTo('[data-wheel="h"]'), 'the hour wheel can be reached with Tab');
  await key('Home');
  check((await val('h')) === (h12 ? '1 1 1' : '0 0 00'), 'Home goes to the first hour: ' + await val('h'));
  await key('ArrowUp', h12 ? 6 : 7);
  check((await val('h')).startsWith('7 7'), 'Arrow Up steps the hour: ' + await val('h'));
  await key('End'); await key('ArrowUp');
  check((await val('h')).startsWith(h12 ? '1 ' : '0 '), 'after the last hour comes the first: ' + await val('h'));
  await key('ArrowDown'); await key('PageDown'); await key('ArrowDown', h12 ? 2 : 13);
  check((await val('h')).startsWith('7 7'), 'Arrow Down and Page Down step back: ' + await val('h'));
  check(await tabTo('[data-wheel="m"]'), 'the minute wheel is the next stop');
  await key('Home'); await key('ArrowDown');
  check((await val('m')) === '59 59 59', 'before minute 0 comes 59: ' + await val('m'));
  await key('ArrowUp'); await key('PageUp'); await key('ArrowLeft', 5);
  check((await val('m')) === '5 5 05', 'the minute is set with the arrow keys: ' + await val('m'));
  if (h12) {
    await tabTo('[data-wheel="ap"]');
    await key('End');
    check((await val('ap')) === '1 PM PM', 'End on the last wheel is PM: ' + await val('ap'));
    await key('ArrowUp');
    check((await val('ap')) === '1 PM PM', 'which stops at its end');
    await key('ArrowDown');
    check((await val('ap')) === '0 AM AM', 'and Arrow Down is AM: ' + await val('ap'));
  }
  check(await page.evaluate(() => document.querySelector('#dialog [role="status"]').textContent === ''), 'no warning for a time in the past');
  await tabTo('[data-done]');
  check(/^Yesterday, 7:05/.test(await page.evaluate(() => document.getElementById('tpSum').textContent)), 'Done is described by the whole choice in words');
  await key('Enter');
  await page.waitForSelector('#dialogWrap', { state: 'hidden' });
  check(await page.evaluate(() => document.activeElement.matches('#sheet .when-btn') && /Yesterday.*7:05/.test(document.activeElement.textContent)), 'Done closes the picker, focus is back on the time field, which shows the new time');
  await tabTo('input[name="amount"]');
  await page.keyboard.type('4');
  await key('Enter');
  await closed();
  const want = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - 1); d.setHours(7, 5, 0, 0); return d.getTime(); });
  const saved = (await api('GET', `entries?baby_id=${baby}&type=feed`)).body.find((e) => e.start === want);
  check(!!saved && saved.data.method === 'bottle', 'and the form saves the bottle at the time set with the keyboard');
  // a time in the future is said, not only shown
  await page.focus('[data-add="bottle"]'); await key('Enter');
  await tabTo('.when-btn'); await key('Enter');
  await page.waitForSelector('#dialog [data-wheel]');
  await sleep(100);
  await tabTo('[data-wheel="h"]');
  // (around midnight "an hour later" is tomorrow morning, which the wheels take as earlier today)
  const lateDay = new Date().getHours() >= 23;
  await key('ArrowUp'); await key('ArrowUp');
  if (h12 && [10, 11, 22, 23].includes(new Date().getHours()) && !lateDay) { await tabTo('[data-wheel="ap"]'); await key('End'); }
  const warned = await page.evaluate(() => [document.querySelector('#dialog [role="status"]').textContent, document.querySelector('.tp-warn').hidden]);
  check(lateDay || (warned[0] === "That's in the future." && warned[1] === false), 'a time in the future is put into a live region: ' + JSON.stringify(warned));
  await key('Escape');
  check(await page.locator('#dialogWrap').isHidden() && await page.locator('#sheetWrap').isVisible() && await active('#sheet .when-btn'), 'Escape closes only the picker and focus is back on the time field');
  await key('Escape');
  await closed();

  // ---------------------------------------------------------------- a name on every control, everywhere
  const NAMED = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'checkbox', 'radio', 'switch', 'slider', 'spinbutton', 'menuitem', 'tab', 'radiogroup', 'dialog', 'alertdialog', 'image', 'img']);
  const seen = [];
  const axeFound = [];
  // `where` is checked as it stands now: the names in the accessibility tree, then axe
  const audit = async (where) => {
    await sleep(60);
    const nodes = await ax();
    const bad = nodes.filter((x) => NAMED.has(x.role?.value) && !(x.name?.value || '').trim());
    seen.push(where);
    if (bad.length) {
      const html = [];
      for (const b of bad.slice(0, 4)) { try { html.push((await cdp.send('DOM.getOuterHTML', { backendNodeId: b.backendDOMNodeId })).outerHTML.slice(0, 140)); } catch { html.push(b.role.value); } }
      check(false, `${where}: ${bad.length} control(s) without a name: ${html.join(' | ')}`);
    }
    if (axeSource) {
      const res = await page.evaluate(async () => {
        const r = await window.axe.run(document, { resultTypes: ['violations'] });
        window.axeOther = [...r.violations.filter((v) => !['serious', 'critical'].includes(v.impact)).map((v) => `${v.impact} ${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(' ')}`), ...r.incomplete.map((v) => `incomplete ${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 2).map((x) => x.target.join(' ') + ' — ' + (x.any[0]?.message || '').slice(0, 90)).join(' | ')}`)];
        return r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id} (${v.nodes.length}): ${v.nodes.slice(0, 3).map((x) => x.target.join(' ') + (x.any[0]?.message ? ' — ' + x.any[0].message : '')).join(' | ')}`);
      });
      res.forEach((r) => axeFound.push(`${where}: ${r}`));
      if (process.env.AXE_ALL) (await page.evaluate(() => window.axeOther)).forEach((r) => console.log(`     (${where}) ${r}`));
    }
    return bad.length === 0;
  };
  if (axeSource) await page.evaluate(axeSource);
  const tab = async (name, ready) => { await page.click(`[data-tab="${name}"]`); await page.waitForSelector(ready); };
  // open with `open()`, audit, close with Escape
  const sheet = async (where, open, ready = '#sheet h3') => {
    await open();
    // (the list of recent foods is part of the solids form once it is switched on)
    if (await page.locator('#recentToggle:not(:checked)').count()) await page.check('#recentToggle');
    await page.waitForSelector(ready);
    await audit(where);
    for (let i = 0; i < 3 && !(await page.locator('#sheetWrap').isHidden() && await page.locator('#dialogWrap').isHidden()); i++) await key('Escape');
    await closed();
  };
  const click = (sel) => () => page.click(sel);

  await audit('Home');
  check(await page.evaluate(() => document.querySelector('.tabbar [aria-current="page"]')?.dataset.tab === 'home' && [...document.querySelectorAll('.tabbar span')].every((s) => s.getAttribute('aria-hidden') === 'true')), 'the tab bar marks the current tab, and its pictures are not read out');
  check((await ax()).some((x) => x.role?.value === 'heading' && prop(x, 'level') === 1) && (await ax()).filter((x) => x.role?.value === 'heading' && prop(x, 'level') === 2).length >= 3, 'Home has headings to move by');
  for (const [name, sel, ready] of [['Bottle', '[data-add="bottle"]'], ['Solids', '[data-add="solids"]', '#sheet [data-recent]:not([hidden])'], ['Diaper', '[data-add="diaper"]'], ['Sleep', '[data-add="sleep"]'],
    ['Nursing', '[data-add="nursing"]'], ['Pumping', '[data-add="pumping"]'], ['Growth', '[data-add="growth"]'], ['Medicine', '[data-add="medicine"]'], ['More', '[data-add="more"]'], ['Appointments', '.appt-card', '#apptAdd'], ['Switch baby', '#babySwitch']]) {
    await sheet(`${name} sheet`, click(sel), ready || '#sheet h3');
  }
  for (const t of ['tummy', 'temp', 'bath', 'note']) await sheet(`${t} sheet`, async () => { await page.click('[data-add="more"]'); await page.click(`[data-more="${t}"]`); }, '#sheet form');
  await sheet('New appointment', async () => { await page.click('.appt-card'); await page.click('#apptAdd'); }, '#sheet input[name="title"]');
  await sheet('Delete appointment (question)', async () => {
    await page.click('.appt-card'); await page.click('#sheet [data-appt]'); await page.click('#apptDel');
    await page.waitForSelector('#dialog .dialog-msg');
    check(await page.evaluate(() => { const d = document.querySelector('#dialog'); return d.getAttribute('role') === 'alertdialog' && document.getElementById(d.getAttribute('aria-describedby')) === d.querySelector('.dialog-msg') && d.contains(document.activeElement); }), 'a question is an alert dialog that reads its question and takes focus');
  }, '#dialog .dialog-msg');
  // a running sleep, with a wake being added
  await page.click('[data-add="sleep"]'); await page.click('#tGo');
  await page.waitForSelector('.sleep-timer');
  check(await page.evaluate(() => { const b = document.querySelector('.sleep-timer .info'); return b.tagName === 'BUTTON' && /^Asleep .*since .*Open$/.test(b.querySelector('.sr').textContent) && b.querySelector('.clock').getAttribute('aria-hidden') === 'true'; }), 'the running timer opens from a real button, named without its ticking seconds');
  await audit('Home with a running sleep');
  await sheet('Running sleep', async () => { await page.click('.sleep-timer .info'); await page.click('#addLive'); }, '#sheet [data-pending]');
  await page.click('[data-wake]'); await page.waitForSelector('[data-resume]');
  await page.click('[data-stop]'); await page.waitForSelector('.sleep-timer', { state: 'detached' });

  // a nursing that is going on: each side is a button that says its time and what a tap does
  await page.click('[data-add="nursing"]'); await page.click('[data-go="left"]');
  await page.waitForSelector('.nurse-timer');
  check(await page.evaluate(() => [...document.querySelectorAll('.nurse-timer [data-nurse]')].map((b) => `${b.querySelector('.sr').textContent}/${b.getAttribute('aria-pressed')}`).join(' ').replace('<1m', '0m') === 'Left, 0m. Pause/true Right, 0m. Nurse on this side/false'), 'the two sides are named, with their time and what a tap does');
  await audit('Home with a running nursing');
  await sheet('Running nursing', click('.nurse-timer .info'), '#sheet .nurse-now');
  await page.click('.nurse-timer [data-stop]'); await page.waitForSelector('.nurse-timer', { state: 'detached' });
  await post({ type: 'pumping', start: ago(30), data: { left: 60, right: 70 } });
  // the doctor summary: choices and preview
  await page.click('[data-tab="summary"]'); await page.click('#docOpen');
  await page.waitForSelector('#sheet form [name="from"]'); await page.check('#sheet [name="notes"]'); await audit('Doctor summary');
  await page.click('#sheet .primary'); await page.waitForSelector('#report'); await audit('Doctor summary preview');
  await page.click('#sheet .sheet-x'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  await page.click('[data-tab="home"]'); await page.waitForSelector('[data-add="more"]');
  // vaccines and milestones: the lists and their forms
  await post({ type: 'vaccine', start: ago(600), data: { name: 'MMR', dose: '1st', date: '2026-11-02', provider: 'Main St', lot: 'A1' } });
  await post({ type: 'milestone', start: ago(600), data: { name: 'First smile', date: '2026-11-02' } });
  for (const [kind, name] of [['vaccine', 'Vaccines'], ['milestone', 'Milestones']]) {
    await page.click('[data-add="more"]'); await page.click(`[data-records="${kind}"]`);
    await page.waitForSelector('#recAdd'); await audit(name);
    await page.click('#recAdd'); await page.waitForSelector('#sheet form [name="date"]'); await audit(`Add to ${name}`);
    await page.click('#sheet [data-close]'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  }
  // a medicine still within its limit: the warning in the form, and the question
  await page.click('[data-add="medicine"]'); await page.fill('#sheet [name="name"]', 'Vitamin D'); await page.fill('#sheet [name="hours"]', '24');
  await page.waitForSelector('#medInfo .early');
  await audit('Medicine, too soon');
  await page.click('#sheet button[type="submit"]'); await page.waitForSelector('#dialogWrap:not([hidden])');
  await audit('Medicine, the question');
  await page.click('#dialog [data-yes]'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  await audit('Home with a medicine limit');

  await tab('plan', '.plan .prow, #startNow');
  if (await page.locator('#startNow').count()) { await page.click('#startNow'); await page.waitForSelector('.plan .prow'); }
  await audit('Plan');
  check(await page.evaluate(() => [...document.querySelectorAll('.prow')].every((r) => (r.tagName === 'BUTTON') === [...r.attributes].some((a) => /^data-(add|edit|appt-open)$/.test(a.name)))), 'Plan rows that open nothing are not buttons');
  await sheet('Day start', click('#changeStart'));
  await sheet('Plan settings', click('#adjust'));

  await tab('history', '.row[data-edit]');
  await audit('History');
  check(await page.evaluate(() => document.querySelectorAll('#hist [role="heading"]').length >= 2), 'History has a heading for each day');
  for (const [name, type] of [['Edit bottle', 'feed'], ['Edit diaper', 'diaper'], ['Edit nursing', 'nursing'], ['Edit pumping', 'pumping'], ['Edit growth', 'growth'], ['Edit medicine', 'medicine'], ['Edit temperature', 'temp'], ['Edit bath', 'bath'], ['Edit note', 'note']]) {
    await sheet(name, click(`.row[data-t="${type}"]`), '#sheet form');
  }
  await sheet('Edit solids', click('.row[data-t="solids"]'), '#sheet .i-ate');
  await sheet('Edit sleep with a wake', click(`.row[data-edit="${nap.id}"]`), '#sheet .wake-row');
  // focus comes back to the row that was edited, though the list is drawn again after the save
  await page.focus(`.row[data-edit="${nap.id}"]`); await key('Enter');
  await page.waitForSelector('#sheet textarea[name="note"]');
  await page.fill('#sheet textarea[name="note"]', 'in the car');
  await page.focus('#sheet button[type="submit"]'); await key('Enter');
  await closed();
  await page.waitForFunction((id) => document.activeElement?.dataset.edit === String(id), nap.id, { timeout: 3000 }).catch(() => {});
  check(await page.evaluate((id) => document.activeElement?.dataset.edit === String(id) && document.activeElement.isConnected, nap.id), 'after saving an edit, focus is on that entry\'s row in the redrawn list');
  await page.focus('[data-filter="diaper"]'); await key('Enter');
  await page.waitForSelector('.row[data-edit]');
  check(await page.evaluate(() => document.activeElement?.dataset.filter === 'diaper' && document.activeElement.getAttribute('aria-pressed') === 'true'), 'choosing a filter keeps focus on it');
  await page.click('[data-filter="all"]');

  // deleting: Undo is said, and Recently deleted can be used
  await page.waitForSelector('.row[data-t="bath"]');
  await page.click('.row[data-t="bath"]'); await page.waitForSelector('#sheet [data-del]'); await page.click('#sheet [data-del]');
  await closed();
  await page.waitForSelector('#toast:not([hidden]) button');
  await sleep(150);
  check(/deleted\. Undo is available/.test(await page.evaluate(() => document.getElementById('live').textContent)), 'after a delete, the message and its Undo are said');
  await page.waitForSelector('#binOpen');
  await sheet('Recently deleted', click('#binOpen'), '#sheet .bin-row');
  await page.click('#binOpen'); await page.waitForSelector('#sheet [data-undelete]');
  check(/^Restore Bath, /.test(await page.getAttribute('#sheet [data-undelete]', 'aria-label')), 'each Restore button says which entry it restores');
  await page.focus('#sheet [data-undelete]'); await key('Enter');
  await page.waitForSelector('#bin .empty');
  check(await page.evaluate(() => document.querySelector('#sheet').contains(document.activeElement)), 'after restoring, focus is still inside the sheet');
  await key('Escape'); await closed();

  await tab('summary', '#trends svg');
  await audit('Summary');
  const alts = await page.evaluate(() => [...document.querySelectorAll('#trends svg')].map((s) => s.getAttribute('aria-label')));
  check(alts.length === 3 && alts.every((a) => /per day, last 7 days\..*Today so far: \d/.test(a)), 'each chart is described in words: ' + JSON.stringify(alts[0]));
  await page.focus('#prevDay'); await key('Enter');
  await page.waitForFunction(() => document.activeElement?.id === 'prevDay' && document.activeElement.isConnected, null, { timeout: 3000 }).catch(() => {});
  check(await isActive('#prevDay'), 'going to the day before keeps focus on that button');
  await sleep(120);
  check(await page.evaluate(() => document.getElementById('live').textContent === 'Yesterday'), 'and the new day is said');

  // Settings: a menu, and a page behind each line of it
  const setPage = async (id, ready) => { await page.click('[data-tab="settings"]'); await page.click(`[data-set="${id}"]`); await page.waitForSelector(ready); };
  await tab('settings', '[data-set]');
  await audit('Settings');
  check(await page.evaluate(() => [...document.querySelectorAll('#units [role="radiogroup"]')].map((g) => g.getAttribute('aria-label')).join() === 'volume,weight,length,Temperature'), 'each pair of units on the Settings tab is a named group');
  await page.focus('[data-set="calories"]'); await key('Enter');
  await page.waitForSelector('#nutrition');
  check(await page.evaluate(() => document.activeElement?.id === 'setTitle' && document.activeElement.textContent === 'Calories'), 'opening a page of Settings puts focus on its title, which is read out');
  await audit('Settings: Calories');
  await page.focus('#setBack'); await key('Enter');
  await page.waitForSelector('[data-set]');
  check(await isActive('[data-set="calories"]'), 'and going back puts it on the line that led there');
  for (const key of ['bottle', 'solids', 'diaper']) {
    await page.evaluate((k) => quickSheet(k), key); await page.waitForSelector('#quickList [data-opt], #quickList p');
    await audit(`Quick options: ${key}`);
    await page.keyboard.press('Escape'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  }
  await setPage('quick', '#quickBottles');
  await audit('Settings: Quick options');
  await page.evaluate(() => { $('[name="qBottles"][value="chosen"]').click(); }); await page.waitForSelector('[data-qb="1"]');
  await page.evaluate(() => { $('[name="qSolids"][value="chosen"]').click(); }); await page.waitForSelector('[data-food]');
  await audit('Settings: Quick options, chosen');
  await page.evaluate(() => { $('[name="qBottles"][value="auto"]').click(); $('[name="qSolids"][value="auto"]').click(); });
  await page.waitForFunction(() => !document.querySelector('[data-qb], [data-food]'));
  await setPage('reminders', '#pet');
  await audit('Settings: Reminders');
  // what only the iPhone app shows, with the app stood in for
  await page.evaluate(() => {
    window.webkit = { messageHandlers: { bt: { postMessage: async (m) => (m.type === 'getLockScreen' ? { sleep: true, nursing: true, from: '19:00', until: '06:00', allowed: false }
      : { permission: 'ask', rinse: true, bath: true, feed: false, medicine: true, pet: true }) } } };
    render();
  });
  await page.waitForSelector('#nAllow'); await page.waitForSelector('#lockSettings');
  await audit('Settings: Reminders in the iPhone app');
  await page.evaluate(() => { delete window.webkit; render(); });
  await setPage('data', '#importBtn');
  await audit('Settings: Data and backups');
  await tab('settings', '[data-baby]');
  await sheet('Edit baby', click('[data-baby]'), '#sheet input[name="birth"]');
  await sheet('Delete baby (typed question)', async () => { await page.click('[data-baby]'); await page.click('#delBaby'); }, '#typedName');
  await sheet('Phone app', click('[data-set="phone"]'), '#sheet .sheet-foot');
  await setPage('calories', '#foodsBtn');
  await sheet('Solid foods', click('#foodsBtn'));
  await sheet('Edit a food', async () => { await page.click('#foodsBtn'); await page.click('#sheet [data-food]'); }, '#foodForm');
  await setPage('data', '#importBtn');
  await sheet('Import', click('#importBtn'));
  await sheet('Import list', async () => {
    await page.click('#importBtn');
    await page.setInputFiles('#impFile', { name: 'log.csv', mimeType: 'text/csv', buffer: Buffer.from('type,start,end,duration_min,amount,unit,subtype,details,length,head,note\nfeed,2024-03-01 08:15,,,4,oz,formula,,,,\ndiaper,2024-03-01 09:10,,,,,wet,,,,\nnote,2024-03-02 10:00,,,,,,,,,hello\n') });
    await page.waitForSelector('#impReview:not([disabled])');
    await page.click('#impReview');
  }, '#rvList .scan-row');
  await sheet('Scan notes', click('#scanBtn'), '#sheet .sheet-foot');
  await page.route('**/api/scan', (r) => r.fulfill({ json: { available: true, configured: true } }));
  await sheet('Scan notes: the question', click('#scanBtn'), '#scanAllow');
  await sheet('Scan notes: choose a photo', async () => { await page.click('#scanBtn'); await page.click('#scanAllow'); }, '#scanStop');
  // the time picker on its own, and a dialog over a sheet
  await page.click('[data-tab="home"]');
  await sheet('Time picker', async () => { await page.click('[data-add="bottle"]'); await page.click('#sheet .when-btn'); }, '#dialog [data-wheel]');
  check(seen.length >= 40, `the accessibility tree was read on ${seen.length} screens and sheets, and every button, link and field in it has a name`);
  if (axeSource) check(axeFound.length === 0, `axe finds nothing serious or critical on any of them${axeFound.length ? ':\n     ' + [...new Set(axeFound)].slice(0, 25).join('\n     ') : ''}`);
  else console.log('skip axe-core is not installed: that part was not run');

  // ---------------------------------------------------------------- a form that can't be saved says where
  await page.click('[data-add="bottle"]');
  await page.fill('#sheet input[name="amount"]', ''); // a new bottle starts with the last one's amount
  await page.click('#sheet button[type="submit"]');
  await sleep(150);
  check(await page.evaluate(() => { const i = document.querySelector('#sheet input[name="amount"]'); return i.getAttribute('aria-invalid') === 'true' && document.getElementById(i.getAttribute('aria-describedby'))?.textContent === 'Enter an amount' && document.getElementById('live').textContent === 'Enter an amount'; }), 'a missing amount is said, and tied to the field');
  await page.fill('#sheet input[name="amount"]', '3');
  check(await page.evaluate(() => !document.querySelector('#sheet input[name="amount"]').hasAttribute('aria-invalid')), 'and no longer once something is typed');
  // a changed form is not closed by Escape without a question
  await key('Escape');
  await page.waitForSelector('#dialog .dialog-msg');
  check(/Close without saving/.test(await page.innerText('#dialog .dialog-msg')) && await page.locator('#sheetWrap').isVisible() && await page.evaluate(() => document.querySelector('#dialog').contains(document.activeElement)),
    'Escape on a changed form asks first, and focus is on the question');
  await key('Escape');
  await page.waitForSelector('#dialogWrap', { state: 'hidden' });
  check(await page.locator('#sheetWrap').isVisible() && await page.inputValue('#sheet input[name="amount"]') === '3' && await page.evaluate(() => document.querySelector('#sheet').contains(document.activeElement)),
    'Escape again keeps editing: the form is as it was, with focus back in it');
  await key('Escape'); await page.click('#dialog [data-yes]'); await closed();

  // ---------------------------------------------------------------- a refresh leaves what hasn't changed
  await page.waitForSelector('[data-add="bottle"]');
  await page.evaluate(() => { document.querySelectorAll('#view *').forEach((el) => { el.kept = true; }); });
  await page.focus('[data-add="growth"]');
  await page.evaluate(() => refresh());
  check(await page.evaluate(() => { const all = [...document.querySelectorAll('#view *')]; return all.length > 30 && all.every((el) => el.kept); }), 'a refresh that changes nothing replaces none of Home\'s elements');
  check(await isActive('[data-add="growth"]'), 'and focus stays where it was');
  // something new arrives from another phone: only that part is added
  await post({ type: 'tummy', start: Date.now() - 60e3, end: null });
  await page.evaluate(() => refresh());
  await page.waitForSelector('.card.timer');
  check(await page.evaluate(() => document.querySelector('[data-add="growth"]').kept && document.querySelector('[data-add="bottle"]').kept && !document.querySelector('.card.timer').kept), 'a new timer card is added without replacing the rest');
  check(await isActive('[data-add="growth"]'), 'and focus still stays');
  await page.click('[data-tab="plan"]'); await page.waitForSelector('.plan .prow');
  await page.evaluate(() => { document.querySelectorAll('#view *').forEach((el) => { el.kept = true; }); });
  await page.evaluate(() => refresh());
  check(await page.evaluate(() => { const all = [...document.querySelectorAll('#view *')]; return all.length > 30 && all.every((el) => el.kept); }), 'the same for Plan');

  // ---------------------------------------------------------------- zoom, motion
  const smallFields = () => page.evaluate(() => [...document.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]), select, textarea')].filter((i) => parseFloat(getComputedStyle(i).fontSize) < 16).map((i) => i.outerHTML.slice(0, 90)));
  check(!/maximum-scale|user-scalable/.test(await page.evaluate(() => document.querySelector('meta[name="viewport"]').content)), 'the page can be pinched larger');
  await page.click('[data-tab="settings"]'); await page.waitForSelector('[data-set]');
  const small = await smallFields();
  for (const id of ['calories', 'reminders', 'data']) {
    await page.click('[data-tab="settings"]'); await page.click(`[data-set="${id}"]`); await page.waitForSelector('#setTitle');
    small.push(...await smallFields());
  }
  check(small.length === 0, 'text fields are at least 16px, so an iPhone does not zoom in on them' + (small.length ? ': ' + small : ''));
  const calm = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const q = await calm.newPage();
  await q.addInitScript((id) => localStorage.setItem('babyId', id), baby);
  await q.goto(BASE); await q.waitForSelector('[data-add="bottle"]');
  await q.click('[data-add="bottle"]'); await q.waitForSelector('#sheet form');
  check(await q.evaluate(() => getComputedStyle(document.querySelector('#sheet')).animationName === 'none' && getComputedStyle(document.querySelector('.pulse') || document.body).animationName === 'none'), 'with reduced motion the sheet does not slide and nothing pulses');
  await calm.close();

  const real = errors.filter((e) => !/Enter an amount/.test(e));
  check(real.length === 0, 'no script errors on the pages' + (real.length ? ': ' + real.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
