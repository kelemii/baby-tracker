// Scanning handwritten notes asks before a photo goes to Anthropic. The reading
// itself is stood in for: nothing leaves this computer.
//
// Run: node baby_tracker/tests/browser/scan.test.js
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18086, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-scan-'));
let fails = 0, n = 0;
const check = (ok, what) => { n++; console.log(ok ? 'ok  ' : 'FAIL', what); if (!ok) fails++; };
let srv;
function startServer() {
  srv = spawn('python3', [path.join(__dirname, 'serve.py')], { env: { ...process.env, DATA_DIR: DATA, PORT: String(PORT), INGRESS_ONLY: '0', PYTHONUNBUFFERED: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((res) => srv.stdout.on('data', (d) => { if (String(d).includes('listening')) res(); }));
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

(async () => {
  await startServer();
  await fetch(BASE + 'api/babies', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Mia' }) });
  const browser = await chromium.launch();
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  page.setDefaultTimeout(8000);
  const errors = [], sent = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let configured = false;
  await page.route('**/api/scan', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { available: true, configured, model: 'sonnet' } });
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 503, json: { error: 'stand-in' } });
  });
  await page.goto(BASE);
  const open = async () => {
    await page.evaluate(() => scanSheet());
    await page.waitForSelector('#sheet h3');
    return page.locator('#sheet').innerText();
  };
  const pick = () => page.setInputFiles('#scanFile', { name: 'notes.png', mimeType: 'image/png', buffer: PNG });

  check((await open()).includes('One-time setup') && !(await page.$('#scanAllow')), 'without a key it shows the setup, and asks nothing');
  configured = true;
  let text = await open();
  check(/send photos to anthropic/i.test(text) && text.includes('foods') && !(await page.$('#scanFile')), 'before the first scan it says who gets the photo, and offers no photo button');
  await page.click('#sheet .sheet-foot [data-close]');
  check(/send photos to anthropic/i.test(await open()), 'after "Don\'t allow" it asks again next time');
  await page.click('#scanAllow');
  await page.waitForSelector('#scanFile', { state: 'attached' });
  check(sent.length === 0, 'agreeing sends nothing by itself');
  await pick();
  await page.waitForFunction(() => document.querySelector('#scanBusy')?.hidden && !document.querySelector('.scan-pick').hidden);
  check(sent.length === 1 && !!sent[0].image, 'then a chosen photo is sent');
  await page.reload();
  await page.waitForFunction(() => typeof S !== 'undefined' && S.babyId);
  text = await open();
  check(!!(await page.$('#scanFile')) && text.includes('sent to Anthropic'), 'it does not ask every time, and still says where the photo goes');
  // taken back on another page while this one is open
  await page.evaluate(() => localStorage.removeItem('scanConsent'));
  await pick();
  await page.waitForSelector('#scanAllow');
  check(sent.length === 1, 'without permission a chosen photo is not sent');
  await page.click('#scanAllow');
  await page.click('#scanStop');
  check(/send photos to anthropic/i.test(await open()), 'permission can be taken back on the scan screen');
  check(!errors.length, 'no errors on the page' + (errors.length ? `: ${errors[0]}` : ''));
  await browser.close();
  srv.kill();
  console.log(`${n - fails}/${n} passed`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); srv?.kill(); process.exit(1); });
