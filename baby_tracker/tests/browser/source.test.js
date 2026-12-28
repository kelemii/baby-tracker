// The same screens, whether the iPhone app has the log on the phone or on a server: what
// differs, what an add-on older than the app looks like, and the iCloud switch. The app's
// bridges are stood in for here; the app's own repository tests its side of them.
//
// Run: node baby_tracker/tests/browser/source.test.js
// With SHOTS=<folder> it also saves pictures; with AXE_CORE=<folder of axe-core> it runs axe.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18088, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-source-'));
const SHOTS = process.env.SHOTS;
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}
let axeSource = null;
try { axeSource = fs.readFileSync(path.join(process.env.AXE_CORE || '', 'axe.min.js'), 'utf8'); } catch { /* not installed: skipped */ }
const axe = async (page, where) => {
  if (!axeSource) return;
  await page.waitForTimeout(400);
  await page.evaluate(axeSource);
  const bad = await page.evaluate(async () => (await window.axe.run(document, { resultTypes: ['violations'] })).violations
    .filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes[0].target.join(' ')}`));
  check(!bad.length, `axe finds nothing serious: ${where}` + (bad.length ? ': ' + bad.join('; ') : ''));
};

(async () => {
  await startServer();
  const post = (p, body) => fetch(BASE + 'api/' + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const mia = await post('babies', { name: 'Mia' }), theo = await post('babies', { name: 'Theo' });
  await post('entries', { baby_id: mia.id, type: 'feed', start: Date.now() - 3600e3, data: { method: 'bottle', contents: 'formula', amount: 120 } });
  const browser = await chromium.launch();

  // The app around the page. `change` turns the server's state into the one to show; `sent`
  // has what the page told the app, `asked` what it asked for.
  async function app(change = (st) => st) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, deviceScaleFactor: SHOTS ? 2 : 1 });
    const page = await ctx.newPage();
    const it = { page, ctx, change, down: false, cloud: true, sent: [], asked: [], errors: [], refuse: null };
    page.on('pageerror', (e) => it.errors.push(e.message));
    await page.exposeFunction('__api', async ({ method, path: p, body }) => {
      it.asked.push(`${method} ${p}`);
      if (it.down) return { status: 0, data: { error: "Can't reach your server." } };
      if (it.refuse && method !== 'GET') return it.refuse;
      const r = await fetch(BASE + 'api/' + p, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
      let data = await r.json();
      if (r.ok && p.split('?')[0] === 'state') data = it.change({ ...data, direct: true });
      return { status: r.status, data };
    });
    await page.exposeFunction('__bt', async (m) => {
      it.sent.push(m);
      if (m.type === 'setCloud') { it.cloud = m.on; return { on: m.on }; }
      return null;
    });
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { napletApi: { postMessage: (m) => window.__api(m) }, bt: { postMessage: (m) => window.__bt(m) } } };
    });
    await page.goto(BASE);
    return it;
  }
  const shot = async (it, name) => { if (SHOTS) { await sleep(600); await it.page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: true }); } };
  const text = (it, sel = '#view') => it.page.locator(sel).innerText();
  const note = (it) => it.page.locator('#srvNote:not([hidden])').innerText().catch(() => '');
  const noNote = async (it) => (await it.page.locator('#srvNote:not([hidden])').count()) === 0;
  const settings = async (it, id) => {
    await it.page.click('[data-tab="settings"]');
    if (await it.page.locator('#setBack').count()) await it.page.click('#setBack');
    if (id) { await it.page.click(`[data-set="${id}"]`); await it.page.waitForTimeout(150); }
  };
  const menu = (it) => it.page.locator('[data-set]').evaluateAll((els) => els.map((el) => el.dataset.set));
  const onPhone = (it) => (st) => ({ ...st, version: undefined, local: true, cloud: it.cloud, sync: it.cloud ? 'Up to date with iCloud' : 'iCloud is off. The log is only on this iPhone',
    synced_at: Date.now(), my_name: 'Dad', server: { host: null, on: false } });

  // ---- the log on a server
  const s = await app();
  await s.page.waitForSelector('[data-add="bottle"]');
  check(await noNote(s) && s.asked.every((a) => !a.includes('http')), 'on a server: Home as ever, without a notice');
  const homeServer = await s.page.locator('[data-add]').evaluateAll((els) => els.map((el) => el.dataset.add));
  await settings(s);
  const menuServer = await menu(s);
  check(!menuServer.includes('family') && !menuServer.includes('phone'), 'no iCloud sharing, and no pairing of phones: ' + menuServer);
  await settings(s, 'data');
  let t = await text(s);
  check(/Scan handwritten notes/.test(t) && /Use Naplet on this iPhone/.test(t) && !/iCloud\s*$/m.test(t) && !(await s.page.locator('#cloudOn, #backupBtn, #mirrorOn').count()),
    'Data and backups: photo scan and the switch to this iPhone, no iCloud switch and no copies on the phone');
  await shot(s, '1-server-data');
  await s.page.click('#useLocal');
  check(s.sent.some((m) => m.type === 'useLocal'), 'Switch asks the app to use the log on the phone');

  // the connection goes
  await s.page.click('[data-tab="home"]');
  s.down = true;
  await s.page.evaluate(() => refresh());
  check(/Can't reach your server\. This is the log as it was at /.test(await note(s)) && await s.page.locator('[data-add="bottle"]').count() === 1, 'offline: what was on screen stays, and says how old it is');
  await axe(s.page, 'offline');
  await shot(s, '2-server-offline');
  s.down = false;
  await s.page.evaluate(() => refresh());
  check(await noNote(s), 'and the notice goes when the server answers');

  // ---- add-ons older than the app
  const v124 = await app((st) => { delete st.version; return st; });
  await v124.page.waitForSelector('[data-add="bottle"]');
  check(await noNote(v124), 'add-on 1.24, which does not say its version: everything is there, no notice');
  const v120 = await app((st) => { delete st.version; delete st.last?.solids; return st; });
  await v120.page.waitForSelector('[data-add="bottle"]');
  check(/need a newer Baby Tracker add-on\. Update it in Home Assistant/.test(await note(v120)), 'an older one: says to update the add-on');
  check(/update the add-on/.test(await text(v120, '[data-big="solids"]')) && !/nothing yet/.test(await text(v120, '[data-big="solids"]')), 'and does not claim that no solids were logged');
  await axe(v120.page, 'an older add-on');
  await shot(v120, '3-older-addon');
  v120.refuse = { status: 400, data: { error: 'unknown entry type' } };
  const said = await v120.page.evaluate(() => api('POST', 'entries', {}).catch((e) => e.message));
  check(/^unknown entry type\. Your Baby Tracker add-on is older than this app/.test(said), 'what it refuses says that this may be why');
  const v115 = await app((st) => { delete st.version; delete st.deleted_entries; return st; });
  await v115.page.waitForSelector('#oldRetry');
  check(/is too old for this app/.test(await text(v115)) && !(await v115.page.locator('[data-add]').count()), 'one too old to show rightly: only the message to update');
  await v115.page.click('[data-tab="history"]');
  check(await v115.page.locator('#oldRetry').count() === 1, 'on every tab');
  await axe(v115.page, 'an add-on that is too old');
  await shot(v115, '7-too-old');
  v115.change = (st) => st;
  await v115.page.click('#oldRetry');
  await v115.page.waitForSelector('#oldRetry', { state: 'detached' });
  check(true, 'and Try again goes on once it was updated');
  const newer = await app((st) => ({ ...st, version: '9.10.0' }));
  await newer.page.waitForSelector('[data-add="bottle"]');
  check(await noNote(newer), 'a newer add-on is fine');

  // ---- the log on the phone, with the iCloud switch
  const p = await app();
  p.change = onPhone(p);
  await p.page.reload();
  await p.page.waitForSelector('[data-add="bottle"]');
  const homePhone = await p.page.locator('[data-add]').evaluateAll((els) => els.map((el) => el.dataset.add));
  check(JSON.stringify(homePhone) === JSON.stringify(homeServer) && await noNote(p), 'on the phone: the same Home as on a server');
  await settings(p);
  check(JSON.stringify((await menu(p)).filter((id) => id !== 'family')) === JSON.stringify(menuServer), 'and the same Settings, plus Sharing');
  await settings(p, 'data');
  check(await p.page.locator('#cloudOn').isChecked() && /Keep the log in iCloud/.test(await text(p)), 'iCloud is on to begin with');
  await shot(p, '4-phone-data');
  await p.page.click('#cloudOn');
  await p.page.waitForSelector('#cloudOff');
  t = await text(p, '#sheet');
  check(/Sharing stops/.test(t) && /Nothing is deleted from iCloud/.test(t) && !/is shared with you/.test(t) && !p.sent.some((m) => m.type === 'setCloud'), 'switching it off first says what that does, and does nothing yet');
  await axe(p.page, 'before iCloud is switched off');
  await shot(p, '5-cloud-off-sheet');
  await p.page.locator('#sheet .sheet-foot [data-close]').click();
  await p.page.waitForSelector('#sheetWrap', { state: 'hidden' });
  check(await p.page.locator('#cloudOn').isChecked() && !p.sent.some((m) => m.type === 'setCloud'), 'Cancel leaves it on');

  const own = p.change;
  p.change = (st) => { const x = own(st); x.babies = x.babies.map((b) => (b.id === theo.id ? { ...b, shared: true, role: 'edit', ...(p.cloud ? {} : { readonly: true }) } : b)); return x; };
  await p.page.evaluate(() => refresh());
  await p.page.click('#cloudOn');
  await p.page.waitForSelector('#cloudOff');
  check(/The log of Theo is shared with you.*can't add to it/.test(await text(p, '#sheet')), 'a log someone shares with this person is named: view only from then on');
  await p.page.click('#cloudOff');
  await p.page.waitForSelector('#sheetWrap', { state: 'hidden' });
  await p.page.waitForFunction(() => !document.querySelector('#cloudOn').checked);
  t = await text(p);
  check(p.sent.some((m) => m.type === 'setCloud' && m.on === false) && /Off\. The log is only on this iPhone/.test(t) && !/also kept there/.test(t), 'Turn off switches it off, and the page says where the log is now');
  await axe(p.page, 'iCloud off');
  await shot(p, '6-cloud-off');
  await settings(p, 'family');
  check(/switched off for Naplet on this iPhone/.test(await text(p)) && !(await p.page.locator('#shareBtn, #peopleBtn').count()), 'Sharing says why there is nothing to share with');
  await settings(p, 'data');
  await p.page.click('#cloudOn');
  await p.page.waitForFunction(() => document.querySelector('#cloudOn').checked && S.cloud);
  check(p.sent.filter((m) => m.type === 'setCloud').pop().on === true, 'switching it on again needs no question');

  // ---- a new phone, before the first child
  const fresh = await app();
  const empty = onPhone(fresh);
  fresh.change = (st) => ({ ...empty(st), babies: [], baby_id: null, active: [], last: {}, deleted_babies: [] });
  await fresh.page.reload();
  await fresh.page.waitForSelector('#addBaby');
  check(await fresh.page.locator('#cloudOn').isChecked(), 'before the first child: the iCloud switch is there, and on');
  await axe(fresh.page, 'before the first child');
  await shot(fresh, '8-first-screen');
  await fresh.page.click('#cloudOn');
  await fresh.page.click('#cloudOff');
  await fresh.page.waitForFunction(() => !document.querySelector('#cloudOn').checked);
  check(fresh.sent.some((m) => m.type === 'setCloud' && m.on === false) && /Off\. The log is only on this iPhone/.test(await text(fresh)) && await fresh.page.locator('#addBaby').count() === 1,
    'it can be switched off there, after the same explanation');
  await fresh.page.evaluate(() => refresh());
  check(!(await fresh.page.locator('#cloudOn').isChecked()) && !fresh.asked.some((a) => !a.startsWith('GET')), 'it stays off, and nothing was logged by it');

  // ---- in Home Assistant nothing of this shows
  const ha = await (await browser.newContext()).newPage();
  await ha.goto(BASE);
  await ha.waitForSelector('[data-add="bottle"]');
  await ha.click('[data-tab="settings"]'); await ha.click('[data-set="data"]');
  check(!(await ha.locator('#cloudOn, #useLocal, #srvNote:not([hidden])').count()), 'in Home Assistant none of this shows');

  const errors = [s, v124, v120, v115, newer, p, fresh].flatMap((x) => x.errors);
  check(errors.length === 0, 'no script errors on the page' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
