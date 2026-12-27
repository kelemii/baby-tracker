// Holding a large Log button on Home: what it offers, what it logs, and that it is told
// apart from a tap and from scrolling. And the page of Settings that adjusts it.
//
// Run: node baby_tracker/tests/browser/quick.test.js
// With SHOTS=<folder> it also saves pictures of the screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18084, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-quick-'));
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

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: SHOTS ? 2 : 1, colorScheme: process.env.THEME === 'dark' ? 'dark' : 'light' });
  const now = Date.now(), M = 60000, H = 60 * M, D = 24 * H;
  const baby = (await api('POST', 'babies', { name: 'Mia', birth: new Date(now - 250 * D).toISOString().slice(0, 10) })).body.id;
  await api('PUT', 'prefs', { volume: 'oz' });
  const add = (e) => api('POST', 'entries', { baby_id: baby, ...e }).then((r) => r.body);
  const list = async () => (await api('GET', `entries?baby_id=${baby}`)).body;
  const settings = async () => (await api('GET', 'state')).body.babies.find((b) => b.id === baby).settings;
  const page = await ctx.newPage(), errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => errors.push(e.message));
  const shot = async (name) => { if (SHOTS) { await sleep(500); await page.screenshot({ path: path.join(SHOTS, `quick-${name}.png`) }); } };
  const cdp = await ctx.newCDPSession(page);
  const finger = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const middle = async (key) => { const b = await page.locator(`.log-big[data-add="${key}"]`).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const closed = () => page.waitForSelector('#sheetWrap', { state: 'hidden' });
  const isOpen = () => page.evaluate(() => !document.querySelector('#sheetWrap').hidden);
  const holdOn = async (key) => { const p = await middle(key); await finger('touchStart', ...p); await sleep(650); await finger('touchEnd'); await sleep(120); };
  const options = async () => { await page.waitForFunction(() => document.querySelector('#quickList') && !/Loading/.test(document.querySelector('#quickList').innerText)); return page.evaluate(() => [...document.querySelectorAll('#quickList [data-opt]')].map((b) => [b.querySelector('b').innerText, b.querySelector('small')?.innerText || ''].join(' | '))); };
  const toast = () => page.innerText('#toast').then((t) => t.replace(/\s+/g, ' '));
  const undo = async () => { await page.click('#toast button'); await page.waitForFunction(() => /Removed/.test(document.querySelector('#toast').innerText)); };
  const away = async () => { await page.keyboard.press('Escape'); await closed(); };
  const home = async () => { await page.goto(BASE); await page.waitForSelector('.log-big'); };

  // ---------------------------------------------------------------- nothing logged yet
  await home();
  await holdOn('bottle');
  check((await options()).length === 0 && /No bottles logged yet/.test(await page.innerText('#quickList')), 'with nothing logged, holding Bottle says so');
  await page.click('#quickForm'); await page.waitForSelector('#sheet [name="amount"]');
  check(true, 'and leads to the form');
  await away();

  const bottle = (ago, amount, contents) => add({ type: 'feed', start: now - ago, data: { method: 'bottle', contents, amount } });
  await bottle(9 * H, 180, 'breastmilk'); await bottle(6 * H, 120, 'breastmilk'); await bottle(3 * H, 118.294, 'formula'); await bottle(1 * H, 120, 'formula');
  const solids = (ago, ...items) => add({ type: 'feed', start: now - ago, data: { method: 'solids', items, kcal: 0, food: items.map((i) => i.name).join(', ') } });
  await solids(60 * D, { name: 'Papaya', amount: '1', unit: 'tbsp', tsp: 3, kcal: 7 });
  for (let i = 5; i > 1; i--) await solids(i * D, { name: 'Oatmeal', amount: '2', unit: 'tbsp', tsp: 6, kcal: 30 });
  await solids(3 * D + H, { name: 'banana' }, { name: 'Peas' }); await solids(2 * D + H, { name: 'Pear' }, { name: 'Yogurt' }, { name: 'Egg' });
  await solids(26 * H, { name: 'Banana', amount: '1/4', unit: 'cup', tsp: 12, kcal: 50, ate: 20 }, { name: 'Avocado' });
  await home();

  // ---------------------------------------------------------------- the large buttons
  const rows = () => page.evaluate(() => { const out = {}; for (const b of document.querySelectorAll('.log-big')) (out[Math.round(b.getBoundingClientRect().top)] ||= []).push(b.dataset.add); return Object.values(out).map((r) => r.join(' ')); });
  check(JSON.stringify(await rows()) === '["nursing bottle","solids diaper sleep"]', 'with nursing: two large buttons over three: ' + JSON.stringify(await rows()));
  const sol = (await page.innerText('.log-big[data-add="solids"]')).replace(/\s+/g, ' ');
  check(/^🥣 Solids 26h \d+m ago · \d.* Banana, Avocado$/.test(sol) || /^🥣 Solids 1d 2h|^🥣 Solids 26h/.test(sol) && /Banana, Avocado/.test(sol), 'Solids says how long ago, and what was eaten: ' + sol);
  await shot('home');
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.log-big .lbl, .log-big .val, .action')].every((a) => a.scrollWidth <= a.clientWidth + 1));
  await page.setViewportSize({ width: 320, height: 640 });
  check(await fits(), 'the names and times fit on the smallest iPhone');
  await shot('home-320');
  await api('PUT', `schedule/${baby}`, { nursing: false }); await home();
  check(JSON.stringify(await rows()) === '["bottle solids","diaper sleep"]' && await fits(), 'without nursing: two rows of two');
  await shot('home-320-off');
  await api('PUT', `schedule/${baby}`, { nursing: null });
  await page.setViewportSize({ width: 390, height: 844 }); await home();

  // ---------------------------------------------------------------- held, tapped, or scrolled over
  const before = (await list()).length;
  await page.tap('.log-big[data-add="bottle"]'); await page.waitForSelector('#sheet form [name="amount"]');
  check(true, 'a tap opens the form as before');
  await away();
  const at = await middle('diaper');
  await finger('touchStart', ...at); await sleep(700);
  check(await isOpen() && await page.locator('#quickList').count() === 1, 'the options come up while the button is still held');
  await finger('touchEnd'); await sleep(500);
  check(await page.locator('#quickList').count() === 1 && await isOpen() && (await list()).length === before && await page.evaluate(() => String(getSelection()) === ''), 'letting go opens no form, picks nothing and selects no text');
  await away();
  check(await page.evaluate(() => document.activeElement?.dataset.add === 'diaper'), 'closing it puts focus back on the button');
  await finger('touchStart', ...at);
  for (let i = 1; i <= 8; i++) { await finger('touchMove', at[0], at[1] - i * 12); await sleep(30); }
  await sleep(500); await finger('touchEnd'); await sleep(200);
  check(!await isOpen(), 'scrolling with a finger on a button does nothing');
  await page.evaluate(() => scrollTo(0, 0)); await sleep(200);
  await page.tap('.log-big[data-add="diaper"]'); await page.waitForSelector('#sheet form');
  check(true, 'and the next tap works');
  await away();

  // ---------------------------------------------------------------- what each one logs
  await holdOn('diaper');
  check((await options()).join() === 'Wet | ,Dirty | ,Both | ', 'Diaper: ' + (await options()).join());
  await shot('diaper');
  await page.dblclick('[data-opt="1"]'); await closed(); await sleep(300);
  let all = await list(), last = all.find((e) => e.type === 'diaper');
  check(all.filter((e) => e.type === 'diaper').length === 1 && last.data.kind === 'dirty' && Math.abs(last.start - Date.now()) < 20000 && last.end === last.start, 'one tap logs it for now, and a double tap only once');
  check(/Diaper logged: Dirty Undo/.test(await toast()), 'and says so: ' + await toast());
  await undo();
  check(!(await list()).some((e) => e.type === 'diaper'), 'Undo takes it back');

  await holdOn('bottle');
  let o = await options();
  check(o.length === 2 && /^4.1 oz Formula|^4 oz Formula/.test(o[0]) && /^4(\.1)? oz Milk \| Last given 6h/.test(o[1]), 'Bottle: the last two that differ: ' + JSON.stringify(o));
  await shot('bottle');
  await page.click('[data-opt="1"]'); await closed();
  last = (await list())[0];
  check(last.data.amount === 120 && last.data.contents === 'breastmilk' && last.data.method === 'bottle', 'logs that amount and contents exactly');
  await undo();

  await holdOn('solids');
  o = await options();
  check(o.length === 5 && /^Oatmeal \| 2 tbsp · 30 kcal/.test(o[0]) && /^Banana \| 1\/4 cup · 50 kcal/.test(o[1]) && !o.join().includes('Papaya'), 'Solids: the five most common, as they were last time: ' + JSON.stringify(o));
  await shot('solids');
  await page.click('[data-opt="1"]'); await closed();
  last = (await list())[0];
  check(JSON.stringify(last.data.items) === '[{"name":"Banana","amount":"1/4","unit":"cup","tsp":12,"kcal":50}]' && last.data.kcal === 50 && last.data.food === 'Banana', 'logs the portion and calories of last time: ' + JSON.stringify(last.data));
  await undo();

  await holdOn('sleep');
  check((await options()).join() === 'Start sleep | ', 'Sleep: only to start one');
  await page.click('[data-opt="0"]'); await closed(); await page.waitForSelector('.sleep-timer');
  check(/Sleep started/.test(await toast()), 'and it runs');
  await holdOn('sleep');
  check((await page.locator('[data-opt]').count()) === 0 && /already asleep, since/.test(await page.innerText('#quickList')), 'held while asleep it says so, and offers no second one');
  await away(); await undo();
  check(!(await list()).some((e) => e.type === 'sleep'), 'Undo removes the sleep that was started');

  await holdOn('nursing');
  check((await options()).join() === 'Start left | ,Start right | ', 'Nursing: either side');
  const other = await add({ type: 'nursing', start: Date.now() - M, end: null, data: { turns: [] } });
  await page.click('[data-opt="1"]'); await closed();
  check((await list()).filter((e) => e.type === 'nursing').length === 1, 'started on another phone meanwhile: no second one');
  await api('DELETE', `entries/${other.id}`); await home();
  await holdOn('nursing'); await options(); await page.click('[data-opt="1"]'); await closed();
  last = (await list()).find((e) => e.type === 'nursing');
  check(last.end == null && last.data.turns.length === 1 && last.data.turns[0].side === 'right', 'starts on that side');
  await undo();

  // ---------------------------------------------------------------- without a finger
  const quick = page.locator('[data-quick="diaper"]');
  check(await page.getByRole('button', { name: 'Quick options for Diaper' }).count() === 1, 'a screen reader finds a button for the same options');
  await page.focus('.log-big[data-add="diaper"]'); await page.keyboard.press('Tab');
  check(await quick.evaluate((b) => b === document.activeElement && b.getBoundingClientRect().height >= 44), 'the Tab key reaches it, and it is seen then');
  await page.keyboard.press('Enter');
  check((await options()).length === 3, 'Enter opens them');
  await page.keyboard.press('Escape'); await closed();
  check(await quick.evaluate((b) => b === document.activeElement), 'and Escape goes back');
  await page.evaluate(() => document.activeElement.blur());
  await page.locator('.log-big[data-add="diaper"]').click({ button: 'right' });
  check((await options()).length === 3, 'so does a right-click');
  await away();
  await page.evaluate(() => { baby().readonly = true; }); await quick.evaluate((b) => b.click()); await sleep(150);
  check(!await isOpen() && /only view|not change it/.test(await toast()), 'with view-only access nothing is offered');

  // ---------------------------------------------------------------- settings
  const page2 = async () => { await home(); await page.click('[data-tab="settings"]'); await page.click('[data-set="quick"]'); await page.waitForSelector('#quickBottles'); };
  await page2(); await shot('settings');
  const pick = (name, v) => page.locator(`[name="${name}"][value="${v}"]`).evaluate((i) => i.click());
  await pick('qBottles', 'chosen'); await page.waitForSelector('[data-qb="1"]');
  let set = await settings();
  check(set.quick_bottles?.length === 2 && set.quick_bottles[0].amount === 120 && set.quick_bottles[1].contents === 'breastmilk', 'Bottles, "I choose" begins with the last two: ' + JSON.stringify(set.quick_bottles));
  await page.fill('[data-qb="1"]', '6'); await page.locator('[data-qb="1"]').blur(); await sleep(400);
  await pick('qContents1', 'mixed'); await sleep(400);
  set = await settings();
  check(set.quick_bottles[0].amount === 120 && Math.abs(set.quick_bottles[1].amount - 177.441) < 0.01 && set.quick_bottles[1].contents === 'mixed', 'an amount and its contents can be set; the other keeps its exact amount: ' + JSON.stringify(set.quick_bottles));
  await page.fill('[data-qb="0"]', ''); await page.locator('[data-qb="0"]').blur(); await sleep(400);
  check((await settings()).quick_bottles.length === 1, 'one of the two can be left empty');
  await page.fill('[data-qb="0"]', ''); await page.locator('[data-qb="0"]').blur(); await sleep(300);
  check((await settings()).quick_bottles.length === 1 && await page.inputValue('[data-qb="0"]') === '6', 'but not both');

  await pick('qSolids', 'recent'); await sleep(300);
  check((await settings()).quick_solids === 'recent', 'Solids: latest');
  await home(); await holdOn('solids'); o = await options();
  check(o.length === 5 && /^Banana/.test(o[0]) && /^Avocado/.test(o[1]), 'which are then offered, the latest first: ' + JSON.stringify(o)); await away();
  await holdOn('bottle'); o = await options();
  check(o.length === 1 && /^6 oz Mixed/.test(o[0]), 'and the bottle that was chosen: ' + o); await away();
  await page2(); await pick('qSolids', 'chosen'); await page.waitForSelector('[data-food="Papaya"]'); await shot('settings-chosen');
  check(await page.locator('[data-food]:checked').count() === 5, 'Solids, "I choose" begins with those offered, from everything logged in a year');
  await page.click('[data-food="Papaya"]'); await sleep(300); await page.click('[data-food="Avocado"]'); await sleep(300);
  set = await settings();
  check(set.quick_solids.length === 5 && set.quick_solids.includes('Papaya') && !set.quick_solids.includes('Avocado'), 'foods can be switched on and off: ' + set.quick_solids);
  await home(); await holdOn('solids'); o = await options();
  check(o.length === 5 && o.some((x) => /^Papaya \| 1 tbsp · 7 kcal/.test(x)), 'also one not eaten for two months, with its portion: ' + JSON.stringify(o)); await away();
  await page2(); await page.waitForSelector('[data-food]');
  for (const f of await page.locator('[data-food]:checked').all().then((x) => Promise.all(x.map((i) => i.getAttribute('data-food'))))) { await page.click(`[data-food="${f}"]`); await sleep(250); }
  check((await settings()).quick_solids.length === 1 && await page.locator('[data-food]:checked').count() === 1, 'the last one stays on');
  await pick('qSolids', 'auto'); await pick('qBottles', 'auto'); await sleep(500);
  set = await settings();
  check(!('quick_solids' in set) && !('quick_bottles' in set), 'and back to how it was, nothing is stored');
  await page.evaluate(() => { baby().addonly = true; renderSettings(); });
  check(await page.locator('#quickBottles').count() === 0 && /Only someone who can change/.test(await page.innerText('#view')), 'someone who can only add entries is told they can\'t choose');
  check(!errors.length, 'no script errors' + (errors.length ? `: ${errors.join(' | ')}` : ''));
  await browser.close(); srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); srv?.kill(); process.exit(1); });
