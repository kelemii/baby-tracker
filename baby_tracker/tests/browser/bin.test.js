// Undo and "Recently deleted", driven through the real screens in a browser
// against the real server (a database in a temporary folder).
//
// Run: node baby_tracker/tests/browser/bin.test.js
// With SHOTS=<folder> it also saves pictures of the new screens there.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18098, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-bin-'));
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
  const shot = async (page, name) => { if (SHOTS) await sleep(600); /* let a sheet finish sliding in */ if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };

  const baby = (await api('POST', 'babies', { name: 'Mia' })).body.id;
  const now = Date.now(), H = 3600000;
  const add = async (e) => (await api('POST', 'entries', { baby_id: baby, ...e })).body;
  const bottle = await add({ type: 'feed', start: now - 2 * H, data: { method: 'bottle', amount: 120 } });
  const diaper = await add({ type: 'diaper', start: now - H, data: { kind: 'wet' } });
  const note = await add({ type: 'note', start: now - 3 * H, note: 'First giggle' });
  const kept = async () => (await api('GET', `entries?baby_id=${baby}`)).body;
  const binned = async () => (await api('GET', `entries?baby_id=${baby}&deleted=1`)).body;

  const A = await ctx.newPage();
  A.on('pageerror', (e) => errors.push(e.message));
  await A.goto(BASE);
  await A.click('[data-tab="history"]');
  await A.waitForSelector(`[data-edit="${bottle.id}"]`);
  check(!(await A.locator('#binOpen').count()), 'with nothing deleted, History has no "Recently deleted" button');

  // ---- undo an edit
  await A.click(`[data-edit="${note.id}"]`);
  await A.fill('#sheet textarea[name="note"]', 'First laugh');
  await A.evaluate(() => document.querySelector('#sheet form').requestSubmit());
  await A.waitForSelector('#sheetWrap', { state: 'hidden' });
  await A.waitForSelector('#toast:not([hidden]) button');
  let cur = (await kept()).find((e) => e.id === note.id);
  check(cur.note === 'First laugh' && /saved/.test(await toastText(A)) && /Undo/.test(await toastText(A)), 'after an edit the toast offers Undo');
  await shot(A, '1-edit-undo');
  await A.click('#toast button');
  await A.waitForFunction(() => /undone/.test(document.querySelector('#toast')?.innerText || ''));
  cur = (await kept()).find((e) => e.id === note.id);
  check(cur.note === 'First giggle' && cur.start === note.start && (await kept()).length === 3, 'Undo puts the entry back as it was, and adds nothing');

  // ---- undo an edit that someone else has changed since: refused, their change stays
  await A.click(`[data-edit="${bottle.id}"]`);
  await A.fill('#sheet input[name="amount"]', '5');
  await A.evaluate(() => document.querySelector('#sheet form').requestSubmit());
  await A.waitForSelector('#toast:not([hidden]) button');
  const mine = (await kept()).find((e) => e.id === bottle.id);
  await api('PUT', `entries/${bottle.id}`, { note: 'spat up a little' }); // another phone
  await A.click('#toast button');
  await sleep(600);
  cur = (await kept()).find((e) => e.id === bottle.id);
  check(cur.note === 'spat up a little' && cur.data.amount === mine.data.amount && /changed/i.test(await toastText(A)),
    'Undo of an edit does not overwrite a change someone made since: ' + JSON.stringify(await toastText(A)));

  // ---- delete, then Undo: the same entry comes back
  await A.click('[data-tab="history"]');
  await A.click(`[data-edit="${diaper.id}"]`);
  await A.click('#sheet [data-del]');
  await A.waitForSelector('#toast:not([hidden]) button');
  check(!(await kept()).some((e) => e.id === diaper.id) && (await binned()).length === 1, 'Delete hides the entry and keeps it');
  await shot(A, '2-delete-undo');
  await A.click('#toast button');
  await A.waitForFunction(() => /restored/.test(document.querySelector('#toast')?.innerText || ''));
  const back = (await kept()).find((e) => e.id === diaper.id);
  check(back && back.start === diaper.start && back.created_at === diaper.created_at && (await kept()).length === 3 && !(await binned()).length,
    'Undo brings back the same entry (same id and times), not a copy');

  // ---- Recently deleted
  await A.click(`[data-edit="${diaper.id}"]`);
  await A.click('#sheet [data-del]');
  await A.click(`[data-edit="${note.id}"]`);
  await A.click('#sheet [data-del]');
  await A.waitForFunction(() => /\(2\)/.test(document.querySelector('#binOpen')?.innerText || ''), null, { timeout: 5000 }).catch(() => {});
  check(/Recently deleted \(2\)/.test(await A.locator('#binOpen').innerText()), 'History shows how many entries can still be brought back');
  await A.waitForSelector('#toast', { state: 'hidden', timeout: 9000 });
  await shot(A, '3-history-button');
  await A.click('#binOpen');
  await A.waitForSelector('.bin-row');
  const rows = await A.locator('.bin-row').allInnerTexts();
  check(rows.length === 2 && /First giggle/.test(rows.join(' ')) && rows.every((r) => /30 days left/.test(r) && /Restore/.test(r)),
    'the list shows each deleted entry, how long it is kept, and Restore');
  await shot(A, '4-recently-deleted');
  await A.click(`[data-undelete="${note.id}"]`);
  await A.waitForFunction(() => document.querySelectorAll('.bin-row:not([hidden])').length === 1);
  check((await kept()).some((e) => e.id === note.id) && (await binned()).length === 1, 'Restore brings one back and leaves the other');
  await A.click(`[data-undelete="${diaper.id}"]`);
  await A.waitForSelector('#bin .empty');
  check((await kept()).length === 3, 'restoring the last one empties the list');
  await A.click('#sheet [data-close]');
  await A.waitForSelector(`[data-edit="${note.id}"]`);
  check(!(await A.locator('#binOpen').count()), 'and the button goes away again');

  // ---- one that was removed for good meanwhile
  await api('DELETE', `entries/${diaper.id}`);
  await A.reload();
  await A.click('[data-tab="history"]');
  await A.click('#binOpen');
  await A.waitForSelector('.bin-row');
  await A.route('**/api/undelete/*', (r) => r.fulfill({ status: 404, contentType: 'application/json', body: '{"error":"This entry can no longer be brought back"}' }));
  await A.click('[data-undelete]');
  await sleep(400);
  check(/no longer/.test(await toastText(A)) && await A.locator('.bin-row').count() === 1, 'an entry that can no longer be restored says so');

  const real = errors.filter((e) => !/Someone else just changed this|no longer be brought back/.test(e)); // those are shown to the person, as tested above
  check(real.length === 0, 'no script errors on the page' + (real.length ? ': ' + real.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
