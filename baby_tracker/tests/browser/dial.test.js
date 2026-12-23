// The time dials: dragging, flicking, a second swipe on a dial that is still
// turning, taps, going round from 59 to 00, the ends of AM and PM, a mouse
// wheel, and what Done saves. Fingers are sent to the browser as real touches,
// with real pauses between them, so the speeds are those of a hand.
//
// Run: node baby_tracker/tests/browser/dial.test.js
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const PORT = 18094, BASE = `http://127.0.0.1:${PORT}/`;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-dial-'));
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
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, locale: 'en-US' });
  const errors = [];
  await api('POST', 'babies', { name: 'Mia', birth: new Date(Date.now() - 200 * 86400e3).toISOString().slice(0, 10) });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(BASE);
  await page.waitForSelector('[data-add="bottle"]');
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });

  await page.click('[data-add="bottle"]');
  await page.click('#sheet .when-btn');
  await page.waitForSelector('#dialog [data-wheel]');
  await sleep(400); // the picker slides up: a finger needs it to be in place

  // where a dial is: its value, the row marked as chosen, and how far its strip is from lying on a row
  const state = (k) => page.evaluate((key) => {
    const w = document.querySelector(`[data-wheel="${key}"]`), y = new DOMMatrix(getComputedStyle(w.querySelector('.wheel-strip')).transform).m42;
    return { v: +w.getAttribute('aria-valuenow'), on: w.querySelector('.wheel-i.on').textContent, off: Math.abs(y / 44 - Math.round(y / 44)) * 44, y };
  }, k);
  const centre = async (k) => { const b = await page.locator(`[data-wheel="${k}"]`).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  // waits until the dial has stopped moving
  const rest = async (k) => { let a = await state(k); for (let i = 0; i < 80; i++) { await sleep(120); const b = await state(k); if (b.y === a.y) return b; a = b; } return a; };
  // a finger: down at `from` rows below the middle, moved by `rows` (positive turns the dial on) in `ms`, then lifted
  // (or held still for `hold` ms first, which is a placement and not a flick)
  const swipe = async (k, rows, ms, { from = 0, hold = 0, lift = true } = {}) => {
    const c = await centre(k), y0 = c.y + from * 44, steps = Math.max(2, Math.round(ms / 16));
    await touch('touchStart', c.x, y0);
    for (let i = 1; i <= steps; i++) { await sleep(ms / steps); await touch('touchMove', c.x, y0 - (rows * 44 * i) / steps); }
    if (hold) await sleep(hold);
    if (lift) await touch('touchEnd');
    return { x: c.x, y: y0 - rows * 44 };
  };
  const tap = async (k, from) => { const c = await centre(k); await touch('touchStart', c.x, c.y + from * 44); await sleep(40); await touch('touchEnd'); };
  const key = (k, name) => page.locator(`[data-wheel="${k}"]`).press(name);
  const fwd = (a, b, of = 60) => (((b - a) % of) + of) % of; // how far on from a to b, going round

  // ---------------------------------------------------------------- built as a strip that this page moves
  check(await page.evaluate(() => [...document.querySelectorAll('.wheel')].every((w) => getComputedStyle(w).overflowY === 'hidden' && getComputedStyle(w).touchAction === 'none')),
    'a dial does not scroll by itself: the page moves it, and a finger on it moves nothing else');

  // ---------------------------------------------------------------- a slow drag follows the finger exactly
  await key('m', 'Home'); await key('m', 'PageUp'); // minute 10
  await swipe('m', 2, 400, { hold: 150 });
  let s = await rest('m');
  check(s.v === 12 && s.on === '12' && s.off < 0.01, `dragged up two rows and let go: 10 becomes 12, lying on its row (${JSON.stringify(s)})`);
  await swipe('m', -3, 400, { hold: 150 });
  s = await rest('m');
  check(s.v === 9 && s.off < 0.01, `dragged down three rows: 9 (${s.v})`);
  await swipe('m', 0.4, 300, { hold: 150 });
  s = await rest('m');
  check(s.v === 9 && s.off < 0.01, `let go less than half a row away: it goes back to 9 (${s.v})`);

  // ---------------------------------------------------------------- a flick keeps turning and stops on a row
  await swipe('m', 2.5, 90);
  await sleep(60);
  const early = await state('m');
  s = await rest('m');
  const one = fwd(9, s.v);
  check(one >= 6 && one < 45 && s.off < 0.01 && String(s.v).padStart(2, '0') === s.on, `a flick turns it on by itself and it stops on a row: ${one} rows on, at ${s.on}`);
  check(fwd(early.v, s.v) > 0 && fwd(early.v, s.v) < 45, 'it was still turning after the finger left');

  // ---------------------------------------------------------------- the second swipe, on a dial that is still turning
  // every value the dial passes is written down by the page itself
  await page.evaluate(() => {
    const w = document.querySelector('[data-wheel="m"]');
    window.seen = [+w.getAttribute('aria-valuenow')];
    new MutationObserver(() => window.seen.push(+w.getAttribute('aria-valuenow'))).observe(w, { attributes: true, attributeFilter: ['aria-valuenow'] });
  });
  const start = s.v;
  await swipe('m', 2.5, 90);
  await sleep(140); // well before the first flick has died away
  const mid = await state('m');
  await swipe('m', 2.5, 90);
  s = await rest('m');
  const seen = await page.evaluate(() => window.seen);
  const steps = seen.slice(1).map((v, i) => fwd(seen[i], v));
  const total = steps.reduce((a, b) => a + b, 0);
  check(steps.every((d) => d > 0 && d < 30), `two flicks one after the other: the dial only ever turns onward, never back or sideways (${seen.join(' ')})`);
  check(total > one * 1.5 && s.off < 0.01 && s.v === fwd(0, start + total), `and the second adds to the first: ${total} rows against ${one} for one flick, stopping on ${s.on}`);
  check(fwd(start, mid.v) > 0, 'the second finger came down on a dial that was moving');

  // caught and turned back the other way: it follows the finger from where it was caught
  await swipe('m', 2.5, 90);
  await sleep(150);
  const c0 = await centre('m');
  await touch('touchStart', c0.x, c0.y);
  await sleep(60);
  const caught = await state('m');
  await sleep(200);
  const held = await state('m');
  check(held.y === caught.y, 'a finger put on a turning dial stops it there, and it stays while held');
  for (let i = 1; i <= 20; i++) { await sleep(20); await touch('touchMove', c0.x, c0.y + (3 * 44 * i) / 20); }
  await sleep(150);
  await touch('touchEnd');
  s = await rest('m');
  check([2, 3, 4].includes(fwd(s.v, caught.v)) && s.off < 0.01, `dragged back three rows from there: ${caught.v} to ${s.v}`);

  // a tap on a turning dial only stops it; a tap on a still one brings that row to the middle
  await swipe('m', 2.5, 90);
  await sleep(150);
  const before = await state('m');
  await tap('m', 2);
  s = await rest('m');
  check(fwd(before.v, s.v) <= 3 && s.off < 0.01, `a tap on a turning dial stops it where it is: ${before.v}, then ${s.v}`);
  const still = s.v;
  await tap('m', 2);
  s = await rest('m');
  check(fwd(still, s.v) === 2 && s.off < 0.01, `a tap two rows below the middle of a still dial brings that row up: ${still} to ${s.v}`);
  await tap('m', -1);
  s = await rest('m');
  check(fwd(s.v, still + 2) === 1, `and one above the middle, back by one: ${s.v}`);

  // ---------------------------------------------------------------- going round, and the ends of AM and PM
  await key('m', 'End');
  await swipe('m', 1, 300, { hold: 150 });
  s = await rest('m');
  check(s.v === 0 && s.on === '00', `59 is followed by 00 under the finger (${s.on})`);
  await swipe('m', -2, 300, { hold: 150 });
  s = await rest('m');
  check(s.v === 58, `and back the other way: 58 (${s.v})`);
  await swipe('m', 5, 60); await sleep(120); await swipe('m', 5, 60); await sleep(120); await swipe('m', 5, 60);
  s = await rest('m');
  check(s.off < 0.01 && String(s.v).padStart(2, '0') === s.on && s.y < 0 && s.y > -44 * 125, `three hard flicks in a row take it round more than once and it still lies on a row (${s.on})`);

  if (await page.locator('[data-wheel="ap"]').count()) {
    await key('ap', 'Home');
    await swipe('ap', 4, 70);
    s = await rest('ap');
    check(s.v === 1 && s.on === 'PM' && s.off < 0.01 && s.y === -44, `a hard flick on AM stops at PM, the last one (${JSON.stringify(s)})`);
    await swipe('ap', 3, 300, { hold: 150 });
    s = await rest('ap');
    check(s.v === 1 && s.y === -44, 'pulled past PM, it comes back to PM');
    await swipe('ap', -4, 70);
    s = await rest('ap');
    check(s.v === 0 && s.on === 'AM' && s.y === 0, 'and the other way stops at AM');
  }

  // ---------------------------------------------------------------- a mouse wheel
  await key('h', 'Home'); await key('m', 'Home');
  const cm = await centre('m');
  await page.mouse.move(cm.x, cm.y);
  await page.mouse.wheel(0, 88);
  s = await rest('m');
  check(s.v === 2 && s.off < 0.01, `a mouse wheel turns the dial under it: two rows (${s.v})`);
  await page.mouse.wheel(0, -30);
  s = await rest('m');
  check(s.v === 1 && s.off < 0.01, `and it drops onto the nearest row afterwards (${s.v})`);
  check(await page.evaluate(() => document.querySelector('#dialog').scrollTop === 0 && document.querySelector('#sheet').scrollTop === 0 && window.scrollY === 0), 'nothing behind the dial moved through all of that');

  // ---------------------------------------------------------------- Done saves what the dials say, also when pressed early
  await key('m', 'PageUp'); // 11
  await swipe('m', 2.5, 90);
  await sleep(100);
  await page.click('#dialog [data-done]');
  await page.waitForSelector('#dialogWrap', { state: 'hidden' });
  let saved = await page.evaluate(() => document.querySelector('#sheet [data-when] input').value);
  let shown = await page.evaluate(() => document.querySelector('#sheet .when-btn .wt').textContent);
  check(/T\d\d:\d\d$/.test(saved) && shown.includes(':' + saved.slice(-2)) && fwd(11, +saved.slice(-2)) >= 6, `Done on a dial that is still turning saves where it was going to stop: ${saved}, shown as ${shown}`);

  await page.click('#sheet .when-btn');
  await page.waitForSelector('#dialog [data-wheel]');
  await sleep(400);
  s = await state('m');
  check(s.v === +saved.slice(-2) && s.off < 0.01, 'opened again, the dials show that time');
  await key('m', 'PageDown'); await key('m', 'PageDown'); await key('m', 'PageDown');
  await page.click('#dialog [data-now]');
  await page.click('#dialog [data-done]');
  await page.waitForSelector('#dialogWrap', { state: 'hidden' });
  saved = await page.evaluate(() => document.querySelector('#sheet [data-when] input').value);
  const gap = Math.abs(new Date(saved).getTime() - Date.now());
  check(gap < 2 * 60000, `Now and then Done straight away saves the time now, not somewhere on the way there (${saved})`);

  check(errors.length === 0, 'no script errors on the page' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
  await browser.close();
  srv.kill();
  console.log(fails ? `${fails} of ${n} FAILED` : `ALL ${n} PASSED`);
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error('ERROR', e); srv?.kill(); process.exit(2); });
