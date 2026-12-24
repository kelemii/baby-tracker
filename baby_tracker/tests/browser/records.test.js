// Vaccine records and milestones, through the real screens in a browser against the
// real server (a database in a temporary folder): the lists, adding several from one
// visit, the pick list, editing, Undo, History, another time zone, CSV.
//
// Run: node baby_tracker/tests/browser/records.test.js
// With SHOTS=<folder> it also saves pictures of the screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18092, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-rec-'));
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
  const now = Date.now();
  const baby = (await api('POST', 'babies', { name: 'Mia', birth: '2026-01-10' })).body.id;
  const list = async (type) => (await api('GET', `entries?baby_id=${baby}&from=0&type=${type}`)).body;
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const closed = () => page.waitForSelector('#sheetWrap', { state: 'hidden' });
  const openList = async (type) => { await page.click('[data-add="more"]'); await page.click(`[data-records="${type}"]`); await page.waitForSelector('#recAdd'); };
  const form = () => page.waitForSelector('#sheet form [name="date"]');
  const submit = () => page.click('#sheet button[type="submit"]');
  const rows = () => page.evaluate(() => [...document.querySelectorAll('#sheet [data-rec]')].map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
  const today = await (async () => { await page.goto(BASE); await page.waitForSelector('.log-big'); return page.evaluate(() => dayOf(Date.now())); })();

  // ---------------------------------------------------------------- vaccines
  await openList('vaccine');
  check(/No vaccines recorded yet/.test(await text(page, '#sheet')) && /doesn't know which vaccines are due/.test(await text(page, '#sheet')), 'the list starts empty, and says it knows no schedule');
  await page.click('#recAdd'); await form();
  check(await page.locator('#sheet .chip').count() === 0, 'no vaccine is suggested');
  await submit(); await sleep(200);
  check(/Enter the vaccine/.test(await text(page, '#toast')) && await page.inputValue('[name="date"]') === today, 'a name is needed; the date starts at today');
  await page.fill('[name="name"]', 'DTaP'); await page.fill('[name="date"]', '2099-01-01'); await submit(); await sleep(200);
  check(/in the future/.test(await text(page, '#toast')) && (await list('vaccine')).length === 0, 'a date in the future is refused');
  await page.fill('[name="date"]', '2026-03-14'); await page.fill('[name="dose"]', '1st'); await page.fill('[name="provider"]', 'Main St Pediatrics'); await page.fill('[name="lot"]', 'A1234');
  await shot('vaccine-form');
  await page.click('#vAgain');
  await page.waitForFunction(() => document.querySelector('#sheet [name="name"]')?.value === '' && document.querySelector('#sheet [name="provider"]')?.value === 'Main St Pediatrics');
  check(await page.inputValue('[name="date"]') === '2026-03-14' && await page.inputValue('[name="lot"]') === '', 'the next one from the same visit keeps the day and the provider, not the lot');
  await page.fill('[name="name"]', 'Hib'); await page.press('[name="name"]', 'Enter');
  await page.waitForSelector('#recAdd');
  let v = await list('vaccine');
  check(v.length === 2 && JSON.stringify(v.find((e) => e.data.name === 'DTaP').data) === '{"name":"DTaP","dose":"1st","date":"2026-03-14","provider":"Main St Pediatrics","lot":"A1234"}' && !('lot' in v.find((e) => e.data.name === 'Hib').data), 'both are saved, with only what was filled in');
  await page.click('#recAdd'); await form();
  await page.click('[data-fill="name"][data-v="DTaP"]'); await page.click('[data-fill="provider"]');
  await page.fill('[name="dose"]', '2nd'); await page.fill('[name="date"]', '2026-05-14');
  await submit(); await page.waitForSelector('#recAdd');
  const r = await rows();
  check(r.length === 3 && /DTaP 2nd · Main St Pediatrics May 14, 2026/.test(r[0]) && r.slice(1).every((t) => /Mar 14, 2026/.test(t)) && r.some((t) => /1st · Main St Pediatrics · lot A1234/.test(t)), 'the list has the newest first, with dose, provider, lot and date: ' + JSON.stringify(r));
  await shot('vaccine-list');
  // editing goes back to the list; the day that isn't touched keeps its exact moment
  const first = (await list('vaccine')).find((e) => e.data.lot);
  await page.click(`[data-rec="${first.id}"]`); await form();
  await page.fill('textarea[name="note"]', 'left leg'); await page.fill('[name="lot"]', ''); await submit(); await page.waitForSelector('#recAdd');
  let now1 = (await list('vaccine')).find((e) => e.id === first.id);
  check(now1.note === 'left leg' && now1.start === first.start && !('lot' in now1.data), 'an edit is saved, and an emptied field is gone');
  await page.click('#toast button'); await page.waitForFunction(() => /lot A1234/.test(document.querySelector('#sheet').innerText));
  check((await list('vaccine')).find((e) => e.id === first.id).data.lot === 'A1234', 'Undo puts it back, and the open list shows that');
  await page.click(`[data-rec="${first.id}"]`); await form(); await page.click('[data-del]'); await page.waitForSelector('#recAdd');
  check((await rows()).length === 2, 'a deleted one leaves the list');
  await page.click('#toast button'); await page.waitForFunction(() => document.querySelectorAll('#sheet [data-rec]').length === 3);
  check(true, 'and Undo brings it back into it');
  await page.click('#sheet [data-close]'); await closed();

  // ---------------------------------------------------------------- milestones
  await openList('milestone'); await page.click('#recAdd'); await form();
  const picks = await page.evaluate(() => [...document.querySelectorAll('#sheet .chip')].map((c) => c.textContent));
  check(picks.includes('First smile') && !/month|week|\bage\b|expected/i.test(await text(page, '#sheet')), 'the pick list has no ages');
  await page.click('[data-v="First smile"]'); await page.fill('[name="date"]', '2026-02-20');
  await shot('milestone-form');
  await submit(); await page.waitForSelector('#recAdd');
  await page.click('#recAdd'); await form();
  check(await page.locator('[data-v="First smile"]').count() === 0 && await page.locator('[data-v="First laugh"]').count() === 1, 'one that is noted leaves the pick list');
  await page.fill('[name="name"]', 'Met grandpa'); await page.fill('[name="date"]', '2026-06-12'); await submit(); await page.waitForSelector('#recAdd');
  const m = await rows();
  check(/^🌟 Met grandpa at \d+ months.* Jun 12, 2026$/.test(m[0]) && /^🌟 First smile at 5 weeks, 6 days Feb 20, 2026$/.test(m[1]), 'the list says how old the baby was: ' + JSON.stringify(m));
  await shot('milestone-list');
  await page.click('#sheet [data-close]'); await closed();

  // ---------------------------------------------------------------- History, another time zone, Recently deleted
  await api('POST', 'entries', { baby_id: baby, type: 'milestone', start: now, data: { name: 'Crawls', date: today } });
  await api('POST', 'entries', { baby_id: baby, type: 'vaccine', start: now, data: { name: '<img src=x onerror="window.pwned=1">', date: today } });
  await page.click('[data-tab="history"]'); await page.click('[data-filter="other"]'); await page.waitForSelector('#hist .row');
  const h = await page.evaluate(() => [...document.querySelectorAll('#hist .row')].map((x) => x.innerText.replace(/\s+/g, ' ').trim()));
  check(h.length === 2 && h.some((t) => /^🌟 Crawls Milestone · at \d+ months/.test(t)) && !h.some((t) => /\d:\d\d/.test(t)), 'History shows them under their day, without a time: ' + JSON.stringify(h));
  check(!(await page.evaluate(() => window.pwned)), 'a name with markup is shown as text');
  await page.locator('#hist .row', { hasText: 'Crawls' }).click(); await form();
  await page.fill('textarea[name="note"]', 'x'); await submit(); await closed();
  check((await list('milestone')).find((e) => e.data.name === 'Crawls').note === 'x', 'they can be edited from there');
  await api('DELETE', `entries/${(await list('milestone')).find((e) => e.data.name === 'First smile').id}`);
  await page.click('[data-tab="home"]'); await page.reload(); await page.waitForSelector('.log-big');
  await page.click('[data-tab="history"]'); await page.click('#binOpen'); await page.waitForSelector('.bin-row');
  check(/First smile Milestone · at 5 weeks, 6 days Feb 20, 2026 Deleted/.test(await text(page, '#bin')), 'Recently deleted shows the date');
  const far = await browser.newContext({ timezoneId: 'Pacific/Kiritimati', viewport: { width: 320, height: 640 } });
  const p2 = await far.newPage(); await p2.goto(BASE); await p2.waitForSelector('.log-big');
  await p2.click('[data-add="more"]');
  check(await p2.evaluate(() => document.querySelector('#sheet').scrollWidth <= innerWidth && [...document.querySelectorAll('#sheet .action')].every((a) => a.scrollWidth <= a.clientWidth + 1)), 'More fits the smallest iPhone');
  await p2.click('[data-records="vaccine"]'); await p2.waitForSelector('[data-rec]');
  check(/May 14, 2026/.test(await text(p2, '#sheet')), 'the day is the same on a phone on the other side of the world');
  await far.close();

  // ---------------------------------------------------------------- a day kept in another time zone, and averages
  const trip = await browser.newContext({ timezoneId: 'Pacific/Kiritimati' }), p3 = await trip.newPage();
  await p3.goto(BASE); await p3.waitForSelector('.log-big');
  const under = await p3.evaluate(async () => {
    const date = dayOf(addDays(startOfDay(Date.now()), -2)); // entered at noon in Hawaii, which is noon of the next day here
    const made = await api('POST', 'entries', { baby_id: S.babyId, type: 'vaccine', start: Date.parse(`${date}T12:00:00-10:00`), data: { name: 'Far away', date } });
    S.tab = 'history'; S.histFilter = 'all'; await renderHistory();
    const day = [...document.querySelectorAll('#hist .day')].find((d) => d.innerText.includes('Far away'));
    await api('DELETE', `entries/${made.id}`);
    return [day.querySelector('.day-h b').textContent, dayLabel(startOfDay(noonOf(date)))];
  });
  check(under[0] === under[1], 'History puts it under its own day in another time zone: ' + JSON.stringify(under));
  const avg = await p3.evaluate(() => {
    const today = startOfDay(Date.now()), at = (d) => addDays(today, -d) + 9 * HOUR;
    const fed = [1, 2].map((d) => ({ id: d, type: 'feed', start: at(d), end: at(d), data: { method: 'bottle', amount: 100 } }));
    const old = ['milestone', 'vaccine', 'growth'].map((type, i) => ({ id: 10 + i, type, start: at(20), end: at(20), data: { name: 'x' } }));
    const a = averages([...fed, ...old], today, 30);
    return [a.days, a.feeds, averages(old, today, 30).days];
  });
  check(JSON.stringify(avg) === '[2,1,0]', 'a milestone or vaccine from before the family began logging does not lower the averages: ' + JSON.stringify(avg));
  await trip.close();

  // ---------------------------------------------------------------- CSV
  const parse = (t) => page.evaluate((s) => parseImport(s), t);
  const back = await parse(await (await fetch(`${BASE}api/export.csv?baby_id=${baby}`)).text());
  const again = (await api('POST', 'import', { baby_id: baby, entries: back.entries })).body;
  check(!back.errors.length && again.added === 0 && again.duplicates === back.entries.length && back.entries.length === 6, 'an export reads back as the same entries');
  const tpl = await parse(fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'static', 'import-template.csv'), 'utf8'));
  const tv = tpl.entries.find((e) => e.type === 'vaccine'), tm = tpl.entries.find((e) => e.type === 'milestone');
  check(!tpl.errors.length && JSON.stringify(tv.data) === '{"name":"Name as on the record","dose":"1st","date":"2026-12-01","provider":"Main St Pediatrics","lot":"A1234"}' && tm.data.name === 'First smile', 'the import template reads: ' + JSON.stringify([tpl.errors, tv?.data]));
  const bad = await parse('type,start,details\nvaccine,2026-12-01,\nimmunization,12/1/2026 9:15 AM,MMR');
  check(bad.errors.length === 1 && /vaccine needs a name/.test(bad.errors[0]) && bad.entries[0].data.date === '2026-12-01', 'a row without a name is reported, and a time is left out');

  check(errors.length === 0, 'no script errors on the pages' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
