// How the screens flow: the Log buttons on Home, the bottle and diaper forms, closing
// a half-filled form, how long Undo stays, the sync dot, Summary, Plan and Settings.
// Driven through the real screens in a browser against the real server (a database
// in a temporary folder).
//
// Run: node baby_tracker/tests/browser/flow.test.js
// With SHOTS=<folder> it also saves pictures of the changed screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18096, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-flow-'));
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
const toastText = (page) => page.locator('#toast:not([hidden])').innerText().catch(() => '');

(async () => {
  await startServer();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  const errors = [];
  const shot = async (page, name) => { if (SHOTS) { await sleep(600); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const closed = (page) => page.waitForSelector('#sheetWrap', { state: 'hidden' });

  const baby = (await api('POST', 'babies', { name: 'Mia', birth: new Date(Date.now() - 200 * 86400e3).toISOString().slice(0, 10) })).body.id;
  await api('PUT', 'prefs', { volume: 'ml', pet_time: '00:01', pet_name: 'Biscuit' });
  const now = Date.now(), M = 60000, H = 60 * M;
  const add = async (e) => (await api('POST', 'entries', { baby_id: baby, ...e })).body;
  const list = async (q = '') => (await api('GET', `entries?baby_id=${baby}${q}`)).body;

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('[data-add="bottle"]');

  // ---------------------------------------------------------------- Home, nothing logged yet
  let big = await page.evaluate(() => [...document.querySelectorAll('.log-big')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()));
  check(big.length === 5 && big.every((t) => /— nothing yet$/.test(t)), 'with nothing logged, the five big Log buttons say so: ' + JSON.stringify(big));

  await add({ type: 'feed', start: now - 3 * H, data: { method: 'bottle', contents: 'breastmilk', amount: 135 } });
  await add({ type: 'feed', start: now - 2 * H, data: { method: 'solids', items: [{ name: 'Banana', eaten: 1 }], food: 'Banana' } });
  await add({ type: 'diaper', start: now - 50 * M, data: { kind: 'wet' } });
  await add({ type: 'sleep', start: now - 4 * H, end: now - 95 * M });
  await page.reload(); await page.waitForSelector('.log-big');

  // ---------------------------------------------------------------- Home: one place for logging, with "since last" on it
  big = await page.evaluate(() => [...document.querySelectorAll('.log-big')].map((b) => b.innerText.replace(/\s+/g, ' ').trim()));
  check(/^🍼 Bottle 3h \d+m ago · \d.* 135 ml/.test(big[1]), 'the Bottle button says how long since the last bottle (not the solids after it): ' + big[1]);
  check(/^🧷 Diaper 50m ago · \d.*Wet/.test(big[3]) && /^🥣 Solids 2h 0m ago · \d.* Banana$/.test(big[2]) && /^😴 Sleep 1h 35m awake since \d/.test(big[4]), 'Solids, Diaper and Sleep say theirs: ' + JSON.stringify(big.slice(2)));
  const order = await page.evaluate(() => {
    const y = (sel) => document.querySelector(sel)?.getBoundingClientRect().top;
    return { log: y('.log-big'), more: y('.actions'), pet: y('#petFedBtn'), today: y('.today-strip'), since: [...document.querySelectorAll('#view h2')].map((h) => h.textContent) };
  });
  check(order.log < order.more && order.more < order.pet && order.pet < order.today, 'a reminder card sits under the Log buttons, so they do not move when it comes and goes');
  check(!order.since.includes('Since last') && order.since[0] === 'Log', 'there is no separate "Since last" section: ' + JSON.stringify(order.since));
  check(await page.evaluate(() => [...document.querySelectorAll('.actions .action')].map((b) => b.dataset.add).join() === 'pumping,growth,medicine,more'), 'the other kinds are one row under them');
  await shot(page, 'flow-1-home');

  // a running sleep
  await page.click('[data-add="sleep"]'); await page.click('#tGo');
  await page.waitForSelector('.sleep-timer');
  check(/Sleep (<1m|\d+m) asleep since \d/.test(await page.evaluate(() => document.querySelector('.log-big[data-add="sleep"]').innerText.replace(/\s+/g, ' '))), 'while asleep, the Sleep button counts the sleep: ' + await page.evaluate(() => document.querySelector('.log-big[data-add="sleep"]').innerText.replace(/\s+/g, ' ')));
  check(await page.evaluate(() => { const t = document.querySelector('.card.timer, .sleep-timer').getBoundingClientRect().top; return t < document.querySelector('.log-big').getBoundingClientRect().top; }), 'what is in progress stays on top');
  await page.click('[data-stop]'); await page.waitForSelector('.sleep-timer', { state: 'detached' });

  // ---------------------------------------------------------------- bottle: starts as the last one
  await page.waitForSelector('#toast', { state: 'hidden' });
  await page.click('[data-add="bottle"]'); await page.waitForSelector('#sheet input[name="amount"]');
  check(await page.inputValue('#sheet input[name="amount"]') === '135' && await page.isChecked('#sheet input[name="contents"][value="breastmilk"]'), 'a new bottle starts with the last bottle\'s amount and contents');
  const chips = await page.evaluate(() => [...document.querySelectorAll('#sheet [data-amt]')].map((b) => [b.textContent, b.getAttribute('aria-pressed')]));
  check(chips[0][0] === 'Same as last · 135 ml' && chips[0][1] === 'true' && chips.length === 7, 'the first chip is "Same as last", marked as chosen: ' + JSON.stringify(chips.slice(0, 2)));
  await shot(page, 'flow-2-bottle');
  await page.click('#sheet [data-amt="180"]');
  await page.click('#sheet [data-same]');
  check(await page.inputValue('#sheet input[name="amount"]') === '135', 'tapping it after another chip puts the amount back');
  await page.click('#sheet button[type="submit"]'); await closed(page);
  let feeds = (await list('&type=feed')).filter((e) => e.data.method === 'bottle');
  check(feeds.length === 2 && feeds[0].data.amount === 135 && feeds[0].data.contents === 'breastmilk', 'saved as shown, in two taps');
  // an edit is not touched by any of this
  await page.click('[data-tab="history"]'); await page.waitForSelector(`[data-edit="${feeds[1].id}"]`);
  await api('PUT', `entries/${feeds[0].id}`, { data: { method: 'bottle', contents: 'formula', amount: 60 } });
  await page.click(`[data-edit="${feeds[1].id}"]`); await page.waitForSelector('#sheet input[name="amount"]');
  check(await page.inputValue('#sheet input[name="amount"]') === '135' && !(await page.locator('#sheet [data-same]').count()), 'editing a bottle shows that bottle, with no "Same as last"');

  // ---------------------------------------------------------------- undo stays longer
  await page.click('#sheet [data-del]'); await closed(page);
  await page.waitForSelector('#toast:not([hidden]) button');
  await sleep(6000);
  check(await page.locator('#toast:not([hidden]) button').count() === 1, 'Undo is still there six seconds after a delete (it used to go after five)');
  await sleep(3000);
  check(await page.locator('#toast:not([hidden])').count() === 0, 'and gone after nine');
  await api('POST', `undelete/${feeds[1].id}`);

  // ---------------------------------------------------------------- diaper: colours only where they apply
  await page.click('[data-tab="home"]'); await page.waitForSelector('.log-big');
  await page.click('[data-add="diaper"]'); await page.waitForSelector('#sheet input[name="kind"]');
  check(await page.locator('#colorField').isHidden(), 'a wet diaper shows no colours');
  await shot(page, 'flow-3-diaper-wet');
  await page.click('#sheet input[name="kind"][value="dirty"] + *');
  check(await page.locator('#colorField').isVisible(), 'a dirty one does');
  await page.click('#sheet input[name="color"][value="green"] + *');
  await shot(page, 'flow-4-diaper-dirty');
  await page.click('#sheet input[name="kind"][value="wet"] + *');
  check(await page.locator('#colorField').isHidden(), 'back to wet hides them again');
  await page.click('#sheet button[type="submit"]'); await closed(page);
  let d = (await list('&type=diaper'))[0];
  check(d.data.kind === 'wet' && d.data.color === undefined, 'and a colour chosen before switching back is not saved with a wet diaper');
  const old = await add({ type: 'diaper', start: now - 5 * H, data: { kind: 'wet', color: 'yellow' } }); // logged before this change
  await page.click('[data-tab="history"]'); await page.waitForSelector(`[data-edit="${old.id}"]`);
  await page.click(`[data-edit="${old.id}"]`); await page.waitForSelector('#sheet input[name="kind"]');
  check(await page.locator('#colorField').isVisible() && await page.isChecked('#sheet input[name="color"][value="yellow"]'), 'an older wet diaper that has a colour still shows it');
  await page.fill('#sheet textarea[name="note"]', 'x');
  await page.click('#sheet button[type="submit"]'); await closed(page);
  check((await list('&type=diaper')).find((e) => e.id === old.id).data.color === 'yellow', 'and keeps it when saved');

  // ---------------------------------------------------------------- a half-filled form is not lost to a slip
  await page.click('[data-tab="home"]'); await page.waitForSelector('.log-big');
  await page.click('[data-add="solids"]'); await page.waitForSelector('#sheet .i-name');
  await page.mouse.click(20, 40); // outside the sheet
  await closed(page);
  check(true, 'a form nothing was entered in closes at a tap outside, without a question');
  await page.click('[data-add="solids"]'); await page.waitForSelector('#sheet .i-name');
  await page.fill('#sheet .i-name', 'Sweet potato');
  await page.mouse.click(20, 40);
  await page.waitForSelector('#dialog .dialog-msg');
  check(await page.evaluate(() => { const t = document.querySelector('#toast'); if (t.hidden) return true; const r = t.getBoundingClientRect(); return r.bottom < document.querySelector('#dialog').getBoundingClientRect().top; }), 'a message still showing moves to the top, clear of the question');
  check(/Close without saving what you entered\?/.test(await page.innerText('#dialog')) && /Keep editing/.test(await page.innerText('#dialog [data-no]')) && /Discard/.test(await page.innerText('#dialog [data-yes]')), 'once something is entered, a tap outside asks first');
  await shot(page, 'flow-5-keep-editing');
  await page.click('#dialog [data-no]');
  check(await page.locator('#sheetWrap').isVisible() && await page.inputValue('#sheet .i-name') === 'Sweet potato', '"Keep editing" leaves the form as it was');
  // a swipe down asks too
  await page.evaluate(() => {
    const sheet = document.querySelector('#sheet'), top = sheet.getBoundingClientRect().top + 20;
    const touch = (type, y) => sheet.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [new Touch({ identifier: 1, target: sheet, clientX: 195, clientY: y })] }));
    touch('touchstart', top); touch('touchmove', top + 60); touch('touchmove', top + 200); touch('touchend');
  });
  await page.waitForSelector('#dialog .dialog-msg');
  check(await page.locator('#sheetWrap').isVisible(), 'a swipe down asks as well');
  await page.click('#dialog [data-no]');
  await sleep(400);
  check(await page.evaluate(() => { const r = document.querySelector('#sheet').getBoundingClientRect(); return r.top < innerHeight - 100 && document.querySelector('#sheet').style.transform === ''; }), 'and the sheet is back in place after "Keep editing"');
  // the x in the corner asks too
  await page.click('#sheet > .sheet-x');
  await page.waitForSelector('#dialog .dialog-msg');
  check(await page.locator('#sheetWrap').isVisible(), 'so does the x in the corner');
  await page.click('#dialog [data-no]');
  // Cancel is said on purpose: no question
  await page.click('#sheet [data-close]'); await closed(page);
  check(!(await page.locator('#dialogWrap:not([hidden])').count()), 'the Cancel button closes without a question');
  await page.click('[data-add="solids"]'); await page.waitForSelector('#sheet .i-name');
  await page.fill('#sheet .i-name', 'Pear');
  await page.mouse.click(20, 40);
  await page.click('#dialog [data-yes]'); await closed(page);
  check((await list('&type=feed')).every((e) => !/Pear|Sweet potato/.test(e.data.food || '')), '"Discard" closes it and nothing was saved');
  // saving never asks
  await page.click('[data-add="medicine"]'); await page.waitForSelector('#sheet input[name="name"]');
  await page.fill('#sheet input[name="name"]', 'Vitamin D');
  await page.click('#sheet button[type="submit"]'); await closed(page);
  check(!(await page.locator('#dialogWrap:not([hidden])').count()) && (await list('&type=medicine')).length === 1, 'saving a form asks nothing');

  // ---------------------------------------------------------------- the sync dot
  await sleep(2500); // the "saved" message has gone
  check(await page.evaluate(() => { const b = document.querySelector('#sync'); const r = b.getBoundingClientRect(); const hit = document.elementFromPoint(r.left - 12, r.top + 4); return b.tagName === 'BUTTON' && b.getAttribute('aria-label') === 'Connected' && hit === b; }), 'the dot in the corner is a button with a name, and a tap near it lands on it');
  await page.click('#sync');
  check(/^Up to date\. Last checked at \d/.test(await toastText(page)), 'tapping it says the log is up to date and when that was checked: ' + JSON.stringify(await toastText(page)));
  await shot(page, 'flow-6-sync');
  await page.route('**/api/state*', (r) => r.abort());
  await page.evaluate(() => refresh().catch(() => {}));
  await page.waitForSelector('#sync.err');
  await sleep(2500);
  await page.click('#sync');
  check(/^Not connected/.test(await toastText(page)), 'and when the last request failed, that it is not connected');
  await page.unroute('**/api/state*');
  await page.evaluate(() => refresh());

  // ---------------------------------------------------------------- Summary: no tile for what is never logged
  await page.click('[data-tab="summary"]'); await page.waitForSelector('#trends svg');
  let tiles = await page.evaluate(() => [...document.querySelectorAll('.stat .k')].map((k) => k.textContent));
  check(tiles.length === 5 && !tiles.includes('Tummy time'), 'with no tummy time ever logged, Summary has no "Tummy time 0m" tile: ' + tiles.join(', '));
  await shot(page, 'flow-7-summary');
  await add({ type: 'tummy', start: now - 9 * 86400e3, end: now - 9 * 86400e3 + 5 * M });
  await page.click('[data-tab="home"]'); await page.click('[data-tab="summary"]'); await page.waitForSelector('#trends svg');
  tiles = await page.evaluate(() => [...document.querySelectorAll('.stat')].map((k) => k.innerText.replace(/\s+/g, ' ')));
  check(tiles.some((t) => /^Tummy time 0m today/i.test(t)), 'once it has been logged (here nine days ago), the tile is there, also on a day without any');

  // ---------------------------------------------------------------- Settings: babies and units on the tab, a menu for the rest
  await page.click('[data-tab="settings"]'); await page.waitForSelector('[data-set]');
  const menu = await page.evaluate(() => [...document.querySelectorAll('[data-set]')].map((b) => `${b.querySelector('b').textContent}: ${b.querySelector('.muted').textContent}`));
  check(JSON.stringify(menu.map((m) => m.split(':')[0])) === JSON.stringify(['Phone app', 'Calories', 'Quick options', 'Reminders', 'Data and backups']) && /^Calories: Formula 20, milk 20 kcal per fl oz$/.test(menu[1]) && /Feed Biscuit at /.test(menu[3]),
    'Settings has a menu of five lines, each saying what is set: ' + menu.join(' | '));
  check(await page.evaluate(() => ['#addBaby', '[data-baby]', '#units'].every((x) => document.querySelector(x)) && document.querySelectorAll('#units [role="radiogroup"]').length === 4 && !document.querySelector('#setTitle')),
    'the babies and the four units are on the Settings tab itself, not behind a line of the menu');
  check(await page.evaluate(() => { const u = [...document.querySelectorAll('#units > div')].map((d) => d.getBoundingClientRect()); return u[0].top === u[1].top && u[2].top === u[3].top && u[0].left === u[2].left && u[1].left > u[0].right; }),
    'the units stand two to a row');
  await shot(page, 'flow-8-settings');
  const has = {};
  for (const [id, title, sels] of [['calories', 'Calories', ['#nutrition', '#foodsBtn']], ['reminders', 'Reminders', ['#pet']], ['data', 'Data and backups', ['#importBtn', '#scanBtn', 'a[download]']]]) {
    await page.click(`[data-set="${id}"]`); await page.waitForSelector('#setTitle');
    has[id] = await page.evaluate(([t, list]) => document.querySelector('#setTitle').textContent === t && list.every((x) => document.querySelector(x)) && document.querySelectorAll('[data-set]').length === 0, [title, sels]);
    await shot(page, `flow-8-settings-${id}`);
    await page.click('#setBack'); await page.waitForSelector('[data-set]');
  }
  check(Object.values(has).every(Boolean), 'each of those lines opens its own page, and "Settings" leads back: ' + JSON.stringify(has));
  await page.click('[data-set="phone"]'); await page.waitForSelector('#sheetWrap:not([hidden]) .sheet-foot');
  check(/Phone app/.test(await page.innerText('#sheet h3')) && await page.locator('[data-set]').count() === 5, 'the "Phone app" line opens the list of phones straight away, over the tab');
  await page.keyboard.press('Escape'); await closed(page);
  await page.click('#units label:has(input[name="volume"][value="oz"])'); await sleep(400);
  check(await page.evaluate(() => document.querySelector('#units input[name="volume"]:checked').value === 'oz' && !!document.querySelector('[data-set]')) && (await api('GET', 'state')).body.prefs.volume === 'oz', 'a unit is changed right there on the tab, and saved');
  await page.click('#units label:has(input[name="volume"][value="ml"])'); await sleep(400);
  await page.click('[data-set="calories"]'); await page.waitForSelector('#nutrition');
  await page.click('[data-tab="home"]'); await page.click('[data-tab="settings"]'); await page.waitForSelector('[data-set]');
  check(await page.locator('#setTitle').count() === 0, 'coming back to the Settings tab from one of its pages starts at the top again');

  // ---------------------------------------------------------------- the page behind a sheet stays put
  {
    const cdp = await ctx.newCDPSession(page);
    // a finger put down at (x, y) and moved by dist (negative: upwards), in small steps
    const drag = async (x, y, dist) => {
      const pt = (yy) => [{ x, y: yy, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(y) });
      for (let i = 1; i <= 10; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(y + dist * i / 10) }); await sleep(16); }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    const at = () => page.evaluate(() => Math.round(scrollY));
    const push = async () => { // a wheel, a finger on the dimmed part, a finger on the sheet
      await page.mouse.move(195, 30); await page.mouse.wheel(0, 300); await sleep(250);
      await drag(195, 30, -200); await sleep(250);
      const r = await page.evaluate(() => { const b = [...document.querySelectorAll('.sheet')].filter((e) => e.getClientRects().length).pop().getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      await drag(r.x, r.y, -200); await sleep(250);
    };
    for (let i = 0; i < 12; i++) await add({ type: 'diaper', start: now - (i + 2) * 86400e3 / 6, data: { kind: 'wet' } });
    await page.click('[data-tab="history"]'); await page.waitForSelector('#hist .row');
    await drag(195, 500, -120); await sleep(300);
    const y0 = await at();
    check(y0 > 0, 'History is long enough to scroll here, and a finger scrolls it');
    await page.click('#hist .row[data-edit]'); await page.waitForSelector('#sheet form');
    await push();
    check(await at() === y0, 'with a form open, the page behind it does not scroll: ' + JSON.stringify([y0, await at()]));
    await page.click('#sheet #del, #sheet [data-del], #sheet .btn.danger');
    await page.waitForSelector('#dialogWrap:not([hidden])', { timeout: 1500 }).catch(() => {});
    if (await page.locator('#dialogWrap').isVisible()) {
      await push();
      check(await at() === y0, 'nor with a question on top of it');
      await page.keyboard.press('Escape'); await page.waitForSelector('#dialogWrap', { state: 'hidden' });
      await page.keyboard.press('Escape'); await closed(page);
    } else { // the entry was deleted with an Undo instead of a question
      await closed(page);
      await page.click('#toast button').catch(() => {});
    }
    await sleep(300);
    check(await page.evaluate(() => !document.documentElement.classList.contains('modal')), 'the lock is taken off when everything is closed');
    await page.mouse.move(195, 400); await page.mouse.wheel(0, 100); await sleep(250);
    check(await at() !== y0, 'and the page scrolls again');
    await page.click('[data-tab="settings"]'); await page.click('[data-set="calories"]'); await page.click('#foodsBtn'); await page.waitForSelector('#sheetWrap:not([hidden]) h3');
    const inner = await page.evaluate(() => { const s = document.querySelector('#sheet'); return s.scrollHeight > s.clientHeight + 40; });
    if (inner) {
      await sleep(500); // it slides up first
      const r = await page.evaluate(() => { const b = document.querySelector('#sheet').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
      const y1 = await at();
      await drag(r.x, r.y, -200); await sleep(300);
      check(await page.evaluate(() => document.querySelector('#sheet').scrollTop > 0) && await at() === y1, 'a long sheet still scrolls inside itself, and only itself');
    } else console.log('skip the food list is not long enough to scroll in this window');
    await page.keyboard.press('Escape'); await closed(page);
    await cdp.detach();
  }

  // ---------------------------------------------------------------- Plan: a one-tap start
  // (another baby, whose only entry today is a short sleep: not what starts a day by itself)
  const two = (await api('POST', 'babies', { name: 'Noa', birth: new Date(Date.now() - 150 * 86400e3).toISOString().slice(0, 10) })).body.id;
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const woke = Math.min(now - 5 * M, midnight.getTime() + 10 * M);
  const planPage = await ctx.newPage();
  planPage.on('pageerror', (e) => errors.push(e.message));
  await planPage.addInitScript((id) => localStorage.setItem('babyId', id), two);
  await planPage.goto(BASE); await planPage.waitForSelector('[data-add="bottle"]');
  await planPage.click('[data-tab="plan"]'); await planPage.waitForSelector('#startNow');
  check(!(await planPage.locator('#startOffer').count()), 'with nothing to go on, "Start today\'s plan" offers only now or a time to pick');
  if (woke >= midnight.getTime()) {
    await api('POST', 'entries', { baby_id: two, type: 'sleep', start: woke - 40 * M, end: woke });
    await planPage.reload(); await planPage.click('[data-tab="plan"]'); await planPage.waitForSelector('#startNow');
    const label = await planPage.locator('#startOffer').innerText().catch(() => '');
    check(/^Woke at \d/.test(label), 'after a wake-up today that did not start the day by itself, it offers that time: ' + JSON.stringify(label));
    await shot(planPage, 'flow-9-plan');
    await planPage.click('#startOffer'); await planPage.waitForSelector('.plan .prow');
    const set = (await api('GET', `state?baby_id=${two}`)).body.babies.find((b) => b.id === two).settings.wake_today;
    const want = new Date(woke); const hhmm = `${String(want.getHours()).padStart(2, '0')}:${String(want.getMinutes()).padStart(2, '0')}`;
    check(set && set.time === hhmm, 'and one tap starts the plan at that time: ' + JSON.stringify(set));
  } else console.log('skip the wake-up offer: run within five minutes after midnight');

  // ---------------------------------------------------------------- the pet's second feeding
  await page.click('[data-tab="settings"]'); await page.click('[data-set="reminders"]'); await page.waitForSelector('#pet');
  check(await page.inputValue('#pet input[name="pet_again_hours"]') === '', 'Settings has a "Second feeding" field, empty until it is set');
  await page.fill('#pet input[name="pet_again_hours"]', '30'); await page.press('#pet input[name="pet_again_hours"]', 'Tab');
  await sleep(400);
  check(/1 to 23 hours/.test(await toastText(page)) && await page.inputValue('#pet input[name="pet_again_hours"]') === '', 'more than 23 hours is refused, and says why');
  await page.fill('#pet input[name="pet_again_hours"]', '12'); await page.press('#pet input[name="pet_again_hours"]', 'Tab');
  await sleep(400);
  check((await api('GET', 'state')).body.prefs.pet_again_hours === 12, 'a number of hours is saved');
  await shot(page, 'flow-12-pet-setting');
  // When the second card shows, with the clock set by hand: breakfast at 7:00, marked fed at 7:10.
  const at = (h, m = 0) => new Date(2026, 5, 10, h, m).getTime();
  const cardAt = (prefs, t) => page.evaluate(([pr, now]) => {
    const real = Date.now, mine = S.prefs;
    S.prefs = { ...mine, pet_name: 'Biscuit', pet_time: '07:00', pet_again_hours: 12, pet_fed_at: 0, pet_fed2_at: 0, ...pr };
    Date.now = () => now;
    try { const d = document.createElement('div'); d.innerHTML = petCard(); return [...d.querySelectorAll('.pet-card')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()); } finally { Date.now = real; S.prefs = mine; }
  }, [prefs, t]);
  const fed = { pet_fed_at: at(7, 10) };
  let seen = await cardAt({}, at(9));
  check(seen.length === 1 && /^🐾 Feed Biscuit Due since 7:00 AM/.test(seen[0]), 'before the first feeding is marked there is one card, the morning one: ' + JSON.stringify(seen));
  check((await cardAt(fed, at(9))).length === 0 && (await cardAt(fed, at(16))).length === 0, 'marked fed at 7:10: no card that morning, nor at 4:00 PM');
  seen = await cardAt(fed, at(16, 15));
  check(seen.length === 1 && /^🐾 Feed Biscuit again Second feeding at 7:10 PM Fed$/.test(seen[0]), 'from 3 hours before, a second card says when: ' + JSON.stringify(seen));
  seen = await cardAt(fed, at(19, 40));
  check(seen.length === 1 && /^🐾 Feed Biscuit again Due since 7:10 PM · 30m ago Fed$/.test(seen[0]), '12 hours after the first, it is due: ' + JSON.stringify(seen));
  check((await cardAt({ ...fed, pet_fed2_at: at(18, 30) }, at(19, 40))).length === 0, 'not once it is marked fed, also when that was early');
  check((await cardAt({ ...fed, pet_fed2_at: at(-5) }, at(19, 40))).length === 1, 'yesterday\'s mark does not count for today');
  seen = await cardAt(fed, at(27, 59)); // 3:59 the next morning, never marked
  check(seen.length === 1 && /again/.test(seen[0]), 'it stays overnight if nobody marks it');
  seen = await cardAt(fed, at(28)); // 4:00: three hours before breakfast
  check(seen.length === 1 && /^🐾 Feed Biscuit Reminder at 7:00 AM Fed$/.test(seen[0]), 'until the next morning\'s card takes over: ' + JSON.stringify(seen));
  check((await cardAt({ pet_fed_at: at(16, 10) }, at(27))).length === 0, 'a first feeding so late that the second would run into the next morning gets none');
  check((await cardAt({ ...fed, pet_again_hours: undefined }, at(19, 40))).length === 0 && (await cardAt({ ...fed, pet_again_hours: 'x' }, at(19, 40))).length === 0, 'none when it is not set');
  check((await cardAt({ ...fed, pet_time: '' }, at(19, 40))).length === 0, 'none when the pet reminder is off');

  // Marking it, for real: breakfast a minute ago, and the second feeding one hour after the first.
  const t0 = new Date(Date.now() - M);
  if (t0.getDate() === new Date().getDate()) {
    await api('PUT', 'prefs', { pet_time: `${String(t0.getHours()).padStart(2, '0')}:${String(t0.getMinutes()).padStart(2, '0')}`, pet_again_hours: 1 });
    await page.click('[data-tab="home"]'); await page.waitForSelector('#petFedBtn');
    check(await page.locator('.pet-card').count() === 1, 'Home shows the morning card');
    await page.click('#petFedBtn');
    await page.waitForSelector('#petFed2Btn');
    const first = (await api('GET', 'state')).body.prefs.pet_fed_at;
    check(first > Date.now() - 10000 && await page.locator('.pet-card').count() === 1 && /Feed Biscuit again Second feeding at /.test((await page.innerText('.pet-card')).replace(/\s+/g, ' ')), '"Fed" on it brings up the second feeding (here an hour later)');
    await shot(page, 'flow-13-pet-second');
    await page.click('#petFed2Btn');
    await page.waitForSelector('.pet-card', { state: 'detached' });
    const after = (await api('GET', 'state')).body.prefs;
    check(after.pet_fed2_at >= first && after.pet_fed_at === first, '"Fed" on the second card marks the second feeding and leaves the first as it was');
    check(/Biscuit fed/.test(await toastText(page)), 'and says so');
  } else console.log('skip marking the pet fed: run later than a minute after midnight');
  await api('PUT', 'prefs', { pet_time: '00:01', pet_again_hours: '' });

  // ---------------------------------------------------------------- on the iPhone app (its answers stood in)
  const phone = await ctx.newPage();
  phone.on('pageerror', (e) => errors.push(e.message));
  let syncLine = 'Waiting to upload 2 changes to iCloud';
  await phone.route('**/api/state*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), local: true, direct: true, sync: syncLine, my_name: 'Dad', server: { host: '192.168.20.10', on: true, status: 'Waiting to reach your server (3 changes)' } } });
  });
  await phone.goto(BASE); await phone.waitForSelector('.log-big');
  check(await phone.evaluate(() => document.querySelector('#sync').classList.contains('wait') && document.querySelector('#sync').getAttribute('aria-label') === 'Waiting to upload 2 changes to iCloud'), 'on the iPhone app the dot is amber, and named, while changes wait for iCloud');
  await phone.click('#sync');
  check(await toastText(phone) === 'Waiting to upload 2 changes to iCloud', 'and a tap says what is waiting');
  syncLine = 'Backed up to iCloud at 3:15 PM';
  await phone.evaluate(() => refresh());
  await sleep(2500);
  await phone.click('#sync');
  check(await toastText(phone) === 'Backed up to iCloud at 3:15 PM' && await phone.evaluate(() => !document.querySelector('#sync').classList.contains('wait')), 'or that it is backed up, with the dot green again');
  await phone.click('[data-tab="settings"]'); await phone.waitForSelector('[data-set]');
  check(await phone.innerText('[data-set="data"] .muted') === 'Backed up to iCloud at 3:15 PM', 'on the iPhone, the menu says on its "Data and backups" line how the backup stands');
  await phone.waitForSelector('#toast', { state: 'hidden' });
  await shot(phone, 'flow-10-settings-iphone');
  await phone.click('[data-set="family"]'); await phone.waitForSelector('#myName');
  const name = await phone.evaluate(() => {
    const row = document.querySelector('#myName').closest('.settings-row'), words = row.querySelector('span'), sub = words.querySelector('.muted');
    const lines = (el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    return { sub: lines(sub), words: Math.round(words.getBoundingClientRect().width), input: Math.round(document.querySelector('#myName').getBoundingClientRect().width), row: Math.round(row.getBoundingClientRect().width) };
  });
  check(name.sub <= 2 && name.words >= 140 && name.input >= 120 && name.words + name.input <= name.row, 'the "Your name" row reads as a sentence beside its field, not one word per line: ' + JSON.stringify(name));
  const fam = await phone.evaluate(() => ['#shareBaby', '#peopleBaby', '#myName'].every((x) => document.querySelector(x)) && !document.querySelector('#backupBtn'));
  await shot(phone, 'flow-10-settings-iphone-family');
  await phone.click('#setBack'); await phone.click('[data-set="data"]'); await phone.waitForSelector('#backupBtn');
  const dat = await phone.evaluate(() => ['#backupBtn', '#leaveLocal', '#importServer', '#importBtn'].every((x) => document.querySelector(x)) && !document.querySelector('#myName'));
  check(fam && dat, 'sharing is on the "Family and sharing" page; where the log is kept, and its copies, on "Data and backups"');
  const mir = await phone.evaluate(() => { const i = document.querySelector('#mirrorOn'); return i && i.checked && i.closest('.settings-row').innerText; });
  check(/Keep my server up to date/.test(mir) && /Waiting to reach your server \(3 changes\)/.test(mir), 'and the switch that keeps the paired server up to date says how that stands');
  await phone.waitForSelector('#toast', { state: 'hidden' });
  await shot(phone, 'flow-11-settings-iphone-data');
  await phone.click('#setBack'); await phone.click('[data-set="reminders"]'); await phone.waitForSelector('#pet');
  await shot(phone, 'flow-11-settings-iphone-reminders');

  // ---------------------------------------------------------------- a new wake being entered stays while another is corrected
  {
    const kid = (await api('POST', 'babies', { name: 'Wakes', birth: new Date(Date.now() - 200 * 86400e3).toISOString().slice(0, 10) })).body.id;
    const t = Math.floor(Date.now() / M) * M;
    await api('POST', 'entries', { baby_id: kid, type: 'sleep', start: t - 5 * H, end: null, data: { wakes: [{ start: t - 4 * H, end: t - 4 * H + 10 * M }] } });
    await page.evaluate((id) => localStorage.setItem('babyId', id), kid);
    await page.reload(); await page.waitForSelector('.sleep-timer');
    const wakes = async () => (await api('GET', `entries?baby_id=${kid}`)).body.find((e) => e.type === 'sleep').data.wakes;
    // what the time picker does when a time is chosen
    const setTime = (row, which, ms) => page.evaluate(([row, which, ms]) => {
      const input = document.querySelector(row).querySelectorAll('input[type="hidden"]')[which];
      input.value = toInput(ms);
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, [row, which, ms]);
    const draft = () => page.evaluate(() => [...document.querySelectorAll('[data-pending] input[type="hidden"]')].map((i) => i.value));
    const expected = (s, e) => page.evaluate(([s, e]) => [toInput(s), e ? toInput(e) : ''], [s, e]);

    await page.click('.sleep-timer [data-open]'); await page.click('#addLive');
    await setTime('[data-pending]', 0, t - 2 * H);
    await setTime('[data-pending]', 1, t - 2 * H + 20 * M);
    await setTime('[data-live="0"]', 1, t - 4 * H + 30 * M);
    await sleep(600);
    check((await wakes())[0].end === t - 4 * H + 30 * M, 'correcting a saved wake saves it');
    check(JSON.stringify(await draft()) === JSON.stringify(await expected(t - 2 * H, t - 2 * H + 20 * M)), 'and keeps the new wake that is still being entered: ' + JSON.stringify(await draft()));
    check(await page.evaluate(() => document.querySelector('#addLive').hidden), 'with no second empty row on offer');
    check((await wakes()).length === 1, 'which is not saved yet');

    if (!(await draft()).length) await page.click('#addLive');
    await setTime('[data-pending]', 0, t - 4 * H + 5 * M); // overlaps the saved one
    await page.click('[data-add-live]'); await sleep(600);
    check((await draft()).length === 2 && (await wakes()).length === 1, 'a refused new wake stays in the form to be put right');

    await setTime('[data-pending]', 0, t - 2 * H);
    await page.click('[data-add-live]'); await sleep(600);
    check((await wakes()).length === 2 && !(await draft()).length, 'Add wake saves it once, and the new row is gone');

    await page.click('#addLive'); await setTime('[data-pending]', 0, t - H);
    await page.click('[data-live="0"] .x'); await sleep(600);
    check((await wakes()).length === 1 && (await draft()).length === 2, 'removing a saved wake keeps the new one too');

    // a time picker open on the new wake while another change is still being saved
    await page.route('**/api/entries/*', async (r) => { await sleep(700); await r.continue(); });
    const first = (await wakes())[0];
    await setTime('[data-live="0"]', 1, first.end - 3 * M);
    await page.click('[data-pending] .when-btn'); await page.waitForSelector('#dialog [data-done]');
    await sleep(1600);
    await page.locator('#dialog [data-wheel="m"]').press('ArrowUp');
    const before = await draft();
    await page.click('#dialog [data-done]'); await sleep(200);
    check((await wakes())[0].end === first.end - 3 * M && (await draft())[0] !== before[0] && !!(await draft())[0], 'a time chosen for it while another change is saved is kept: ' + JSON.stringify([before, await draft()]));
    await page.unroute('**/api/entries/*');

    // "Went to sleep" changed, and refused because the sleep was changed on another phone
    const kept = JSON.stringify(await draft());
    const setStart = (ms) => page.evaluate((ms) => { const i = document.querySelector('#tStart'); i.value = toInput(ms); i.dispatchEvent(new Event('change', { bubbles: true })); }, ms);
    await setStart(t - 5 * H + 5 * M); await sleep(600);
    const run = async () => (await api('GET', `entries?baby_id=${kid}`)).body.find((e) => e.type === 'sleep');
    check((await run()).start === t - 5 * H + 5 * M && JSON.stringify(await draft()) === kept, 'changing "Went to sleep" keeps it');
    await api('PUT', `entries/${(await run()).id}`, { note: 'from another phone' });
    await setStart(t - 5 * H + 10 * M); await sleep(600);
    check((await run()).start === t - 5 * H + 5 * M && JSON.stringify(await draft()) === kept, 'also when that is refused');
    await api('PUT', `entries/${(await run()).id}`, { note: 'again' });
    await page.evaluate(() => refresh()); await sleep(400);
    check(JSON.stringify(await draft()) === kept, 'and when the page refreshes');

    // leaving the sheet without adding it asks first
    for (const [how, go] of [['Escape', () => page.keyboard.press('Escape')], ['Awake', () => page.click('#tWake')], ['Stop', () => page.click('#tStop')]]) {
      await go(); await page.waitForSelector('#dialog [data-no]');
      await page.click('#dialog [data-no]'); await sleep(200);
      check(JSON.stringify(await draft()) === kept && (await run()).end == null && (await wakes()).length === 1, `${how} asks before the new wake is thrown away, and "Keep editing" keeps it`);
    }
    await page.keyboard.press('Escape'); await page.click('#dialog [data-yes]'); await closed(page);
    await page.click('.sleep-timer [data-open]'); await page.click('#addLive');
    check((await wakes()).length === 1, '"Discard" leaves it out');
    await page.keyboard.press('Escape'); await closed(page);
    check(true, 'a new wake nobody has set a time for closes without a question');
  }

  const real = errors.filter((e) => !/Failed to fetch|Can't reach|NetworkError/.test(e)); // the cut connection above
  check(real.length === 0, 'no script errors on the pages' + (real.length ? ': ' + real.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
