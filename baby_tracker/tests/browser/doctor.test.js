// The doctor summary, through the real screens in a browser against the real server
// (a database in a temporary folder): choosing days and parts, what is counted, notes,
// the print view, and what the iPhone app is asked for (its answers are played here).
//
// Run: node baby_tracker/tests/browser/doctor.test.js
// With SHOTS=<folder> it also saves pictures of the screens and the PDF there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18091, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-doc-'));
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
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  // print() is only noted here; the page is put on paper with page.pdf()
  await page.addInitScript(() => { window.printed = []; window.print = () => window.printed.push(document.title); });
  await page.goto(BASE);
  const today = await page.evaluate(() => startOfDay(Date.now())), H = 3600e3;
  const at = (daysAgo, h = 0) => page.evaluate(([t, d, x]) => addDays(t, -d) + x * 3600e3, [today, daysAgo, h]);
  const date = async (d) => page.evaluate((ms) => dayOf(ms), await at(d));
  const baby = (await api('POST', 'babies', { name: 'Mia <b>', birth: await date(200) })).body.id;
  const rows = [];
  const add = async (type, d, h, data = {}, more = {}) => { const start = await at(d, h); rows.push({ type, start, end: start + (more.len || 0), data, note: more.note }); };
  // four of the last seven days have feeds; on one of the others only a diaper was logged
  for (const d of [1, 2, 4, 5]) {
    await add('feed', d, 8, { method: 'bottle', amount: 100, contents: 'formula' }, d === 1 ? { note: 'spat up' } : {});
    await add('feed', d, 12, { method: 'bottle', amount: 200, contents: 'formula' });
    await add('diaper', d, 9, { kind: 'mixed', color: 'yellow' });
  }
  await add('diaper', 3, 9, { kind: 'wet' });
  await add('feed', 0, 1, { method: 'solids', items: [], food: 'Pear' });
  await add('sleep', 2, 22, {}, { len: 8 * H }); // a night: 8 h of the day it ends in
  await add('sleep', 7, 22, {}, { len: 4 * H }); // began the evening before the period: all of it is in it
  await add('growth', 40, 10, { weight: 6000 });
  await add('growth', 60, 10, { weight: 5000 });
  await add('growth', 3, 10, { weight: 7000, length: 66 }, { note: 'at home' });
  await add('temp', 2, 19, { value: 38.5 }, { note: 'after a nap' });
  await add('medicine', 2, 19, { name: 'Ibuprofen', dose: '2.5 ml' });
  await add('medicine', 1, 7, { name: 'ibuprofen', dose: '2.5 ml <i>' });
  for (let i = 0; i < 25; i++) await add('medicine', 1 + (i % 5), 6 + i / 10, { name: 'Drops', dose: '1 drop' }, i === 3 ? { note: 'half came out' } : {});
  await add('vaccine', 3, 12, { name: 'MMR', dose: '1st', date: await date(3), provider: 'Main St', lot: 'A1' });
  await add('vaccine', 90, 12, { name: 'Oldvax', date: await date(90) });
  await add('milestone', 2, 12, { name: 'Crawls', date: await date(2) });
  await add('note', 1, 15, {}, { note: 'Private thing' });
  await api('POST', 'import', { baby_id: baby, entries: rows });
  await api('POST', 'appointments', { baby_id: baby, title: 'Checkup', start: await at(20, 9) });
  await api('POST', 'appointments', { baby_id: baby, title: 'Later visit', start: await at(-20, 9) });
  await page.reload(); await page.waitForSelector('.log-big');
  const shot = async (name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const report = () => text(page, '#report');
  const preview = async () => { await page.click('#sheet .primary'); await page.waitForSelector('#report'); };
  const sectionText = (t) => page.evaluate((x) => [...document.querySelectorAll('#report section')].find((s) => s.querySelector('h5').textContent === x)?.innerText.replace(/\s+/g, ' ').trim() ?? null, t);

  // ---------------------------------------------------------------- which day a sleep counts for
  const nights = await page.evaluate(async () => {
    const T = startOfDay(Date.now()), at = (day, h) => { const d = new Date(addDays(T, day)); d.setHours(0, h * 60); return d.getTime(); };
    const z = (a, b, wakes = []) => ({ type: 'sleep', start: at(...a), end: b && at(...b), data: { wakes } });
    const h = (list, day) => daySummary(list, addDays(T, day), addDays(T, day + 1)).sleepMs / HOUR;
    const two = [z([-5, 19.5], [-5, 21]), z([-5, 21.5], [-4, 6]), z([-4, 13], [-4, 14]), z([-4, 19], [-3, 5])];
    const out = {
      day: h(two, -4), evening: h(two, -5), next: h(two, -3), n: daySummary(two, addDays(T, -4), addDays(T, -3)).sleepN,
      early: [h([z([-5, 18.5], [-4, 6])], -5), h([z([-5, 18.5], [-4, 6])], -4), h([z([-5, 18.5], [-5, 23.5])], -5), h([z([-5, 18.5], [-5, 23.5])], -4)],
      small: h([z([-4, 2], [-4, 6])], -4), forgotten: [h([z([-5, 14], [-4, 6])], -5), h([z([-5, 14], [-4, 6])], -4)],
      wake: h([z([-5, 20], [-4, 6], [{ start: at(-5, 22), end: at(-5, 23) }])], -4),
    };
    // Home: a sleep that was over before midnight is only there if the page asks for yesterday too
    const before = [S.todaySleeps.reduce((a, e) => a + asleepOnDay(e, T), 0), S.today.length];
    const e = await api('POST', 'entries', { baby_id: S.babyId, type: 'sleep', start: at(-1, 19.5), end: at(-1, 21), data: {} });
    await refresh();
    out.home = [document.querySelector('.today-strip').innerText.replace(/\s+/g, ' '), before[0], S.today.length - before[1]];
    out.yesterday = daySummary(await entries(addDays(T, -2)), addDays(T, -1), T).sleepMs / HOUR;
    await api('DELETE', `entries/${e.id}`); await refresh();
    return out;
  });
  check(nights.day === 11 && nights.n === 3 && nights.evening === 0 && nights.next === 10, 'a night in two parts and a nap are one day, and the evening after is the next: ' + JSON.stringify(nights));
  check(String(nights.early) === '0,11.5,5,0', 'a bedtime a bit before 7 PM counts for the next day only once it runs past midnight');
  check(nights.small === 4 && String(nights.forgotten) === '10,6' && nights.wake === 9, 'one begun after midnight is that day\'s, a forgotten nap is split, and wakes are left out');
  check(/1h 30m sleep/i.test(nights.home[0]) && nights.home[1] === 0 && nights.home[2] === 0 && nights.yesterday === 8, 'Home counts last evening too, without taking it for one of today\'s entries');

  // ---------------------------------------------------------------- choosing
  await page.click('[data-tab="summary"]'); await page.click('#docOpen'); await page.waitForSelector('#sheet form [name="from"]');
  check(await page.inputValue('[name="from"]') === await date(13) && await page.inputValue('[name="to"]') === await date(0), 'it starts at the last 14 days, today included');
  check(!(await page.isChecked('[name="notes"]')) && await page.isChecked('[name="feeding"]'), 'everything is in except the notes people wrote');
  const chips = await page.evaluate(() => [...document.querySelectorAll('#sheet [data-from]')].map((c) => c.textContent));
  check(chips.length === 4 && /^Since Checkup, /.test(chips[3]), 'the last visit can be chosen as the start: ' + chips.join(' | '));
  await page.click('#sheet [data-from]:last-child');
  check(await page.inputValue('[name="from"]') === await date(20) && await page.getAttribute('#sheet [data-from]:last-child', 'aria-pressed') === 'true', 'and fills in its day');
  await shot('doctor-form');
  const refuse = async (from, to, re, what) => { await page.fill('[name="from"]', from); await page.fill('[name="to"]', to); await page.click('#sheet .primary'); await sleep(150); check(re.test(await text(page, '#toast')) && !(await page.locator('#report').count()), what); };
  await refuse(await date(1), await date(5), /after the last day/, 'days the wrong way round are refused');
  await refuse(await date(400), await date(0), /a year at most/, 'more than a year is refused');
  await refuse(await date(3), '2099-01-01', /in the future/, 'a day in the future is refused');

  // ---------------------------------------------------------------- the report: a week
  await page.click('#sheet [data-from]'); await preview();
  const all = await report();
  check(/^Mia <b> Born .* · \d+ months/.test(all) && /\(7 days\)/.test(all), 'the name, birth date, age and period are at the top: ' + all.slice(0, 120));
  const feeding = await sectionText('Feeding');
  check(/Feeds 2 Bottles 2, 10\.1 oz in all/.test(feeding) && /over the 4 complete days with feeding logged, of 6/.test(feeding), 'averages leave out today and days without a feed, and say so: ' + feeding);
  const diapers = await sectionText('Diapers');
  check(/Changes 1 Wet 1 Dirty 0\.8/.test(diapers) && /5 complete days/.test(diapers) && /Stool colors noted: yellow 4/.test(diapers), 'diapers have their own days: ' + diapers);
  const sl = await sectionText('Sleep');
  check(/Sleep in 24 hours 6h 0m Longest stretch in the period 8h 0m/.test(sl) && /2 complete days/.test(sl) && /the day it ends in/.test(sl), 'a night counts for the day it ends in, also one that began before the period: ' + sl);
  const days = await sectionText('Day by day');
  check(/\(so far\)/.test(days) && !/Nursing/.test(days) && (days.match(/–/g) || []).length > 3, 'each day has a line, and nothing logged is a dash, not a zero');
  const growth = await sectionText('Growth');
  check(/13 lb 3\.6 oz \(6\.00 kg\)/.test(growth) && /before this period/.test(growth) && /\(7\.00 kg\)/.test(growth) && !/5\.00 kg/.test(growth), 'growth has the measurement before the period to compare with: ' + growth);
  check(/101\.3°F/.test(await sectionText('Temperatures')) && !/fever|high|normal/i.test(all), 'a temperature is listed without a word on what it means');
  const meds = await sectionText('Medicines');
  check(/Ibuprofen 2 .*2\.5 ml; .*2\.5 ml <i>/i.test(meds) && /Drops 25 On 5 days, first .*Doses: 1 drop/.test(meds), 'medicines are together by name; one given often is summed up: ' + meds);
  check(/MMR 1st Main St A1/.test(await sectionText('Vaccines')) && !/Oldvax/.test(all) && /Crawls 6 months/.test(await sectionText('Milestones')), 'vaccines and milestones of the period are listed');
  check(!/Private thing|spat up|after a nap|at home/.test(all) && await sectionText('Notes') === null, 'no note is in it unless asked for');
  check(await page.evaluate(() => !document.querySelector('#report b b, #report i') && document.querySelector('#sheet').scrollWidth <= innerWidth), 'typed text is shown as text, and nothing sticks out');
  await shot('doctor-preview');

  // ---------------------------------------------------------------- notes, and leaving parts out
  await page.click('#docBack'); await page.waitForSelector('#sheet form [name="from"]');
  check(await page.inputValue('[name="from"]') === await date(6), 'Back keeps what was chosen');
  await page.check('[name="notes"]'); await page.uncheck('[name="feeding"]'); await preview();
  const notes = await sectionText('Notes');
  check(/Private thing/.test(notes) && /Medicine half came out/.test(notes) && !/spat up/.test(notes) && /after a nap/.test(await sectionText('Temperatures')), 'with notes: beside their line, or in a list; those of a part left out stay out: ' + notes);
  check(await sectionText('Feeding') === null && !/Bottles/.test(await report()), 'a part that is unticked is gone from the tables too');
  await page.click('#sheet .sheet-x'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  await page.click('#docOpen'); await page.waitForSelector('#sheet form [name="from"]');
  check(!(await page.isChecked('[name="feeding"]')) && !(await page.isChecked('[name="notes"]')), 'the parts are remembered, but notes have to be asked for each time');
  await page.check('[name="feeding"]');

  // ---------------------------------------------------------------- printing
  await page.click('#sheet [data-from]'); await preview();
  await page.click('#docOut'); await page.waitForFunction(() => window.printed.length === 1);
  check(await page.evaluate(() => window.printed[0]) === `Mia <b> ${await date(6)} to ${await date(0)}`, 'the print view has a name to save it under');
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  const paper = await page.evaluate(() => ({ seen: [...document.body.children].filter((c) => c.getClientRects().length).map((c) => c.id), bg: getComputedStyle(document.body).backgroundColor, ink: getComputedStyle(document.querySelector('#printout')).color }));
  check(paper.seen.join() === 'printout' && paper.bg === 'rgb(255, 255, 255)' && paper.ink === 'rgb(27, 26, 31)', 'only the summary is on the paper, black on white in the dark theme too: ' + JSON.stringify(paper));
  const pdf = await page.pdf({ format: 'Letter' });
  check(/^%PDF/.test(pdf.toString('latin1', 0, 5)) && pdf.length > 5000, 'it makes a PDF');
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'doctor.pdf'), pdf);
  await page.emulateMedia({ media: null, colorScheme: null });
  await page.click('#docBack'); await page.waitForSelector('#sheet form [name="from"]');
  check(await page.evaluate(() => !document.querySelector('#printout') && document.title === 'Baby Tracker'), 'the print view is gone with the next tap');
  // a long period, week by week
  await page.fill('[name="from"]', await date(60)); await preview();
  const weeks = await sectionText('Week by week');
  check(weeks && await page.locator('#report section', { hasText: 'Week by week' }).locator('tbody tr').count() === 9 && await sectionText('Day by day') === null, 'more than a month is shown by week');
  await page.click('#sheet .sheet-x'); await page.waitForSelector('#sheetWrap', { state: 'hidden' });

  // ---------------------------------------------------------------- in the iPhone app (its side played here)
  const phone = await browser.newContext({ viewport: { width: 320, height: 640 }, timezoneId: zone });
  const p2 = await phone.newPage(); p2.on('pageerror', (e) => errors.push(e.message));
  await p2.addInitScript(() => {
    window.sent = []; window.caps = { camera: true };
    window.webkit = { messageHandlers: { bt: { postMessage: async (m) => { window.sent.push({ ...m, there: !!document.querySelector('#printout h4') }); return m.type === 'caps' ? window.caps : m.type === 'pdf' ? window.pdfOk : {}; } } } };
  });
  await p2.goto(BASE); await p2.waitForSelector('.log-big');
  await p2.click('[data-add="more"]'); await p2.click('#sheet [data-appts]'); await p2.click('#apptDoc'); await p2.waitForSelector('#sheet form [name="from"]');
  check(await p2.evaluate(() => document.querySelector('#sheet').scrollWidth <= innerWidth), 'it opens from Appointments too, and fits the smallest iPhone');
  await p2.click('#sheet .primary'); await p2.waitForSelector('#report');
  check(await text(p2, '#docOut') === 'Share PDF', 'in the app the button shares a PDF');
  await p2.click('#docOut'); await p2.waitForFunction(() => /Update the Naplet app/.test(document.querySelector('#toast').textContent));
  check(await p2.evaluate(() => !window.sent.some((m) => m.type === 'pdf')), 'an older app is not asked for one; the person is told to update');
  await p2.evaluate(() => { window.caps.pdf = true; window.pdfOk = false; }); await p2.click('#docOut');
  await p2.waitForFunction(() => /Couldn't make the PDF/.test(document.querySelector('#toast').textContent));
  await p2.evaluate(() => { window.pdfOk = true; window.sent = []; }); await p2.click('#docOut'); await p2.waitForFunction(() => window.sent.some((m) => m.type === 'pdf') && !document.querySelector('#printout'));
  const m = await p2.evaluate(() => window.sent.find((x) => x.type === 'pdf'));
  check(m.there && /^Mia <b> \d{4}-\d\d-\d\d to /.test(m.name), 'the app is asked while the page is there, and it is taken away after');
  await phone.close();

  // ---------------------------------------------------------------- a baby with nothing logged
  const empty = (await api('POST', 'babies', { name: 'Leo' })).body.id;
  await page.evaluate((id) => localStorage.setItem('babyId', id), empty); await page.reload(); await page.waitForSelector('.log-big');
  await page.click('[data-tab="summary"]'); await page.click('#docOpen'); await page.waitForSelector('#sheet form [name="from"]'); await preview();
  const nothing = await report();
  check(!/NaN|Infinity|undefined|null/.test(nothing + all) && (nothing.match(/Nothing logged in this period/g) || []).length === 8, 'an empty log says so for each part');

  check(errors.length === 0, 'no script errors on the pages' + (errors.length ? ': ' + errors.join(' | ') : ''));
  await browser.close(); srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
