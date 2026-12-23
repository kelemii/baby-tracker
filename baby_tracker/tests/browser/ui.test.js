// Drives the real screens in a browser against the real server, with a
// database in a temporary folder. Covers what the server tests can't see:
// two phones on one entry, double taps, History past 2,000 entries, edits
// that must not change what wasn't touched, and records that make no sense.
//
// Needs Node and Playwright with Chromium (npm i playwright; npx playwright
// install chromium). Run: node baby_tracker/tests/browser/ui.test.js
const { chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18099, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-ui-'));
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
const sql = (q) => execFileSync('python3', ['-c', `import sqlite3,sys,json\ndb=sqlite3.connect(sys.argv[1]);cur=db.execute(sys.argv[2]);rows=cur.fetchall();db.commit();print(json.dumps(rows))`, path.join(DATA, 'baby_tracker.db'), q]).toString();
const toastText = (page) => page.locator('#toast:not([hidden])').innerText().catch(() => '');

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  const newPage = async () => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.message)); await p.goto(BASE); return p; };
  const A = await newPage();

  // ---- welcome, add a baby with a double tap on Save
  await A.click('#addBaby');
  await A.fill('input[name="name"]', 'Mia');
  await A.evaluate(() => { const f = document.querySelector('#sheet form'); f.requestSubmit(); f.requestSubmit(); });
  await A.waitForSelector('[data-add="bottle"]');
  let st = (await api('GET', 'state')).body;
  check(st.babies.length === 1, 'two taps on Save add one baby');
  const baby = st.babies[0].id;

  // ---- a bottle, Save tapped twice
  await A.click('[data-add="bottle"]');
  await A.fill('input[name="amount"]', '4');
  await A.evaluate(() => { const f = document.querySelector('#sheet form'); f.requestSubmit(); f.requestSubmit(); f.requestSubmit(); });
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  let all = (await api('GET', `entries?baby_id=${baby}`)).body;
  check(all.length === 1 && all[0].data.method === 'bottle', 'three taps on Save log one bottle');

  // ---- sleep timer; start tapped twice
  await A.click('[data-add="sleep"]');
  await A.evaluate(() => { const b = document.querySelector('#tGo'); b.click(); b.click(); });
  await A.waitForSelector('.sleep-timer');
  all = (await api('GET', `entries?baby_id=${baby}&type=sleep`)).body;
  check(all.length === 1 && all[0].end === null, 'two taps on Start start one timer');
  const sleepId = all[0].id;

  // ---- Dad leaves the running sleep's sheet open; Mum logs a wake and a back-asleep on her phone
  await A.click('.sleep-timer .info');
  await A.waitForSelector('#tStop');
  const B = await newPage();
  await B.waitForSelector('[data-wake]');
  await B.click('[data-wake]');
  await B.waitForSelector('[data-resume]');
  await B.click('[data-resume]');
  await B.waitForSelector('[data-wake]');
  let s1 = (await api('GET', `entries?baby_id=${baby}&type=sleep`)).body[0];
  check(s1.data.wakes.length === 1 && s1.data.wakes[0].end != null, 'the second phone logged a wake');
  // Dad taps Stop in the sheet he opened before that
  await A.click('#tStop');
  await A.waitForSelector('.sleep-timer', { state: 'detached' });
  s1 = (await api('GET', `entries?baby_id=${baby}&type=sleep`)).body[0];
  check(s1.end != null && s1.data.wakes.length === 1, 'Stop from a screen that is behind ends the sleep and keeps the wake the other phone logged');
  check(/Sleep ·.*woke 1×/.test(await toastText(A)), 'and says so: ' + JSON.stringify(await toastText(A)));

  // ---- both phones show a running tummy timer; one stops it, then the other taps Stop
  const tum = (await api('POST', 'entries', { baby_id: baby, type: 'tummy', start: Date.now() - 600000, end: null })).body;
  await A.reload(); await B.reload();
  await A.waitForSelector('[data-stop]'); await B.waitForSelector('[data-stop]');
  await B.click('[data-stop]');
  await B.waitForSelector('[data-stop]', { state: 'detached' });
  const ended = (await api('GET', `entries?baby_id=${baby}&type=tummy`)).body[0].end;
  await A.click('[data-stop]');
  await A.waitForSelector('[data-stop]', { state: 'detached' });
  check((await api('GET', `entries?baby_id=${baby}&type=tummy`)).body[0].end === ended, 'a second Stop does not move the end the first one set');
  check(/already ended/.test(await toastText(A)), 'and the second phone is told: ' + JSON.stringify(await toastText(A)));

  // ---- an edit form opened before someone else changed the entry
  const exact = Date.now() - 3 * 3600e3 - 45500; // a time with seconds
  const med = (await api('POST', 'entries', { baby_id: baby, type: 'medicine', start: exact, data: { name: 'Vitamin D', dose: '1 drop', extra: 'kept' } })).body;
  await A.click('[data-tab="history"]');
  await A.waitForSelector(`[data-edit="${med.id}"]`);
  await A.click(`[data-edit="${med.id}"]`);
  await A.waitForSelector('input[name="dose"]');
  await api('PUT', `entries/${med.id}`, { data: { name: 'Vitamin D', dose: '2 drops' } });
  await A.fill('input[name="dose"]', '5 drops');
  await A.click('#sheet button[type="submit"]');
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  let m = (await api('GET', `entries?baby_id=${baby}&type=medicine`)).body[0];
  check(m.data.dose === '2 drops', 'a form opened before someone else\'s change does not overwrite it');
  check(/Someone else just changed this/.test(await toastText(A)), 'and says why: ' + JSON.stringify(await toastText(A)));
  // now up to date: editing only the dose keeps the exact time and fields this form doesn't show
  await api('PUT', `entries/${med.id}`, { data: { name: 'Vitamin D', dose: '2 drops', extra: 'kept' } });
  await A.click('[data-tab="home"]'); await A.click('[data-tab="history"]');
  await A.click(`[data-edit="${med.id}"]`);
  await A.fill('input[name="dose"]', '3 drops');
  await A.click('#sheet button[type="submit"]');
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  m = (await api('GET', `entries?baby_id=${baby}&type=medicine`)).body[0];
  check(m.data.dose === '3 drops' && m.start === exact && m.end === exact && m.data.extra === 'kept', 'an edit keeps the seconds of a time that was not touched, and details the form does not show');

  // ---- a weight in kg is not rounded by an edit
  await api('PUT', 'prefs', { weight: 'kg', volume: 'oz' });
  const g = (await api('POST', 'entries', { baby_id: baby, type: 'growth', start: Date.now() - 7200e3, data: { weight: 3456, length: 51.3 } })).body;
  const bt = (await api('POST', 'entries', { baby_id: baby, type: 'feed', start: Date.now() - 7100e3, data: { method: 'bottle', amount: 150, contents: 'formula' } })).body;
  await A.reload(); await A.click('[data-tab="history"]');
  await A.click(`[data-edit="${g.id}"]`);
  await A.fill('textarea[name="note"]', 'checkup');
  await A.click('#sheet button[type="submit"]');
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  await A.click(`[data-edit="${bt.id}"]`);
  await A.fill('textarea[name="note"]', 'slow');
  await A.click('#sheet button[type="submit"]');
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  const gg = (await api('GET', `entries?baby_id=${baby}&type=growth`)).body[0];
  const bb = (await api('GET', `entries?baby_id=${baby}&type=feed`)).body.find((e) => e.id === bt.id);
  check(gg.data.weight === 3456 && gg.data.length === 51.3 && gg.note === 'checkup', 'adding a note to a weight leaves the weight and length exactly as they were');
  check(bb.data.amount === 150 && bb.note === 'slow', 'adding a note to a bottle leaves the amount exactly as it was');

  // ---- delete, switch baby, Undo: the entry comes back under its own baby
  const other = (await api('POST', 'babies', { name: 'Leo' })).body.id;
  await A.reload(); await A.click('[data-tab="history"]');
  await A.click(`[data-edit="${med.id}"]`);
  await A.click('#sheet [data-del]');
  await A.waitForSelector('#toast button');
  await A.evaluate((id) => { S.babyId = id; }, other);
  await A.click('#toast button');
  await sleep(600);
  check((await api('GET', `entries?baby_id=${other}`)).body.length === 0 && (await api('GET', `entries?baby_id=${baby}&type=medicine`)).body.length === 1, 'Undo after switching baby puts the entry back under its own baby');

  // ---- History with more entries than one request returns
  const big = (await api('POST', 'babies', { name: 'Busy' })).body.id;
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const items = [];
  for (let d = 1; d <= 20; d++) for (let i = 0; i < 400; i++) items.push({ type: 'diaper', start: day0.getTime() - d * 86400e3 + 60000 + i * 60000, data: { kind: i % 2 ? 'wet' : 'dirty' } });
  const imp = (await api('POST', 'import', { baby_id: big, entries: items })).body;
  const from7 = day0.getTime() - 6 * 86400e3;
  const in7 = items.filter((e) => e.start >= from7).length;
  await A.evaluate((id) => { localStorage.setItem('babyId', id); }, big);
  await A.reload(); await A.click('[data-tab="history"]');
  await A.waitForSelector('.row[data-edit]');
  let rows = await A.locator('.row[data-edit]').count();
  check(imp.added === items.length && in7 > 2000 && rows === in7, `History shows all ${in7} entries of the last 7 days (was cut at 2000): ${rows}`);
  await A.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const y = await A.evaluate(() => window.scrollY);
  await A.click('#more');
  await A.waitForFunction((n) => document.querySelectorAll('.row[data-edit]').length > n, rows);
  const rows2 = await A.locator('.row[data-edit]').count();
  const in14 = items.filter((e) => e.start >= from7 - 7 * 86400e3).length;
  check(rows2 === in14 && (await A.evaluate(() => window.scrollY)) >= y - 5, `"Show older" adds the next week (${rows2} of ${in14}) and keeps the place on the page`);
  await A.click('[data-filter="sleep"]');
  await A.waitForSelector('#hist .empty');
  check(true, 'a filter with nothing in it says so');

  // ---- values that could only come from another phone or a newer version
  await A.evaluate((id) => { localStorage.setItem('babyId', id); }, baby);
  const now = Date.now();
  sql(`INSERT INTO entries (baby_id,type,start,end,data,created_at,updated_at) VALUES (${baby},'"><img src=x onerror=window.pwned=1>',${now - 1000},${now - 1000},'{}',1,1)`);
  sql(`INSERT INTO entries (baby_id,type,start,end,data,created_at,updated_at) VALUES (${baby},'pumping',${now - 2000},NULL,'{"ml":90}',1,1)`);
  sql(`INSERT INTO entries (baby_id,type,start,end,data,created_at,updated_at) VALUES (${baby},'sleep',${now - 9000000},${now - 8000000},'{"wakes":[null,{"start":"x"},{"start":${now - 8500000},"end":${now - 8400000}}]}',1,1)`);
  sql(`UPDATE babies SET settings='{"naps":"<img src=x onerror=window.pwned=1>","feed_interval":0,"solid_meals":"constructor","wake_window":"<b>","bedtime":"<i>x</i>","rinse_after":-5,"wake_today":{"date":"${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')}","time":"07:00"}}' WHERE id=${baby}`);
  sql(`INSERT OR REPLACE INTO settings (key,value) VALUES ('prefs','{"volume":"<img src=x onerror=window.pwned=1>","weight":"lb","length":"in","temp":"F"}')`);
  await A.reload();
  await A.waitForSelector('[data-add="bottle"]', { timeout: 5000 }).catch(() => {});
  check(await A.locator('[data-add="bottle"]').count() === 1 && await A.locator('.card.timer').count() >= 1, 'Home still shows with a running entry of an unknown kind and broken records in the log');
  await A.click('[data-tab="history"]');
  await A.waitForSelector('.row[data-edit]', { timeout: 5000 }).catch(() => {});
  check(await A.locator('.row[data-edit]').count() >= 5, 'History still shows');
  await A.click('[data-tab="plan"]');
  const planOK = await A.waitForSelector('.plan .prow', { timeout: 5000 }).then(() => true, () => false);
  check(planOK, 'Plan is built (no endless loop) from settings that make no sense');
  await A.click('[data-tab="summary"]');
  await A.waitForSelector('.stat-grid', { timeout: 5000 }).catch(() => {});
  check(await A.locator('.stat-grid').count() === 1, 'Summary still shows');
  await A.click('[data-tab="settings"]');
  await sleep(300);
  let settingsImg = await A.locator('img[src="x"]').count();
  for (const id of ['family', 'prefs', 'reminders', 'data']) { await A.click('[data-tab="settings"]'); await A.click(`[data-set="${id}"]`); await sleep(200); settingsImg += await A.locator('img[src="x"]').count(); }
  check(settingsImg === 0 && !(await A.evaluate(() => window.pwned)), 'nothing from those records became part of the page (the Settings menu and each of its pages)');
  const strayImg = [];
  for (const tab of ['home', 'plan', 'history', 'summary']) { await A.click(`[data-tab="${tab}"]`); await sleep(400); strayImg.push(await A.locator('img[src="x"], #view i:text-is("x")').count()); }
  check(strayImg.every((c) => c === 0), 'on any tab');
  // the unknown-kind entries can be opened and deleted
  await A.click('[data-tab="history"]');
  await A.waitForSelector('.row[data-edit]');
  const before = (await api('GET', `entries?baby_id=${baby}`)).body.length;
  await A.locator('.row[data-edit]', { hasText: 'onerror' }).first().click();
  await A.click('#sheet [data-del]');
  await sleep(500);
  check((await api('GET', `entries?baby_id=${baby}`)).body.length === before - 1, 'an entry of an unknown kind can be opened and deleted');

  // ---- a food called __proto__ (typed through the normal form)
  await api('POST', 'entries', { baby_id: baby, type: 'feed', start: Date.now() - 5000, data: { method: 'solids', items: [{ name: '__proto__', kcal: 55 }, { name: 'constructor', kcal: 9 }], kcal: 64 } });
  await A.click('[data-tab="home"]');
  await A.click('[data-add="solids"]');
  await sleep(800);
  check(await A.evaluate(() => ({}).kcal === undefined && ({}).week === undefined), 'a food named __proto__ does not leak into every other object');
  await A.keyboard.press('Escape');
  check(await A.locator('#sheetWrap').isHidden(), 'Escape closes a sheet');

  // ---- the server goes away
  await A.click('[data-tab="home"]');
  await A.waitForSelector('[data-stop]');
  srv.kill(); await sleep(300);
  await A.click('[data-stop]');
  await sleep(700);
  check(/Can't reach the server/.test(await toastText(A)), 'a tap that could not be saved says so: ' + JSON.stringify(await toastText(A)));
  const C = await ctx.newPage();
  await C.goto(BASE).catch(() => {});
  await startServer();
  const real = errors.filter((e) => !/already ended|Can't reach the server/.test(e)); // those two are shown to the person, as tested above
  check(real.length === 0, 'no script errors on the pages' + (real.length ? ': ' + real.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
