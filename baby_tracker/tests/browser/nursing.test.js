// Nursing and pumping, through the real screens in a browser against the real
// server (a database in a temporary folder): the timer with its two sides, past
// entries, editing, amounts per side, the switches per child, and what History,
// Summary, the plan, the calorie card, and CSV import and export make of them.
//
// Run: node baby_tracker/tests/browser/nursing.test.js
// With SHOTS=<folder> it also saves pictures of the screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18095, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-nurse-'));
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
  const baby = (await api('POST', 'babies', { name: 'Mia', birth: new Date(now - 100 * 86400e3).toISOString().slice(0, 10) })).body.id;
  await api('PUT', 'prefs', { volume: 'ml' });
  const add = async (e) => (await api('POST', 'entries', { baby_id: baby, ...e })).body;
  const list = async (q = '') => (await api('GET', `entries?baby_id=${baby}${q}`)).body;
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const closed = () => page.waitForSelector('#sheetWrap', { state: 'hidden' });
  const go = async (tab, ready) => { await page.click(`[data-tab="${tab}"]`); await page.waitForSelector(ready); };
  const submit = async () => { await page.click('#sheet button[type="submit"]'); await closed(); };

  await add({ type: 'growth', start: now - 5 * H, data: { weight: 6000 } });
  await add({ type: 'feed', start: now - 4 * H, data: { method: 'bottle', contents: 'formula', amount: 100 } });
  await page.goto(BASE);
  await page.waitForSelector('[data-add="nursing"]');
  check(await page.locator('.log-big').count() === 5 && await page.locator('.action[data-add="pumping"]').count() === 1, 'Nursing and Pumping are on Home without setting anything up');
  check(/target|~\d+ kcal/.test(await text(page, '.kcal')), 'the calorie card has a target before any nursing: ' + await text(page, '.kcal-h'));

  // ---------------------------------------------------------------- the timer
  await page.click('[data-add="nursing"]');
  await page.evaluate(() => { const b = document.querySelector('[data-go="left"]'); b.click(); b.click(); });
  await page.waitForSelector('.nurse-timer');
  let all = await list('&type=nursing');
  check(all.length === 1 && all[0].end === null && all[0].data.turns.length === 1 && all[0].data.turns[0].side === 'left', 'two taps on Start left start one timer, on the left');
  const id = all[0].id;
  // as if it had been going for 10 minutes
  await api('PUT', `entries/${id}`, { start: now - 10 * M, data: { turns: [{ side: 'left', start: now - 10 * M, end: null }] } });
  await page.reload(); await page.waitForSelector('.nurse-timer');
  await sleep(1100);
  check(/^10:\d\d$/.test(await text(page, '.nurse-timer .clock')) && /Left 10:\d\d/.test(await text(page, '[data-nurse][data-side="left"]')) && /Right 0:00/.test(await text(page, '[data-nurse][data-side="right"]')), 'the card counts the whole and each side: ' + await text(page, '.nurse-timer'));
  await shot('nursing-running');
  await page.evaluate(() => { const b = document.querySelector('[data-nurse][data-side="right"]'); b.click(); b.click(); });
  await page.waitForSelector('[data-nurse][data-side="right"][aria-pressed="true"]');
  await sleep(300);
  let e = (await list('&type=nursing'))[0];
  check(e.data.turns.length === 2 && e.data.turns[0].end === e.data.turns[1].start && e.data.turns[1].side === 'right' && e.data.turns[1].end === null, 'a tap on the other side switches (a double tap does not pause it again)');
  await sleep(500);
  await page.click('[data-nurse][data-side="right"]');
  await page.waitForSelector('.nurse-timer.is-paused');
  e = (await list('&type=nursing'))[0];
  check(e.end === null && e.data.turns.every((t) => t.end != null), 'a tap on the side in use pauses');
  const c1 = await text(page, '.nurse-timer .clock'); await sleep(1300);
  check(c1 === await text(page, '.nurse-timer .clock'), 'and the clock stands still: ' + c1);
  // stopped after a pause: it ended when the last side did
  const lastEnd = Math.max(...e.data.turns.map((t) => t.end));
  await page.click('.nurse-timer [data-stop]');
  await page.waitForSelector('.nurse-timer', { state: 'detached' });
  e = (await list('&type=nursing'))[0];
  check(e.end === lastEnd, 'Stop while paused ends the nursing when the last side ended');
  check(/Nursing · 10m · left 10m/.test(await text(page, '#toast')), 'and says how long: ' + await text(page, '#toast'));
  await page.click('#toast button');
  await page.waitForSelector('.nurse-timer');
  check((await list('&type=nursing'))[0].end === null, 'Undo after Stop lets it go on');
  // the sheet of the running one: the start can be moved, not past the end of the first side
  await page.click('.nurse-timer .info'); await page.waitForSelector('#sheet .nurse-now');
  await shot('nursing-sheet');
  const move = (ms) => page.evaluate((v) => { const i = document.querySelector('#tStart'); i.value = toInput(v); i.dispatchEvent(new Event('change', { bubbles: true })); }, ms);
  await move(now - 20 * M); await sleep(400);
  e = (await list('&type=nursing'))[0];
  check(Math.abs(e.start - (now - 20 * M)) < M && e.data.turns[0].start === e.start && e.data.turns.length === 2, 'an earlier start lengthens the first side');
  await move(now + 2 * M); await sleep(300);
  check(/first side ended at/.test(await text(page, '#toast')) && (await list('&type=nursing'))[0].start === e.start, 'a start after the first side ended is refused: ' + await text(page, '#toast'));
  await page.click('#sheet [data-nurse][data-side="left"]'); await sleep(400);
  check(await page.locator('#sheet [data-side="left"][aria-pressed="true"]').count() === 1, 'the sides work from the sheet too');
  await page.click('#tStop'); await closed();

  // ---------------------------------------------------------------- someone else ended it meanwhile
  const other = await add({ type: 'nursing', start: now - 3 * M, end: null, data: { turns: [{ side: 'left', start: now - 3 * M, end: null }] } });
  await page.reload(); await page.waitForSelector('.nurse-timer');
  await api('PUT', `entries/${other.id}`, { end: now, data: { turns: [{ side: 'left', start: now - 3 * M, end: now }] } });
  await page.click('[data-nurse][data-side="right"]');
  await page.waitForSelector('.nurse-timer', { state: 'detached' });
  check((await list('&type=nursing')).find((x) => x.id === other.id).end === now && /already ended/.test(await text(page, '#toast')), 'a side tapped after someone else pressed Stop changes nothing, and says so');
  for (const x of await list('&type=nursing')) await api('DELETE', `entries/${x.id}`);

  // ---------------------------------------------------------------- a past nursing
  await page.reload(); await page.waitForSelector('[data-add="nursing"]');
  await page.click('[data-add="nursing"]'); await page.waitForSelector('#sheet form');
  check(await page.locator('#lastSide').isHidden(), '"Ended on" is not asked before both sides have minutes');
  await page.click('#sheet button[type="submit"]'); await sleep(200);
  check(/at least one side/.test(await text(page, '#toast')) && await page.locator('#sheet form').count() === 1, 'a past nursing needs minutes');
  await page.fill('[name="left"]', '10'); await page.fill('[name="right"]', '8');
  check(await page.locator('#lastSide').isVisible(), 'and is once they do');
  await page.check('#sheet input[name="last"][value="left"]', { force: true });
  await shot('nursing-past');
  await submit();
  e = (await list('&type=nursing'))[0];
  check(e.end - e.start === 18 * M && e.data.turns.map((t) => `${t.side} ${(t.end - t.start) / M}`).join() === 'right 8,left 10', 'saved as 8 minutes right, then 10 left');
  check(/^🤱 Nursing .* ago · .* 18m · left last$/.test(await text(page, '[data-add="nursing"]')), 'Home says which side was last: ' + await text(page, '[data-add="nursing"]'));
  await page.click('[data-add="nursing"]');
  check(/ended on the left/.test(await text(page, '#nLast')), 'and so does the form for the next one');
  await page.click('#sheet [data-close]'); await closed();
  await shot('home');

  // editing: a note changes nothing else; a new time moves the sides along; new minutes are used
  await go('history', `.row[data-edit="${e.id}"]`);
  const exact = { start: now - 90 * M - 12345, end: now - 70 * M - 11111, data: { extra: 1, turns: [{ side: 'left', start: now - 90 * M - 12345, end: now - 80 * M - 1234 }, { side: 'right', start: now - 78 * M, end: now - 70 * M - 11111 }] } };
  await api('PUT', `entries/${e.id}`, exact);
  const edit = async (fn) => { await go('home', '.log-big'); await go('history', `.row[data-edit="${e.id}"]`); await page.click(`.row[data-edit="${e.id}"]`); await page.waitForSelector('#sheet form'); await fn(); await submit(); return (await list('&type=nursing'))[0]; };
  let x = await edit(() => page.fill('textarea[name="note"]', 'sleepy'));
  check(x.note === 'sleepy' && x.start === exact.start && x.end === exact.end && JSON.stringify(x.data) === JSON.stringify(exact.data), 'adding a note leaves the times and sides exactly as they were');
  x = await edit(() => page.evaluate((v) => { const i = document.querySelector('#sheet input[name="start"]'); i.value = toInput(v); }, now - 150 * M));
  check(x.end - x.start === exact.end - exact.start && x.data.turns[1].start - x.start === exact.data.turns[1].start - exact.start && x.data.turns[0].start === x.start, 'another start time moves the sides along with it');
  x = await edit(() => page.fill('[name="right"]', '5'));
  check(x.data.turns[0].end - x.data.turns[0].start === exact.data.turns[0].end - exact.data.turns[0].start && x.data.turns[1].end - x.data.turns[1].start === 5 * M && x.data.extra === 1, 'changing one side keeps the other to the second');

  // ---------------------------------------------------------------- pumping
  await go('home', '[data-add="pumping"]');
  await page.click('[data-add="pumping"]'); await page.waitForSelector('#sheet form');
  await page.click('#sheet button[type="submit"]'); await sleep(200);
  check(/Enter an amount/.test(await text(page, '#toast')), 'pumping needs an amount');
  await page.fill('[name="left"]', '60'); await page.fill('[name="right"]', '75');
  check(await page.inputValue('[name="amount"]') === '135' && await page.evaluate(() => document.querySelector('[name="amount"]').readOnly), 'the total is worked out from the sides');
  await shot('pumping');
  await submit();
  let p = (await list('&type=pumping'))[0];
  check(p.data.left === 60 && p.data.right === 75 && !('amount' in p.data) && p.end === p.start, 'pumping is saved per side');
  await page.click('[data-add="pumping"]'); await page.waitForSelector('#sheet form');
  await page.fill('[name="left"]', '5'); await page.fill('[name="left"]', '');
  check(await page.inputValue('[name="amount"]') === '', 'a cleared side clears the total it made');
  await page.fill('[name="amount"]', '100'); await page.fill('[name="min"]', '15');
  await submit();
  p = (await list('&type=pumping'))[0];
  check(p.data.amount === 100 && !('left' in p.data) && p.end - p.start === 15 * M, 'or as a total, with how long it took');
  const strip = await text(page, '.today-strip');
  check(/^2 feeds/.test(strip) && /15m nursing/.test(strip) && /235 ml pumped/.test(strip) && /100 ml bottle/.test(strip), 'Today counts nursing as a feed and pumping apart from bottles: ' + strip);
  check(/Nursing can't be counted/.test(await text(page, '.kcal')) && !/~/.test(await text(page, '.kcal')) && await page.locator('.kcal .bar').count() === 0, 'with nursing today the calorie target is not shown');

  // ---------------------------------------------------------------- History, Summary, Plan
  await go('history', '.row[data-edit]');
  const titles = () => page.evaluate(() => [...document.querySelectorAll('#hist .row .ttl')].map((t) => t.textContent));
  await page.click('[data-filter="feed"]'); await page.waitForSelector('#hist .row');
  check((await titles()).sort().join() === 'Bottle,Nursing', 'the Feeds filter has the bottle and the nursing: ' + await titles());
  await page.click('[data-filter="other"]'); await page.waitForSelector('#hist .row');
  check((await titles()).join() === 'Pumping,Pumping', 'pumping is under Other: ' + await titles());
  await page.click('[data-filter="all"]'); await page.waitForSelector('#hist .row'); await shot('history');
  await go('summary', '#trends svg');
  const tiles = await page.evaluate(() => [...document.querySelectorAll('.stat')].map((t) => t.innerText.replace(/\s+/g, ' ').trim()));
  check(tiles.some((t) => /^NURSING 15m 1 time · left 10m · right 5m$/i.test(t)) && tiles.some((t) => /^PUMPED 235 ml 2 times · left 60 ml · right 75 ml$/i.test(t)), 'Summary has a tile for each: ' + JSON.stringify(tiles));
  check(tiles.some((t) => /^CALORIES \d+ nursing not counted$/i.test(t)) && tiles.some((t) => /^FEEDS 2 1 bottle · 1 nursing$/i.test(t)), 'and says that calories leave nursing out');
  await shot('summary');
  await page.click('#prevDay'); await sleep(300); await page.waitForSelector('.stat-grid');
  check(/target ~/.test(await text(page, '.stat-grid')), 'a day without nursing keeps its target');
  await api('PUT', `schedule/${baby}`, { feed_interval: 120 });
  const start = (await list('&type=nursing'))[0].start;
  await page.reload(); await go('plan', '.plan .prow, #startNow');
  if (await page.locator('#startNow').count()) { await page.click('#startNow'); await page.waitForSelector('.plan .prow'); }
  const due = await page.evaluate((t) => fmtTime(t), start + 120 * M);
  check((await text(page, '.since[data-t="feed"]')).includes(due), `the next feed is counted from the nursing (${due}): ` + await text(page, '.since[data-t="feed"]'));
  check(await page.evaluate(() => [...document.querySelectorAll('.plan .prow')].some((r) => /feed/i.test(r.innerText) && /logged/.test(r.innerText) && /15m · left 10m/.test(r.innerText))), 'the plan ticks off a feed for it');
  await page.click('.since[data-t="feed"]'); await page.waitForSelector('#sheet form');
  check(/Nursing/.test(await text(page, '#sheet h3')), 'and its feed button opens the kind that was last');
  await page.keyboard.press('Escape'); await closed();

  // ---------------------------------------------------------------- the switches
  const leo = (await api('POST', 'babies', { name: 'Leo' })).body.id;
  await page.reload(); await go('settings', `[data-baby="${baby}"]`);
  await page.click(`[data-baby="${baby}"]`); await page.waitForSelector('#sheet [name="nursing"]');
  check(await page.isChecked('[name="nursing"]') && await page.isChecked('[name="pumping"]'), 'both switches are on to begin with');
  check(await page.evaluate(() => [...document.querySelectorAll('#sheet .switch')].every((s) => { const r = s.getBoundingClientRect(), t = s.previousElementSibling.getBoundingClientRect(); return r.width < 80 && t.right <= r.left; })), 'and sit beside their names');
  await shot('switches');
  await page.uncheck('[name="nursing"]'); await submitBaby();
  async function submitBaby() { await page.click('#sheet .sheet-foot .primary'); await closed(); }
  let st = (await api('GET', `state?baby_id=${baby}`)).body;
  check(st.babies.find((b) => b.id === baby).settings.nursing === false && !('pumping' in st.babies.find((b) => b.id === baby).settings) && !('nursing' in st.babies.find((b) => b.id === leo).settings), 'turning one off is saved for that child and that switch only');
  await go('home', '[data-add="bottle"]');
  check(await page.locator('[data-add="nursing"]').count() === 0 && await page.locator('[data-add="pumping"]').count() === 1 && await page.locator('.log-big').count() === 4, 'its button is gone from Home, the other is not');
  check(/^2 feeds/.test(await text(page, '.today-strip')), 'what was logged still counts');
  await go('history', '.row[data-edit]');
  check((await titles()).includes('Nursing'), 'and is still in History');
  await go('settings', `[data-baby="${baby}"]`); await page.click(`[data-baby="${baby}"]`); await page.waitForSelector('#sheet [name="nursing"]');
  await page.uncheck('[name="pumping"]'); await submitBaby();
  await go('home', '[data-add="bottle"]');
  check(await page.locator('.action').count() === 3, 'with both off, three small buttons are left');
  await api('PUT', `schedule/${baby}`, { nursing: true, pumping: true });
  await page.reload(); await page.waitForSelector('[data-add="nursing"]');
  check(true, 'and on again brings them back');

  // ---------------------------------------------------------------- narrow screen
  await page.setViewportSize({ width: 320, height: 640 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.action')].every((a) => a.scrollWidth <= a.clientWidth + 1)), 'the small buttons fit in a row on the smallest iPhone');
  await shot('home-320');
  await page.setViewportSize({ width: 390, height: 844 });

  // ---------------------------------------------------------------- CSV
  const csv = await (await fetch(`${BASE}api/export.csv?baby_id=${baby}`)).text();
  const parse = (t) => page.evaluate((s) => parseImport(s), t);
  const back = await parse(csv);
  const all2 = (await api('POST', 'import', { baby_id: baby, entries: back.entries })).body;
  check(back.errors.length === 0 && !Object.keys(back.skipped).length && all2.added === 0 && all2.duplicates === back.entries.length, 'an export with nursing and pumping reads back as the same entries');
  // ---------------------------------------------------------------- not into the future, and one timer
  const late = await page.evaluate(async () => {
    const toastText = () => document.querySelector('#toast').innerText, out = [], now = Date.now();
    const go = async (start) => {
      const i = document.querySelector('#sheet input[name="start"]'); i.value = toInput(start);
      document.querySelector('#sheet form').requestSubmit(); await new Promise((r) => setTimeout(r, 400));
      out.push(toastText(), document.querySelector('#sheetWrap').hidden);
    };
    const n = await api('POST', 'entries', { baby_id: S.babyId, type: 'nursing', start: now - 60 * MIN, end: now - 30 * MIN, data: { turns: [{ side: 'left', start: now - 60 * MIN, end: now - 30 * MIN }] } });
    nursingSheet(n); await go(now - 10 * MIN); await go(now - 50 * MIN);
    const z = await api('POST', 'entries', { baby_id: S.babyId, type: 'sleep', start: now - 60 * MIN, end: now - 30 * MIN, data: {} });
    timerSheet('sleep', z);
    document.querySelector('#sheet input[name="end"]').value = toInput(now + 30 * MIN); await go(now - 5 * MIN);
    closeSheet();
    for (const e of [n, z]) await api('DELETE', `entries/${e.id}`);
    // started on another phone while this form was open
    await refresh(); nursingSheet();
    const other = await api('POST', 'entries', { baby_id: S.babyId, type: 'nursing', start: Date.now(), end: null, data: { turns: [] } });
    document.querySelector('[data-go="left"]').click(); await new Promise((r) => setTimeout(r, 600));
    out.push(S.active.filter((e) => e.type === 'nursing').length, toastText());
    await api('DELETE', `entries/${other.id}`); await refresh();
    return out;
  });
  check(/end in the future/.test(late[0]) && !late[1] && late[3], 'a past nursing can be moved, but not so that it ends in the future: ' + JSON.stringify(late.slice(0, 4)));
  check(/end in the future/.test(late[4]) && !late[5], 'nor can a past sleep');
  check(late[6] === 1 && /already running/.test(late[7]), 'a nursing started on another phone meanwhile is not started twice: ' + late[7]);

  const words = await parse(`type,start,amount,unit,subtype,details,note
nursing,2026-12-01 10:00,,,right,left 10 right 8 left 5,
nursing,2026-12-01 12:00,,,,"left 10 min, right 8 min, good latch",sleepy
pumping,2026-12-01 14:00,,ml,,left 60 ml right 70 ml new flange,`);
  const mins = (v, side) => v.data.turns.filter((t) => t.side === side).reduce((a, t) => a + t.end - t.start, 0) / 60000;
  check(mins(words.entries[0], 'left') === 15 && mins(words.entries[0], 'right') === 8 && !words.entries[0].note, 'a side named twice counts both times');
  check(words.entries[1].note === 'good latch · sleepy' && words.entries[2].note === 'new flange' && words.entries[2].data.right === 70, 'what else the details say is kept in the note: ' + JSON.stringify(words.entries.map((v) => v.note)));
  const tpl = await parse(fs.readFileSync(path.join(__dirname, '..', '..', 'app', 'static', 'import-template.csv'), 'utf8'));
  check(tpl.errors.length === 0 && tpl.entries.filter((v) => v.type === 'nursing').length === 2 && tpl.entries.filter((v) => v.type === 'pumping').length === 1, 'the import template reads: ' + JSON.stringify(tpl.errors));
  const rows = await parse(['type,start,end,duration_min,amount,unit,subtype,details,note',
    'nursing,2026-12-01 08:00,,,,,right,left 10 right 8,', 'breastfeeding,2026-12-01 10:00,10:15,,,,left,,', 'feed,2026-12-01 12:00,,20,,,breast,,', 'breast,2026-12-01 13:00,,,,,left,,',
    'feed,2026-12-01 14:00,,,4,oz,breast milk,,', 'pump,2026-12-01 15:00,,15,,ml,,L 60 R 75,', 'pumping,2026-12-01 16:00,,,3,oz,left,,', 'pumping,2026-12-01 17:00,,,90,ml,,,', 'pumping,2026-12-01 18:00,,,,,,,'].join('\n'));
  const short = rows.entries.map((v) => (v.type === 'nursing' ? `n ${(v.end - v.start) / M} ${(v.data.turns || []).map((t) => `${t.side} ${(t.end - t.start) / M}`).join('+')}` : v.type === 'pumping' ? `p ${JSON.stringify(v.data)} ${(v.end - v.start) / M}` : `b ${v.data.contents}`));
  check(short.join(' | ') === 'n 18 left 10+right 8 | n 15 left 15 | n 20  | n 0 left 0 | b breastmilk | p {"left":60,"right":75} 15 | p {"left":88.7} 0 | p {"amount":90} 0', 'nursing and pumping rows are read, a bottle of breast milk stays a bottle: ' + short.join(' | '));
  check(rows.errors.length === 1 && /pumping needs an amount/.test(rows.errors[0]), 'pumping without an amount is reported');
  const imp = (await api('POST', 'import', { baby_id: leo, entries: rows.entries })).body;
  check(imp.added === 8 && imp.rejected === 0, 'and the server takes them');

  // ---------------------------------------------------------------- records that make no sense
  const odd = [{ turns: 'x' }, { turns: [null, 5, { side: '<img src=x onerror=window.pwned=1>', start: now - H, end: now - 50 * M }, { side: 'left', start: 'x' }] }, { turns: [{ side: 'left', start: now - H, end: null }, { side: 'right', start: now - 55 * M, end: null }] }];
  const got = await page.evaluate(([o, s, en]) => o.map((data) => describe({ type: 'nursing', start: s, end: en, data }).det), [odd, now - H, now - 40 * M]);
  check(JSON.stringify(got) === '["20m","10m","20m · left 5m, right 15m"]', 'odd turns, and two left open by two phones, are still added up: ' + JSON.stringify(got));
  check((await api('POST', 'entries', { baby_id: baby, type: 'nursing', start: now, data: { turns: 'x' } })).status === 400, 'and the server refuses them');

  const real = errors.filter((m) => !/already ended/.test(m)); // shown to the person, as tested above
  check(real.length === 0, 'no script errors on the pages' + (real.length ? ': ' + real.join(' | ') : ''));
  await browser.close(); srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
