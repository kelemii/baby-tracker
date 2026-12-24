// Medicine timing, through the real screens in a browser against the real server (a
// database in a temporary folder): "last given", the limit someone typed, the question
// when a dose is sooner than that, and how fresh the log on screen is.
//
// Run: node baby_tracker/tests/browser/medicine.test.js
// With SHOTS=<folder> it also saves pictures of the screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18093, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-med-'));
const SHOTS = process.env.SHOTS;
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}
const api = async (method, p, body) => {
  const r = await fetch(BASE + 'api/' + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const text = (page, sel) => page.locator(sel).first().innerText().then((t) => t.replace(/\s+/g, ' ').trim()).catch(() => '');
// a time zone where it is between 2 and 3 in the afternoon now, so "today" holds the hours before
const zone = (() => { let off = 14 - new Date().getUTCHours(); if (off < -12) off += 24; return `Etc/GMT${off > 0 ? '-' : '+'}${Math.abs(off)}`; })();

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, timezoneId: zone, deviceScaleFactor: SHOTS ? 2 : 1, colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light' });
  const errors = [];
  const now = Date.now(), M = 60000, H = 60 * M;
  const baby = (await api('POST', 'babies', { name: 'Mia' })).body.id;
  const add = async (name, start, dose, id = baby) => (await api('POST', 'entries', { baby_id: id, type: 'medicine', start, data: { name, dose } })).body;
  const list = async () => (await api('GET', `entries?baby_id=${baby}&type=medicine`)).body;
  const settings = async () => (await api('GET', 'state')).body.babies.find((b) => b.id === baby).settings;
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const closed = () => page.waitForSelector('#sheetWrap', { state: 'hidden' });
  const open = async (sel = '[data-add="medicine"]') => { await page.click(sel); await page.waitForSelector('#sheet form [name="name"]'); };
  const fresh = async () => { await page.reload(); await page.waitForSelector('.log-big'); };
  const submit = () => page.click('#sheet button[type="submit"]');
  const setTime = (ms) => page.evaluate((v) => { const i = document.querySelector('#sheet input[name="start"]'); i.value = toInput(v); i.dispatchEvent(new Event('change', { bubbles: true })); }, ms);
  const dialog = () => page.waitForSelector('#dialogWrap:not([hidden])').then(() => text(page, '.dialog-msg'));

  await page.goto(BASE); await page.waitForSelector('.log-big');
  check(await page.locator('.med-card').count() === 0, 'with no medicine logged, Home shows nothing about it');

  // ---------------------------------------------------------------- the first dose, with a limit
  await open();
  check(await page.inputValue('[name="hours"]') === '' && await page.locator('#medRemind').isHidden() && /doesn't suggest/.test(await text(page, '.med-set')), 'no number is suggested for the limit');
  await page.fill('[name="name"]', 'Tylenol');
  check(/No dose with this name/.test(await text(page, '#medInfo')), 'a name not logged before says so');
  await page.fill('[name="dose"]', '2.5 ml'); await page.fill('[name="hours"]', '6');
  await page.check('[name="remind"]');
  await setTime(now - 2 * H - 5 * M);
  await submit(); await closed();
  check((await list()).length === 1 && JSON.stringify(await settings()) === '{"med:tylenol":{"hours":6,"remind":true}}', 'the dose and the limit are saved');
  const home = await text(page, '.med-card');
  check(/Tylenol last given 2h \dm ago · 2.5 ml Your 6h limit: until \d/.test(home) && /Up to date at/.test(home), 'Home says when it was last given, the limit, and how fresh that is: ' + home);
  await shot('med-home');

  // ---------------------------------------------------------------- sooner than the limit
  await open('[data-med="tylenol"]');
  check(await page.inputValue('[name="name"]') === 'Tylenol' && await page.inputValue('[name="dose"]') === '' && await page.inputValue('[name="hours"]') === '6', 'a tap on it opens the form for it, and the dose is left to type');
  const info = await text(page, '#medInfo');
  check(/Last given 2h \dm ago/.test(info) && /2.5 ml/.test(info) && /Sooner than your limit/.test(info), 'the form warns at once: ' + info);
  await shot('med-early');
  await submit();
  let msg = await dialog();
  check(/Tylenol is already logged at .*\(2.5 ml\), 2h \dm before this one. That is sooner than the 6h you set. Log it anyway\?/.test(msg), 'and saving asks: ' + msg);
  await shot('med-ask');
  await page.click('#dialog [data-no]'); await sleep(200);
  check((await list()).length === 1 && await page.locator('#sheet form').count() === 1, 'Go back logs nothing and keeps the form');
  await submit(); await dialog(); await page.click('#dialog [data-yes]'); await closed();
  check((await list()).length === 2, 'Log it logs it');

  // a dose someone else logged after this page last looked
  await api('DELETE', `entries/${(await list())[0].id}`);
  await fresh(); await open();
  await page.fill('[name="name"]', '  TYLENOL ');
  check(await page.inputValue('[name="hours"]') === '6', 'the limit is found however the name is written');
  await setTime(now + 0);
  await api('PUT', `entries/${(await list())[0].id}`, { start: now - 10 * H });
  await add('Tylenol', now - 30 * M, '5 ml');
  await submit(); msg = await dialog();
  check(/\(5 ml\), \d+m before/.test(msg), 'a dose logged on another phone meanwhile is found when saving: ' + msg);
  await page.click('#dialog [data-no]');
  await setTime(now - 3 * H); await submit(); msg = await dialog();
  check(/after this one/.test(msg), 'so is one after it, when a dose is added late: ' + msg);
  await page.click('#dialog [data-no]');
  // far enough from both, and another medicine: nothing is asked
  await page.fill('[name="name"]', 'Vitamin D');
  check(await page.inputValue('[name="hours"]') === '', 'another medicine does not take over the limit');
  await submit(); await closed();
  check((await list()).length === 3 && !('med:vitamin d' in await settings()), 'a medicine without a limit is saved without a question');

  // ---------------------------------------------------------------- editing
  const vit = (await list()).find((e) => e.data.name === 'Vitamin D'), tyl = (await list()).find((e) => e.data.dose === '5 ml');
  const edit = async (id) => { await page.click('[data-tab="home"]'); await page.click('[data-tab="history"]'); await page.click(`.row[data-edit="${id}"]`); await page.waitForSelector('#sheet form'); };
  await edit(tyl.id);
  await page.fill('textarea[name="note"]', 'fever'); await submit(); await closed();
  check((await list()).find((e) => e.id === tyl.id).note === 'fever', 'a note on a dose asks nothing');
  await edit(tyl.id);
  await page.fill('[name="hours"]', '0'); await submit(); await sleep(200);
  check(/from 0.25 up to 336/.test(await text(page, '#toast')), 'a limit of nothing is refused');
  await page.fill('[name="hours"]', ''); await submit(); await closed();
  check(!('med:tylenol' in await settings()), 'an emptied limit is removed');
  await edit(vit.id);
  await page.fill('[name="hours"]', '24'); await page.uncheck('[name="remind"]').catch(() => {}); await submit(); await closed();
  check(JSON.stringify((await settings())['med:vitamin d']) === '{"hours":24,"remind":false}', 'a limit can be set from an earlier dose');
  await page.click('[data-tab="home"]');
  await api('PUT', `entries/${vit.id}`, { start: now - 25 * H });
  await fresh();
  check(!/Vitamin D/.test(await text(page, '.med-card')), 'given over a day ago and past its limit, it leaves Home');
  await api('PUT', `schedule/${baby}`, { 'med:vitamin d': { hours: 48 } }); await fresh();
  check(/Vitamin D.*Your 48h limit: until/.test(await text(page, '.med-card')), 'unless its limit is longer');
  await api('PUT', `schedule/${baby}`, { 'med:vitamin d': { hours: 24 } }); await api('PUT', `entries/${vit.id}`, { start: now - 24.5 * H + 45 * M });
  await fresh();
  await api('PUT', `schedule/${baby}`, { 'med:vitamin d': { hours: 20 } }); await fresh();
  check(/Your 20h limit passed at/.test(await text(page, '.med-card')), 'and says when a limit has passed');

  // if the limit cannot be saved, the dose is not logged either (so trying again can't log it twice)
  await open(); await page.fill('[name="name"]', 'Iron'); await page.fill('[name="hours"]', '12');
  await page.route('**/api/schedule/*', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"no luck"}' }));
  const before = (await list()).length;
  await submit(); await sleep(300);
  check((await list()).length === before && await page.locator('#sheet form').count() === 1 && /no luck/.test(await text(page, '#toast')), 'a limit that cannot be saved stops the whole save');
  await page.unroute('**/api/schedule/*');
  await page.evaluate(() => { const f = document.querySelector('#sheet form'); f.requestSubmit(); f.requestSubmit(); }); await closed();
  check((await list()).filter((e) => e.data.name === 'Iron').length === 1, 'and a double tap then logs it once');

  // ---------------------------------------------------------------- how fresh, on the iPhone app
  const ages = await page.evaluate(() => {
    const keep = { local: S.local, sync: S.sync, syncedAt: S.syncedAt }, out = [];
    for (const v of [{ sync: 'Backed up', syncedAt: Date.now() - 4 * MIN }, { sync: 'Backed up', syncedAt: Date.now() - 3 * HOUR }, { sync: 'Not backed up to iCloud yet', syncedAt: 0 }, { sync: 'Signed out of iCloud. Your log is still on this iPhone.', syncedAt: Date.now() }]) { Object.assign(S, { local: true }, v); out.push(syncAge()); }
    Object.assign(S, keep); return out;
  });
  check(!ages[0].old && /last synced 4m ago/.test(ages[0].text) && ages[1].old && /3h 0m ago.*may be missing/.test(ages[1].text) && ages[2].old && ages[3].old && /iCloud is off/.test(ages[3].text), 'the iPhone app says when it last synced, and warns when that is long ago: ' + JSON.stringify(ages.map((a) => a.text)));

  // ---------------------------------------------------------------- who may only add
  await page.evaluate(() => { baby().addonly = true; openAdd('medicine'); });
  check(await page.locator('[name="hours"]').count() === 0, 'someone who may only add cannot change a limit');
  await page.evaluate(() => { baby().settings['med:iron'] = { hours: 12, remind: false }; });
  await page.fill('[name="name"]', 'Iron');
  check(/Sooner than your limit/.test(await text(page, '#medInfo')), 'but is warned by it');
  await submit(); await dialog(); await page.click('#dialog [data-no]');
  await page.click('#sheet [data-close]'); await closed();

  // ---------------------------------------------------------------- names that are markup
  await add('<img src=x onerror="window.pwned=1">', now - M, '<b>1</b>');
  await fresh(); await open();
  await page.locator('[data-medpick]', { hasText: '<img' }).click();
  check(!(await page.evaluate(() => window.pwned)) && await page.locator('.med-card img, #sheet img, #medInfo b b').count() === 0, 'a name or dose with markup is shown as text');
  check(await page.locator('[data-medpick].sel').count() === 1, 'a recent medicine is picked with one tap');
  await page.click('#sheet [data-close]'); await closed();
  await page.setViewportSize({ width: 320, height: 640 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Home fits the smallest iPhone');
  await shot('med-320');

  // ---------------------------------------------------------------- a limit set on another phone while the form is open
  await api('PUT', `schedule/${baby}`, { 'med:gripe water': null });
  await add('Gripe water', Date.now() - H, '1 ml');
  await fresh(); await open(); await page.fill('[name="name"]', 'Gripe water');
  await api('PUT', `schedule/${baby}`, { 'med:gripe water': { hours: 5, remind: true } });
  await page.evaluate(() => loadState());
  await submit();
  const asked = await Promise.race([dialog(), closed().then(() => 'saved without asking')]);
  check(/sooner than the 5h you set/.test(asked), 'a limit that came in while the form was open counts: ' + asked);
  check(JSON.stringify((await settings())['med:gripe water']) === '{"hours":5,"remind":true}', 'and is not removed');

  check(errors.length === 0, 'no script errors on the pages' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
