// The "Backups on this iPhone" screens. The copies themselves are made by the
// iPhone app (ios/BabyTracker/Local/Backup.swift, tested by ios/tests): here the
// phone's answers are stood in for, and the screens are driven in a browser.
//
// Run: node baby_tracker/tests/browser/backup.test.js
// With SHOTS=<folder> it also saves pictures of the screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18097, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-backup-'));
const SHOTS = process.env.SHOTS;
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}
// With AXE_CORE=<folder of axe-core> the sheets are also run through axe.
let axeSource = null;
try { axeSource = fs.readFileSync(path.join(process.env.AXE_CORE || '', 'axe.min.js'), 'utf8'); } catch { /* not installed: skipped */ }
// What a screen reader needs of the open sheet: a named dialog that holds the focus, the page
// behind out of reach, and a name on every control.
const sheetIsUsable = async (page) => {
  const plain = await page.evaluate(() => {
    const sheet = document.querySelector('#sheet');
    const name = (el) => (el.getAttribute('aria-label') || (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '').join(' ')
      || el.closest('label')?.textContent || el.textContent || '').trim();
    const unnamed = [...sheet.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => !name(el)).map((el) => el.outerHTML.slice(0, 80));
    const problems = [];
    if (sheet.getAttribute('role') !== 'dialog' || !name(sheet)) problems.push('the sheet is not a named dialog');
    if (!sheet.contains(document.activeElement)) problems.push('focus is not in the sheet');
    if (!document.querySelector('#view').closest('[inert]')) problems.push('the page behind can be reached');
    if (unnamed.length) problems.push('no name: ' + unnamed.join(' | '));
    return problems;
  });
  if (axeSource) {
    await page.evaluate(axeSource);
    plain.push(...await page.evaluate(async () => (await window.axe.run(document.querySelector('#sheet'), { resultTypes: ['violations'] })).violations
      .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `axe ${v.id}: ${v.nodes[0].target.join(' ')}`)));
  }
  return plain;
};
const toastText = (page) => page.locator('#toast:not([hidden])').innerText().catch(() => '');

(async () => {
  await startServer();
  await fetch(BASE + 'api/babies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Mia' }) });
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
  const shot = async (page, name) => { if (SHOTS) { await sleep(600); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const errors = [];
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));

  // the add-on never offers it
  await page.goto(BASE);
  await page.click('[data-tab="settings"]'); await page.click('[data-set="data"]');
  await page.waitForSelector('#importBtn');
  check(!(await page.locator('#backupBtn').count()), 'the add-on (Home Assistant has its own backups) does not show the row');

  // ---- as on the phone
  const day = 86400000, now = Date.now();
  const name = (kind, at, count) => `${kind}-${String(at).padStart(13, '0')}-${count}.sqlite`;
  let backups = [
    { name: name('auto', now - 3600000, 1204), kind: 'auto', at: now - 3600000, entries: 1204, size: 412000 },
    { name: name('auto', now - day, 1198), kind: 'auto', at: now - day, entries: 1198, size: 409000 },
    { name: name('before-join', now - 3 * day, 1150), kind: 'before-join', at: now - 3 * day, entries: 1150, size: 398000 },
    { name: name('auto', now - 9 * day, 1101), kind: 'auto', at: now - 9 * day, entries: 1101, size: 1310000 },
  ];
  const yesterday = backups[1].name, gone = backups[3].name;
  const calls = [];
  await page.route('**/api/state*', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json()), local: true, direct: true, sync: 'Up to date with iCloud', my_name: 'Dad' } });
  });
  await page.route('**/api/backups**', async (route) => {
    const req = route.request(), url = new URL(req.url()), parts = url.pathname.split('/api/backups')[1].split('/').filter(Boolean);
    calls.push(`${req.method()} ${parts.map(decodeURIComponent).join('/')} ${req.postData() || ''}`.trim());
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    const overview = () => ({ backups, last: backups[0].at, error: null, keep_daily: 7, keep_weekly: 5 });
    const children = [
      { id: 1, name: 'Mia', skipped: null, added: false, missing: 3, changed: 2, binned: 1, appointments: 1 },
      { id: 2, name: '<b>Theo</b>', skipped: 'Shared with you: only someone with full access can restore it.', added: false, missing: 0, changed: 0, binned: 0, appointments: 0 },
    ];
    if (req.method() === 'GET' && !parts.length) return json(overview());
    if (req.method() === 'POST' && !parts.length) {
      backups = [{ name: name('manual', now, 1204), kind: 'manual', at: now, entries: 1204, size: 412000 }, ...backups];
      return json(overview());
    }
    if (req.method() === 'GET' && parts.length === 1) {
      if (decodeURIComponent(parts[0]) === gone) return json({ error: 'That backup is no longer kept' }, 404);
      return json({ name: decodeURIComponent(parts[0]), at: backups[1].at, children });
    }
    if (req.method() === 'POST' && parts[1] === 'restore') return json({ ok: true, children, changed: JSON.parse(req.postData()).changed, before: 'x' });
    return json({ error: 'not found' }, 404);
  });
  await page.reload();
  await page.click('[data-tab="settings"]'); await page.click('[data-set="data"]');
  await page.waitForSelector('#backupBtn');
  await page.locator('#backupBtn').scrollIntoViewIfNeeded();
  await shot(page, '5-settings-row');
  await page.click('#backupBtn');
  await page.waitForSelector('[data-backup]');
  const rows = await page.locator('[data-backup]').allInnerTexts();
  check(rows.length === 4 && /Daily copy · 1204 entries · 402 KB/.test(rows[0]) && /Before joining a shared log/.test(rows[2]) && /1\.2 MB/.test(rows[3]),
    'the list shows each copy: when, what kind, how many entries, how big');
  await shot(page, '6-backups');
  let problems = await sheetIsUsable(page);
  check(!problems.length, 'the list of copies can be used with VoiceOver and a keyboard' + (problems.length ? ': ' + problems.join('; ') : ''));

  await page.click('#backupNow');
  await page.waitForFunction(() => document.querySelectorAll('[data-backup]').length === 5);
  check(calls.includes('POST') && /Made by you/.test(await page.locator('[data-backup]').first().innerText()), '"Back up now" makes a copy and shows it');

  // a copy that has since been removed
  await page.click(`[data-backup="${gone}"]`);
  await sleep(500);
  check(/no longer kept/.test(await toastText(page)) && await page.locator('[data-backup]').count() === 5, 'a copy that is gone says so and the list stays');

  await page.click(`[data-backup="${yesterday}"]`);
  await page.waitForSelector('#backupRestore');
  const text = await page.locator('#sheet').innerText();
  check(/3 entries to bring back/.test(text) && /1 appointment to bring back/.test(text) && /2 entries were changed since/.test(text)
    && /1 entry is in Recently deleted/.test(text) && /only someone with full access/.test(text), 'before restoring, the screen says what would come back, child by child');
  check(/<b>Theo<\/b>/.test(text) && !(await page.locator('#sheet b b').count()), 'a name is shown as text, never as markup');
  problems = await sheetIsUsable(page);
  check(!problems.length, 'and so can the restore screen' + (problems.length ? ': ' + problems.join('; ') : ''));
  if (SHOTS) { // a tidy picture: no leftover message, an ordinary name
    await page.waitForSelector('#toast', { state: 'hidden', timeout: 9000 });
    await page.evaluate(() => { for (const b of document.querySelectorAll('#sheet b')) if (b.textContent.includes('Theo')) b.textContent = 'Theo'; });
  }
  await shot(page, '7-restore');
  await page.click('#backupBack');
  await page.waitForSelector('[data-backup]');
  check(true, 'Back returns to the list');

  await page.click(`[data-backup="${yesterday}"]`);
  await page.waitForSelector('#backupRestore');
  await page.check('#backupChanged');
  await page.click('#backupRestore');
  await page.waitForSelector('#sheetWrap', { state: 'hidden' });
  check(calls.some((c) => c === `POST ${yesterday}/restore {"changed":true}`) && /5 entries restored/.test(await toastText(page)),
    'Restore sends the choice and says what was done: ' + JSON.stringify(await toastText(page)));

  check(errors.length === 0, 'no script errors on the page' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
