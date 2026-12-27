'use strict';
/* What VoiceOver (or any screen reader) and a keyboard need from the screens,
   kept in one place: messages that are read out, sheets and dialogs that hold
   focus and hand it back, and views that are redrawn without throwing away
   what hasn't changed. Uses $ and $$ from app.js; the other scripts call
   say(), paint() and flag(). */

// ---------------------------------------------------------------- spoken messages
// A screen reader only reads a message that is put into an element it already
// knew about, so the toast (which appears and disappears) can't be that element:
// the text also goes here, in #live, which is always on the page but not shown.
let sayTimer;
function say(msg) {
  const live = $('#live');
  if (!live) return;
  live.textContent = ''; // so the same message twice in a row is read twice
  clearTimeout(sayTimer);
  sayTimer = setTimeout(() => { live.textContent = msg; }, 60);
}

// The dot in the corner is the only sign that the last request failed.
new MutationObserver(() => {
  const dot = $('#sync'), err = dot.classList.contains('err');
  const text = err ? 'Not connected: the last change or refresh did not get through' : dot.dataset.note || 'Connected';
  if (dot.getAttribute('aria-label') === text) return;
  dot.setAttribute('aria-label', text); dot.title = text;
  if (err) say('Not connected');
}).observe($('#sync'), { attributes: true, attributeFilter: ['class'] });

// A field the open form can't be saved without. The message itself is shown and
// read as a toast; this ties it to the field, so the field says what is wrong
// when a screen reader gets to it. Returns the message.
function flag(field, msg) {
  if (!field) return msg;
  let note = $('#fieldErr');
  if (!note) { note = document.createElement('span'); note.id = 'fieldErr'; note.className = 'sr'; }
  note.textContent = msg;
  field.after(note);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', note.id);
  field.addEventListener('input', () => {
    field.removeAttribute('aria-invalid'); field.removeAttribute('aria-describedby'); note.remove();
  }, { once: true });
  return msg;
}

// ---------------------------------------------------------------- keyboard or touch
// Focus rings are for someone moving with a keyboard. They are switched on by
// the first Tab or arrow key and off again by a touch (style.css: html.keys).
// Without this, WebKit draws a ring on a button that a script gave focus to,
// which happens every time a sheet closes, even for someone who only taps.
const NAV_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' ', 'Escape']);
document.addEventListener('keydown', (ev) => {
  const text = ev.target.matches?.('input:not([type="radio"]):not([type="checkbox"]):not([type="range"]), textarea, select');
  if (ev.key === 'Tab' || (NAV_KEYS.has(ev.key) && !text)) document.documentElement.classList.add('keys');
}, true);
for (const type of ['pointerdown', 'touchstart']) {
  document.addEventListener(type, () => document.documentElement.classList.remove('keys'), { capture: true, passive: true });
}

// ---------------------------------------------------------------- where focus is
const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';
const canFocus = (el) => !!el && el.isConnected && el.matches(FOCUSABLE) && !el.disabled
  && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0;
const focusOn = (el) => el.focus({ preventScroll: true });
// Something that isn't a control (a title) takes focus once, so a screen reader
// starts reading there. It doesn't stay focusable: tapping it later must not
// take focus away from a text field and close the keyboard.
function focusText(el) {
  el.tabIndex = -1;
  el.addEventListener('blur', () => el.removeAttribute('tabindex'), { once: true });
  focusOn(el);
}

// A spot is how to find an element again after its part of the page has been
// redrawn: by what it is (its id, or its data-* and name attributes) if that is
// the only one of its kind, else by its place among its siblings.
function spot(el) {
  const root = el.closest('#view, #sheet, #dialog') || document.body;
  let sel = el.localName;
  if (el.id) sel += `#${CSS.escape(el.id)}`;
  else for (const a of el.attributes) {
    if (a.name.startsWith('data-') || a.name === 'name' || (a.name === 'value' && /^(radio|checkbox)$/.test(el.type))) sel += `[${a.name}="${CSS.escape(a.value)}"]`;
  }
  const all = $$(sel, root), path = [];
  for (let n = el; n !== root && n.parentElement; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
  return { el, root, sel, n: all.indexOf(el), only: all.length === 1, path };
}
function findSpot(s) {
  if (canFocus(s.el)) return s.el;
  if (!s.root.isConnected) return null;
  const all = $$(s.sel, s.root);
  if (s.only && all.length === 1) return all[0];
  let el = s.root;
  for (const i of s.path) el = el?.children[i];
  if (el && el !== s.root && el.localName === s.el.localName) return el;
  return all[s.n] || null;
}

let lastSpot = null;  // where focus last was
let lastClick = null; // what was last tapped or clicked: { el, at }
let wanted = null;    // a spot to give focus to once it is on the page: { spot, until }

// On an iPhone a tapped button does not take focus, so the control that opened
// a sheet is found from the tap, not from where focus is.
document.addEventListener('click', (ev) => {
  const el = ev.target.closest?.(FOCUSABLE);
  if (el) lastClick = { el, at: Date.now() };
}, true);

// ---------------------------------------------------------------- sheets and dialogs
// While a sheet or dialog is open, the page behind it (and a sheet under a
// dialog) is made inert: it can't be tapped, tabbed to or read. Focus moves
// into what opened, stays there, and goes back to the control that opened it.
//
// Everything follows from the two wrappers being shown and hidden, so it holds
// for every way a sheet closes (a button, the backdrop, Escape, a swipe, the
// code closing it after a save), and for dialogs that set themselves up by hand.
//
// (No aria-modal: it would also hide the toast and #live from a screen reader,
// and that is where "Enter an amount" is said while the form is still open.)
const WRAPS = [$('#sheetWrap'), $('#dialogWrap')];
const BEHIND = [$('.topbar'), $('#srvNote'), $('#view'), $('.tabbar')];
const boxOf = (wrap) => $('.sheet', wrap);
const openWraps = () => WRAPS.filter((w) => !w.hidden);
const topBox = () => { const open = openWraps(); return open.length ? boxOf(open[open.length - 1]) : null; };
// open wrapper -> { opener: spot, seen: [elements that had focus in it], at: { sheet title: spot focus was last on } }
const modals = new Map();
const titleOf = (box) => $('h3', box)?.textContent || '';

function closeButton(wrap) {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'sheet-x'; b.textContent = '×';
  b.setAttribute('aria-label', 'Close');
  b.onclick = () => (wrap.id === 'dialogWrap' ? dialogDone?.(false) : dismissSheet());
  return b;
}

// Name, role and a Close button for what is in a sheet or dialog now.
function dress(wrap) {
  const box = boxOf(wrap);
  if (!box.firstChild) return;
  const h = $('h3', box), msg = $(':scope > .dialog-msg', box);
  const set = (name, value) => { if (value == null) box.removeAttribute(name); else if (box.getAttribute(name) !== value) box.setAttribute(name, value); };
  if (h && !h.id) h.id = `${box.id}Title`;
  if (msg && !msg.id) msg.id = `${box.id}Msg`;
  set('role', msg ? 'alertdialog' : 'dialog');
  set('aria-labelledby', h ? h.id : null);
  set('aria-label', h ? null : 'Please confirm');
  set('aria-describedby', msg ? msg.id : null);
  // a question already has Cancel next to its answer
  if (!$(':scope > .sheet-x', box) && !$('[data-no]', box)) box.prepend(closeButton(wrap));
}

// Focus into the open sheet. If this sheet was shown before (the list an entry
// form was opened from, the sheet under a time picker, a sheet drawn again
// after a save), back to where focus was in it, or to what took that place.
// Else to the title, which is read out and leaves the keyboard closed.
function enter(wrap) {
  const box = boxOf(wrap), st = modals.get(wrap), was = st.at[titleOf(box)];
  let to = was && findSpot(was);
  if (!canFocus(to) || !box.contains(to)) to = [...st.seen].reverse().find((el) => box.contains(el) && canFocus(el));
  if (to) return focusOn(to);
  to = $('h3', box) || $('.dialog-msg', box);
  if (to) focusText(to); else { box.tabIndex = -1; focusOn(box); }
}

function giveBack(s) {
  if (!s) return;
  const el = findSpot(s);
  if (canFocus(el)) focusOn(el);
  else wanted = { spot: s, until: Date.now() + 4000 }; // History may still be loading the row
}

function syncModals() {
  const open = openWraps(), top = open[open.length - 1];
  let back = null;
  for (const w of WRAPS) {
    if (!w.hidden && !modals.has(w)) {
      const clicked = lastClick && Date.now() - lastClick.at < 1500 && lastClick.el.isConnected && !boxOf(w).contains(lastClick.el) ? lastClick.el : null;
      const from = clicked || (document.activeElement !== document.body ? document.activeElement : null);
      modals.set(w, { opener: from ? spot(from) : null, seen: [], at: {} });
    } else if (w.hidden && modals.has(w)) {
      back = back || modals.get(w).opener; // sheet before dialog: the one that goes back furthest
      modals.delete(w);
    }
  }
  BEHIND.forEach((el) => (el.inert = open.length > 0));
  // and it stays where it is: the page itself is what scrolls, not <body> (style.css)
  document.documentElement.classList.toggle('modal', open.length > 0);
  WRAPS.forEach((w) => (w.inert = !w.hidden && w !== top));
  open.forEach(dress);
  if (top) { if (!boxOf(top).contains(document.activeElement)) enter(top); } else giveBack(back);
}
for (const w of WRAPS) {
  new MutationObserver(syncModals).observe(w, { attributes: true, attributeFilter: ['hidden'] });
  // also inside it: a row that had focus can be removed (a food, a night wake)
  new MutationObserver(syncModals).observe(boxOf(w), { childList: true, subtree: true });
}

document.addEventListener('focusin', (ev) => {
  const el = ev.target;
  if (el === document.body) return;
  lastSpot = spot(el); wanted = null;
  const open = openWraps(), st = open.length && modals.get(open[open.length - 1]);
  if (st && boxOf(open[open.length - 1]).contains(el)) { st.at[titleOf(lastSpot.root)] = lastSpot; st.seen.push(el); if (st.seen.length > 30) st.seen.shift(); }
});

// Tab goes round inside the open sheet.
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Tab') return;
  const box = topBox();
  if (!box) return;
  const list = $$(FOCUSABLE, box).filter((el) => el.tabIndex >= 0 && canFocus(el));
  const at = document.activeElement, edge = list[ev.shiftKey ? 0 : list.length - 1];
  if (!list.length || at === edge || !box.contains(at)) {
    ev.preventDefault();
    if (list.length) focusOn(list[ev.shiftKey ? list.length - 1 : 0]);
  }
});

// ---------------------------------------------------------------- redrawing a view
// Home and Plan are drawn again every 20 seconds and after every change. If the
// whole view were replaced each time, VoiceOver would lose its place and start
// again from the top. paint() leaves the page alone when nothing changed, and
// otherwise changes only the texts, attributes and elements that differ.
let painted = null; // what paint() last drew: { kind, html, first, last }
function paint(kind, html) {
  const view = $('#view');
  // still what paint() drew, not another tab's content put there since
  const mine = painted && painted.kind === kind && view.firstChild === painted.first && view.lastChild === painted.last;
  if (mine && painted.html === html) return;
  if (mine) { const t = document.createElement('template'); t.innerHTML = html; morph(view, t.content); }
  else view.innerHTML = html;
  painted = { kind, html, first: view.firstChild, last: view.lastChild };
}

// What a node is, for telling "the same card, with new numbers" from "another card".
function nodeKind(n) {
  if (n.nodeType !== 1) return `#${n.nodeType}`;
  let k = `${n.localName}#${n.id}.${n.classList[0] || ''}.${n.classList[1] || ''}`;
  for (const a of n.attributes) if (a.name.startsWith('data-')) k += `[${a.name}=${a.value}]`;
  return /^h\d$/.test(n.localName) ? k + n.textContent : k;
}
// Makes the children of `from` those of `to`, keeping every node that is still the same thing.
function morph(from, to) {
  const old = [...from.childNodes];
  let at = 0;
  for (const want of [...to.childNodes]) {
    // text between elements is only spacing: never a reason to skip over an element
    if (want.nodeType !== 1) {
      const have = old[at];
      if (have && have.nodeType === want.nodeType) { if (have.data !== want.data) have.data = want.data; at++; } else from.insertBefore(want, have || null);
      continue;
    }
    const k = nodeKind(want);
    let i = at;
    while (i < old.length && nodeKind(old[i]) !== k) i++;
    if (i === old.length) { from.insertBefore(want, old[at] || null); continue; } // new
    for (; at < i; at++) old[at].remove(); // gone
    const have = old[at++];
    for (const a of [...have.attributes]) if (!want.hasAttribute(a.name)) have.removeAttribute(a.name);
    for (const a of want.attributes) if (have.getAttribute(a.name) !== a.value) have.setAttribute(a.name, a.value);
    if (!want.hasAttribute('data-tick')) morph(have, want); // a running clock writes its own text (tick)
  }
  for (; at < old.length; at++) old[at].remove();
}

// When the element that had focus is redrawn after all (History, Summary and
// Settings replace their content; a Plan row changes kind once it is logged),
// focus goes to the one that took its place.
new MutationObserver(() => {
  if (openWraps().length) return;
  // (a button in a sheet that has just closed still counts as focused for a moment)
  const free = !canFocus(document.activeElement);
  if (!wanted && free && lastSpot && lastSpot.root.id === 'view' && !lastSpot.el.isConnected) wanted = { spot: lastSpot, until: Date.now() + 4000 };
  if (!wanted) return;
  if (!free || Date.now() > wanted.until) { wanted = null; return; }
  const el = findSpot(wanted.spot);
  if (canFocus(el)) { wanted = null; focusOn(el); }
}).observe($('#view'), { childList: true, subtree: true });
