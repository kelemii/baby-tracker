// When the screens have the iPhone app ask for permission to send notifications: only once
// someone switches a reminder on or taps Allow, never on opening. (When the app asks by
// itself is checked in the app's own repository.) The app itself is stood in for, so this
// checks what the screens tell it, not iOS's own question.
//
// Run: node baby_tracker/tests/browser/notify.test.js
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18087, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-notify-'));
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}

(async () => {
  await startServer();
  await fetch(BASE + 'api/babies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Mia' }) });
  const browser = await chromium.launch();
  const plain = await browser.newPage();
  await plain.goto(BASE);
  check(await plain.title() === 'Baby Tracker', 'in Home Assistant the page keeps the add-on\'s name');
  await plain.waitForSelector('[data-add="medicine"]'); await plain.evaluate(() => { S.tab = 'settings'; settingsGo('reminders'); });
  check(await plain.locator('#pet').count() === 1 && !await plain.locator('#lockScreen').count(), 'and has no Lock Screen settings');
  await plain.close();

  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.sent = [];
    const st = window.phone = { permission: 'ask', rinse: true, bath: true, feed: false, medicine: true, pet: true };
    window.webkit = { messageHandlers: { bt: { postMessage: async (m) => {
      sent.push(m);
      if (m.type === 'setNotify') st[m.key] = m.on;
      if (m.type === 'askNotify' || (m.type === 'setNotify' && m.on)) { if (st.permission === 'ask') st.permission = st.answer || 'granted'; }
      return { ...st };
    } } } };
  });
  const asked = () => page.evaluate(() => sent.filter((m) => m.type === 'askNotify').length);
  const reminders = async () => { await page.click('[data-tab="settings"]'); await page.evaluate(() => settingsGo('reminders')); await page.waitForSelector('#notify [data-n]'); };

  await page.goto(BASE);
  await page.waitForSelector('[data-add="medicine"]');
  check(await page.title() === 'Naplet', 'in the iPhone app it is called Naplet');
  await reminders();
  check(await asked() === 0 && (await page.innerText('#notify')).includes('None of these are sent until you allow'), 'opening the app and Settings asks nothing, and says nothing is sent yet');
  await page.click('#nAllow');
  await page.waitForSelector('#nAllow', { state: 'detached' });
  check(await asked() === 1, 'Allow has the app ask');

  // the medicine reminder
  await page.reload(); await page.waitForSelector('[data-add="medicine"]');
  const dose = async (name, hours, remind) => {
    await page.click('[data-add="medicine"]');
    await page.fill('#sheet [name="name"]', name);
    if (hours) await page.fill('#sheet [name="hours"]', hours);
    if (remind) await page.check('#sheet [name="remind"]');
    await page.click('#sheet button[type="submit"]');
    await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  };
  await dose('Iron', '6', false);
  check(await asked() === 0, 'a medicine limit without a reminder asks nothing');
  await dose('Vitamin D', '24', true);
  check(await asked() === 1, 'one with a reminder does');

  // the pet, and an answer of no
  await page.reload(); await page.waitForSelector('[data-add="medicine"]');
  await page.evaluate(() => { phone.answer = 'denied'; });
  await reminders();
  await page.fill('[name="pet_name"]', 'Rex'); await page.locator('[name="pet_name"]').blur();
  await page.waitForFunction(() => S.prefs.pet_name === 'Rex');
  check(await asked() === 0, 'the pet\'s name asks nothing');
  await page.fill('[name="pet_time"]', '07:00'); await page.locator('[name="pet_time"]').blur();
  await page.waitForSelector('#nSettings');
  check(await asked() === 1 && (await page.innerText('#notify')).includes('turned off for Naplet'), 'a feeding time does, and after "no" the way to iPhone Settings is shown');

  // what shows on the Lock Screen
  check(await page.locator('#lockScreen').innerText() === '', 'an app too old to know the Lock Screen settings shows none');
  await page.evaluate(() => {
    window.lock = { sleep: true, nursing: true, from: '19:00', until: '06:00', allowed: true };
    const old = webkit.messageHandlers.bt.postMessage;
    webkit.messageHandlers.bt.postMessage = async (m) => {
      if (!/LockScreen$/.test(m.type)) return old(m);
      sent.push(m);
      if (window.lockFails && m.type === 'setLockScreen') throw new Error('no');
      if (m.type === 'setLockScreen') for (const k of ['sleep', 'nursing', 'from', 'until']) if (k in m) lock[k] = m[k];
      return { ...lock };
    };
  });
  const lockPage = async () => { await page.evaluate(() => settingsGo('reminders')); await page.waitForSelector('[data-lock]', { state: 'attached' }); };
  const when = () => page.innerText('#lockWhen').then((t) => t.replace(/\s/g, ' '));
  const lastSet = () => page.evaluate(() => sent.filter((m) => m.type === 'setLockScreen').pop());
  await lockPage();
  check(await when() === 'A sleep that starts between 7:00 PM and 6:00 AM' && await page.inputValue('[data-lock="from"]') === '19:00' && await page.isChecked('[data-lock="nursing"]')
    && !await page.locator('#lockSettings').count(), 'the app\'s settings are shown: ' + await when());
  if (process.env.SHOTS) await page.locator('#lockScreen').screenshot({ path: path.join(process.env.SHOTS, 'lock-screen.png') });
  await page.fill('[data-lock="from"]', '18:30'); await page.waitForFunction(() => /6:30/.test(document.querySelector('#lockWhen').innerText));
  check(JSON.stringify(await lastSet()) === '{"type":"setLockScreen","from":"18:30"}', 'a time is sent to the app by itself, and the line says it');
  await page.fill('[data-lock="from"]', ''); await page.waitForFunction(() => document.querySelector('[data-lock="from"]').value === '18:30');
  check((await lastSet()).from === '18:30', 'an emptied time goes back to what is set');
  await page.fill('[data-lock="until"]', '18:30'); await page.waitForFunction(() => /Every sleep/.test(document.querySelector('#lockWhen').innerText));
  check(true, 'the same time twice reads as every sleep');
  await page.click('[data-lock="sleep"]'); await page.waitForSelector('[data-lock="from"]', { state: 'hidden' });
  check((await lastSet()).sleep === false && await when() === 'Not shown', 'with sleep off, its times are not on offer');
  await page.click('[data-lock="nursing"]'); await page.waitForFunction(() => lock.nursing === false);
  await page.evaluate(() => { window.lockFails = true; });
  await page.click('[data-lock="nursing"]'); await page.waitForFunction(() => !document.querySelector('[data-lock="nursing"]').checked);
  check(!await page.isChecked('[data-lock="nursing"]'), 'a switch the app did not take goes back');
  await page.evaluate(() => { lock.allowed = false; });
  await lockPage(); await page.click('#lockSettings');
  check(/turned off for Naplet/.test(await page.innerText('#lockScreen')) && await page.evaluate(() => sent.at(-1).type === 'openSettings'), 'Live Activities turned off in iOS: says so, and opens iPhone Settings');
  check(!errors.length, 'no errors on the page' + (errors.length ? `: ${errors[0]}` : ''));
  await browser.close();
  srv.kill();
  console.log(`${n - fails}/${n} passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); srv?.kill(); process.exit(1); });
