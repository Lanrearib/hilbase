// Smoke tests: build the page, open it in headless Chrome with a fresh profile,
// and walk the paths a tester will take. They run in order and share one browser.
// Run: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../scripts/build.mjs';
import { launch, findChrome } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const skip = typeof WebSocket !== 'function' ? 'The smoke tests need Node 22 or newer (built-in WebSocket).'
  : findChrome() ? false : 'No Chrome or Chromium found. Set CHROME_PATH to run the smoke tests.';
let server, browser, page, url;

// Reads every tree straight from IndexedDB, the way a reload would see them.
const TREES = `await new Promise((res, rej) => { const r = indexedDB.open('thinking-trees', 1);
  r.onsuccess = () => { const db = r.result; const q = db.transaction('trees').objectStore('trees').getAll();
    q.onsuccess = () => { db.close(); res(q.result); }; q.onerror = () => rej(q.error); };
  r.onerror = () => rej(r.error); })`;
const trees = () => page.eval(`return ${TREES};`);
const tree = async (title) => (await trees()).find((t) => t.title === title);
const byTitle = (t, title) => t.nodes.find((n) => n.title === title);
const panelTitle = () => page.eval(`const h = document.querySelector('#panel h2'); return h && h.textContent;`);
const cards = () => page.eval(`return document.querySelectorAll('#canvas .node[data-id]').length;`);
/** Waits until the saved copy of a tree satisfies a check. Saves are debounced. */
async function saved(title, check, what) {
  const t0 = Date.now(); let last;
  for (;;) {
    last = await tree(title);
    if (last && check(last)) return last;
    if (Date.now() - t0 > 4000) assert.fail('Saved data never showed: ' + what + '\n' + JSON.stringify(last && last.nodes.map((n) => [n.title, n.parent, n.kind, n.status])));
    await new Promise((r) => setTimeout(r, 50));
  }
}
async function openTree(title) {
  await page.eval(`[...document.querySelectorAll('.sb-name')].find((b) => b.querySelector('.sb-title').textContent === ${JSON.stringify(title)}).click();`);
  await page.waitFor(`document.title.startsWith(${JSON.stringify(title)})`, 'tree ' + title + ' to open');
}
async function treeMenu(title, item) {
  await page.eval(`[...document.querySelectorAll('.sb-item')].find((li) => li.querySelector('.sb-title') && li.querySelector('.sb-title').textContent === ${JSON.stringify(title)}).querySelector('.sb-more').click();`);
  await page.eval(`[...document.querySelectorAll('#treemenu .mi')].find((b) => b.textContent === ${JSON.stringify(item)}).click();`);
}
/** Clicks a button that downloads a file and returns the file's text. */
async function download(clickExpr) {
  return page.eval(`let link; const orig = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () { link = this; };
    try { ${clickExpr}; } finally { HTMLAnchorElement.prototype.click = orig; }
    return { name: link.download, text: await fetch(link.href).then((r) => r.text()) };`);
}
/** Feeds text to the "Import a file…" button as if the user picked a file. */
async function importText(text, name = 'import.json') {
  await page.eval(`const inp = document.getElementById('importfile'); inp.click = () => {};
    document.getElementById('importbtn').click();
    const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' }));
    inp.files = dt.files; inp.dispatchEvent(new Event('change'));`);
}

before(async () => {
  if (skip) return;
  build();
  const html = readFileSync(join(root, 'dist/index.html'));
  server = createServer((req, res) => {
    if (req.url.split('?')[0] !== '/') { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}/#tree`;
  browser = await launch();
  page = browser.page;
  await page.goto(url);
  await page.waitFor(`document.querySelector('.sb-title')`, 'the sidebar');
});
after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise((r) => server.close(r));
});

test('first run opens one blank tree and none of the owner’s data', { skip }, async () => {
  const all = await trees();
  assert.equal(all.length, 1);
  assert.equal(all[0].title, 'My first trail');
  assert.equal(all[0].nodes.length, 0);
  assert.equal(await page.eval(`return document.querySelector('#canvas .tn-empty__title').textContent;`), 'What are you deciding?');
  assert.equal(await page.eval(`return getComputedStyle(document.getElementById('panel')).display;`), 'none', 'no panel until there is something to show');
  const seed = JSON.parse(await page.eval(`return document.getElementById('data').textContent;`));
  assert.equal(seed.id, 'example', 'the only data shipped in the page is the example trail');
  assert.equal(seed.nodes.length, 12);
});

test('cards are created from the keyboard: first card, Tab child, Enter sibling', { skip }, async () => {
  await page.click('#addfirst');                          // "Start with a blank card"
  await page.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
  await page.type('Choose a topic'); await page.key('Enter');
  await page.key('Tab'); await page.type('Gambling harm'); await page.key('Enter');
  await page.key('Enter'); await page.type('Food delivery'); await page.key('Enter');
  const t = await saved('My first trail', (t) => t.nodes.length === 3, 'three cards');
  const rootId = byTitle(t, 'Choose a topic').id;
  assert.equal(byTitle(t, 'Gambling harm').parent, rootId);
  assert.equal(byTitle(t, 'Food delivery').parent, rootId);
  assert.equal(await cards(), 3);
  assert.equal(await panelTitle(), 'Food delivery');
});

test('Escape on a new card throws it away and returns to the card you were on', { skip }, async () => {
  await page.key('Enter');
  await page.waitFor(`document.querySelector('.inl')`, 'the title box');
  await page.key('Escape');
  await page.waitFor(`!document.querySelector('.inl')`, 'the title box to close');
  assert.equal(await cards(), 3);
  assert.equal(await panelTitle(), 'Food delivery');      // not the parent: this was a real bug
});

test('kind, status and rename keys change the selected card', { skip }, async () => {
  await page.key('4');                                     // finding
  await page.key('s');                                     // open -> settled
  await page.key('F2'); await page.type('Food delivery apps'); await page.key('Enter');
  const t = await saved('My first trail', (t) => !!byTitle(t, 'Food delivery apps'), 'the rename');
  const n = byTitle(t, 'Food delivery apps');
  assert.equal(n.kind, 'finding');
  assert.equal(n.status, 'done');
});

test('undo and redo step through changes', { skip }, async () => {
  await page.key('z', 'Control');
  await saved('My first trail', (t) => !!byTitle(t, 'Food delivery'), 'the undone rename');
  await page.key('z', 'Control', 'Shift');
  await saved('My first trail', (t) => !!byTitle(t, 'Food delivery apps'), 'the redone rename');
});

test('arrow keys move the selection and Alt+arrows move the card', { skip }, async () => {
  await page.key('ArrowUp');
  assert.equal(await panelTitle(), 'Gambling harm');
  await page.key('ArrowDown', 'Alt');                     // reorder below its sibling
  const t = await saved('My first trail', (t) => {
    const kids = t.nodes.filter((n) => n.parent === byTitle(t, 'Choose a topic').id).map((n) => n.title);
    return kids[0] === 'Food delivery apps' && kids[1] === 'Gambling harm';
  }, 'the reordered siblings');
  assert.ok(t);
  await page.key('ArrowLeft');
  assert.equal(await panelTitle(), 'Choose a topic');
});

test('Delete removes a whole branch and undo brings it back', { skip }, async () => {
  await page.key('Delete');
  await saved('My first trail', (t) => t.nodes.length === 0, 'the empty tree');
  await page.key('z', 'Control');
  await saved('My first trail', (t) => t.nodes.length === 3, 'the restored branch');
  assert.equal(await cards(), 3);
});

test('trees and their cards survive a reload', { skip }, async () => {
  await page.reload();
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 3`, 'three cards after reload');
  assert.match(await page.eval(`return document.title;`), /^My first trail/);
});

test('the example trail opens on request, and History explains it needs an account', { skip }, async () => {
  await page.eval(`document.getElementById('examplebtn').click();`);
  await page.waitFor(`document.title.startsWith('Example')`, 'the example to open');
  assert.equal(await cards(), 12);
  await page.click('.segb[data-view="history"]');
  await page.waitFor(`/History is kept with your Hilbase account/.test(document.getElementById('canvas').textContent)`, 'the History view, without an account');
  assert.equal(await page.eval(`return document.querySelector('#panel h2').textContent;`), 'History');
  await page.click('.segb[data-view="tree"]');
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 12`, 'the tree view again');
  await page.eval(`document.getElementById('examplebtn').click();`);
  assert.equal((await trees()).filter((t) => t.id === 'example').length, 1, 'asking twice does not duplicate it');
});

test('a tree saved as a file imports as a new tree', { skip }, async () => {
  await openTree('My first trail');
  const file = await download(`[...document.querySelectorAll('.sb-item')].find((li) => li.classList.contains('is-active')).querySelector('.sb-more').click();
    [...document.querySelectorAll('#treemenu .mi')].find((b) => b.textContent === 'Save as file').click();`);
  assert.equal(file.name, 'My first trail.json');
  const doc = JSON.parse(file.text);
  assert.equal(doc.nodes.length, 3);
  await importText(JSON.stringify({ ...doc, id: 'imported-copy', title: 'Imported copy' }));
  await page.waitFor(`document.title.startsWith('Imported copy')`, 'the imported tree to open');
  assert.equal(await cards(), 3);
});

test('a backup restores a deleted tree without overwriting anything', { skip }, async () => {
  const file = await download(`document.getElementById('backupbtn').click();`);
  assert.match(file.name, /^trailnote-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const backup = JSON.parse(file.text);
  assert.equal(backup.app, 'trailnote');
  assert.equal(backup.trees.length, 3);
  await importText(file.text, file.name);
  await page.waitFor(`/already here/.test(document.getElementById('foot').textContent)`, 'the nothing-to-restore message');
  assert.equal((await trees()).length, 3);

  await treeMenu('Imported copy', 'Delete');
  await page.waitFor(`!document.getElementById('scrim').hidden`, 'the delete dialog');
  await page.click('#dlg-ok');
  await page.waitFor(`![...document.querySelectorAll('.sb-title')].some((e) => e.textContent === 'Imported copy')`, 'the tree to go');
  assert.equal((await trees()).length, 2);

  await importText(file.text, file.name);
  await page.waitFor(`/Restored 1 trail/.test(document.getElementById('foot').textContent)`, 'the restore message');
  const back = await tree('Imported copy');
  assert.equal(back.nodes.length, 3);
});

test('deleting a tree can be undone from the toast', { skip }, async () => {
  await treeMenu('Imported copy', 'Delete');
  await page.waitFor(`!document.getElementById('scrim').hidden`, 'the delete dialog');
  await page.click('#dlg-ok');
  await page.waitFor(`!document.getElementById('toast').hidden`, 'the undo toast');
  await page.click('#toast-act');
  await page.waitFor(`document.title.startsWith('Imported copy')`, 'the tree to come back');
  assert.equal((await tree('Imported copy')).nodes.length, 3);
});

test('on a phone with the trail list hidden, the canvas is full width', { skip }, async () => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page.eval(`localStorage.setItem('dtree-sidebar', '0'); localStorage.setItem('dtree-phoneview', 'map');`);
  await page.reload();
  await page.waitFor(`document.querySelector('#canvas .node[data-id]')`, 'cards on a phone');
  const w = await page.eval(`return document.getElementById('canvas').getBoundingClientRect().width;`);
  assert.ok(w > 300, 'canvas was ' + w + 'px wide');   // was 2px: a real bug found by the persona driver
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.reload();
});

test('on a phone, a first card opens readable, in view and uncovered, whatever zoom the example was left at', { skip }, async () => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page.eval(`localStorage.setItem('dtree-phoneview', 'map');`);
  await page.reload();
  await page.waitFor(`document.querySelector('.sb-title')`, 'the app');
  await page.eval(`document.getElementById('examplebtn').click();`);
  await page.waitFor(`document.title.startsWith('Example')`, 'the example');
  await page.eval(`document.getElementById('zfit').click();`);
  assert.match(await page.eval(`return document.getElementById('zlabel').textContent;`), /^[1-5]\d%$/, 'the example fits small');
  await page.eval(`if (document.body.classList.contains('sb-off')) document.getElementById('sbtoggle').click();`);   // the trail list holds New trail
  await page.eval(`document.getElementById('newtree').click();`);
  await page.waitFor(`document.activeElement && document.activeElement.classList.contains('sb-rename')`, 'the name box to take focus');
  await page.key('Enter');
  assert.equal(await page.eval(`return document.getElementById('zlabel').textContent;`), '100%', 'a new tree does not inherit the example zoom');
  await page.eval(`document.getElementById('addfirst').click();`);
  await page.waitFor(`document.activeElement && document.activeElement.closest && document.activeElement.closest('.quickform')`, 'the add-a-card sheet');
  const r = await page.eval(`const i = document.querySelector('.quickform input'), b = i.getBoundingClientRect();
    return { h: b.height, inView: b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth, onTop: document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === i, kinds: document.querySelectorAll('.quickform [role=radio]').length };`);
  assert.ok(r.h >= 40, 'title box is ' + r.h + 'px tall');
  assert.ok(r.inView, 'title box is on screen');
  assert.ok(r.onTop, 'nothing covers the title box');
  assert.equal(r.kinds, 6, 'the kinds as buttons');
  await page.key('Escape');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.reload();
});

test('on a phone the trail is an outline: a row per card, tap to open, add a card by hand', { skip }, async () => {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await page.eval(`localStorage.setItem('dtree-phoneview', 'outline');`);
  await page.reload();
  await page.waitFor(`document.querySelector('.sb-title')`, 'the app');
  await page.eval(`document.getElementById('examplebtn').click();`);
  await page.waitFor(`document.title.startsWith('Example') && document.querySelectorAll('#canvas .orow').length === 12`, 'a row for each of the example’s cards');
  assert.equal(await page.eval(`return document.querySelector('#mseg [aria-selected="true"]').textContent;`), 'Outline');
  const first = await page.eval(`return document.querySelector('#canvas .orow').dataset.id;`);
  await page.eval(`document.querySelector('#canvas .orow').click();`);
  await page.waitFor(`document.querySelector('#canvas .orow.is-selected')`, 'the row to be selected');
  assert.equal(await page.eval(`return document.querySelector('#canvas .orow.is-selected').dataset.id;`), first);
  const sheet = () => page.eval(`const p = document.getElementById('panel'), r = p.getBoundingClientRect(); return [getComputedStyle(p).position, Math.round(innerHeight - r.bottom), Math.round(r.height), document.body.classList.contains('sheet-full')];`);
  let sh = await sheet();
  assert.deepEqual([sh[0], sh[1], sh[3]], ['fixed', 0, false], 'the card opens as a sheet from the bottom, as a peek');
  assert.ok(sh[2] <= 262, 'the peek is short: ' + sh[2]);
  await page.eval(`document.querySelector('.sheetgrip').click();`);
  sh = await sheet();
  assert.ok(sh[3] && sh[2] > 262, 'the grip shows all of the card');
  await page.eval(`[...document.querySelectorAll('#panel .btn')].find((b) => b.textContent === 'Add under').click();`);
  await page.waitFor(`document.activeElement && document.activeElement.closest && document.activeElement.closest('.quickform')`, 'the add-a-card sheet');
  await page.type('Asked by phone');
  await page.eval(`document.querySelector('.quickform [data-k="question"]').click(); document.querySelector('.quickform button[type=submit]').click();`);
  await page.waitFor(`[...document.querySelectorAll('#canvas .orow .tn-card__title')].some((t) => t.textContent === 'Asked by phone')`, 'the new card in the outline');
  assert.match(await page.eval(`return document.querySelector('#canvas .orow.is-selected').textContent;`), /Asked by phone.*Question/, 'added as a question, and opened');
  // the trail list slides over the screen and closes when a trail is picked
  await page.eval(`document.getElementById('sbtoggle').click();`);
  assert.equal(await page.eval(`return getComputedStyle(document.getElementById('sidebar')).position + ' ' + document.body.classList.contains('drawer-open');`), 'fixed true', 'a drawer over the screen');
  await page.eval(`document.querySelector('#sidebar .sb-item.is-active .sb-name').click();`);
  assert.equal(await page.eval(`return document.body.classList.contains('drawer-open');`), false, 'closed after picking a trail');
  await page.eval(`document.querySelector('#mseg [data-pv="map"]').click();`);
  await page.waitFor(`document.querySelector('#canvas .node[data-id]')`, 'the map');
  await page.eval(`localStorage.removeItem('dtree-phoneview');`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await page.reload();
});

test('the card panel floats while a card is open; pinned, a click on the map leaves it open and × closes it', { skip }, async () => {
  await page.waitFor(`document.querySelector('#canvas .node[data-id]')`, 'cards');
  const shown = () => page.eval(`return getComputedStyle(document.getElementById('panel')).display !== 'none';`);
  const open = () => page.eval(`document.querySelector('#canvas .node[data-id]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  const clickMap = () => page.eval(`document.querySelector('#canvas .t-inner').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await page.key('Escape');
  assert.equal(await shown(), false, 'nothing open, no panel');
  await open();
  assert.equal(await shown(), true, 'a card open, the panel shows');
  assert.equal(await page.eval(`return getComputedStyle(document.getElementById('panel')).position;`), 'absolute', 'over the map');
  await clickMap();
  assert.equal(await shown(), false, 'unpinned: a click on the map closes it');
  await open();
  await page.click('.pinbtn');
  await clickMap();
  assert.equal(await shown(), true, 'pinned: a click on the map leaves it open');
  assert.equal(await page.eval(`return getComputedStyle(document.getElementById('panel')).position;`), 'absolute', 'still over the map, not a column');
  await page.reload();
  await page.waitFor(`document.body.classList.contains('panel-pinned')`, 'the pin remembered');
  await open();
  await page.eval(`document.querySelector('#panel .closex').click();`);
  assert.equal(await shown(), false, '× closes it, pinned or not');
  await open();
  await page.click('.pinbtn');
  await page.key('Escape');
});

test('web addresses in notes are links that open in a new tab, and nothing in a note runs as HTML', { skip }, async () => {
  const n = (id, title, note) => ({ id, parent: null, kind: 'idea', status: 'open', title, decision: note, reason: '', outcome: '' });
  await page.waitFor(`document.querySelector('.sb-title') && document.querySelector('#canvas .node[data-id], #canvas .canvas-empty')`, 'the app to finish loading');
  await importText(JSON.stringify({ id: 'links', title: 'Links', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [],
    nodes: [n('a1', 'Has a link', 'Guide: https://example.com/guide?x=1. Then <img src=x onerror="window.__pwned=1"> and (see http://example.org/a).')] }));
  await page.waitFor(`document.title.startsWith('Links')`, 'the imported tree');
  await page.waitFor(`document.querySelector('#canvas .node[data-id="a1"]')`, 'the imported card');
  await page.click('#canvas .node[data-id="a1"]');
  await page.waitFor(`document.querySelectorAll('#panel .field a').length === 2`, 'two links in the note');
  const got = await page.eval(`return [...document.querySelectorAll('#panel .field a')].map((a) => [a.getAttribute('href'), a.target, a.rel]).concat([[!!document.querySelector('#panel .field img'), window.__pwned || null, document.querySelector('#panel .field p').textContent]]);`);
  assert.deepEqual(got[0], ['https://example.com/guide?x=1', '_blank', 'noopener noreferrer'], 'the full stop is left outside the link');
  assert.equal(got[1][0], 'http://example.org/a', 'the closing bracket is left outside the link');
  assert.deepEqual(got[2].slice(0, 2), [false, null], 'markup in a note stays text');
  assert.ok(got[2][2].includes('<img src=x'), 'and is shown as written');
});

test('the edit form shows the essentials first and keeps the rest under More', { skip }, async () => {
  await page.eval(`[...document.querySelectorAll('#panel .btn')].find((b) => b.textContent === 'Edit').click();`);
  await page.waitFor(`document.querySelector('#panel form details.more')`, 'the edit form');
  const f = await page.eval(`const d = document.querySelector('#panel form details.more'); const vis = (el) => el.getBoundingClientRect().height > 0;
    return { open: d.open, shown: [...document.querySelectorAll('#panel form input[type=text], #panel form select, #panel form textarea')].filter(vis).map((e) => e.name), hidden: [...d.querySelectorAll('input, select, textarea')].map((e) => e.name) };`);
  assert.equal(f.open, false, 'More starts closed on a card with nothing extra filled in');
  assert.deepEqual(f.shown, ['title', 'kind', 'status', 'decision', 'reason']);
  assert.deepEqual(f.hidden, ['outcome', 'date', 'approx', 'replacedBy', 'refs', 'here']);   // no "Came from": this card is alone in its tree
  await page.eval(`const d = document.querySelector('#panel form details.more'); d.open = true; document.querySelector('#panel form [name=date]').value = '2026-12-01'; document.querySelector('#panel form button[type=submit]').click();`);
  await page.waitFor(`!document.querySelector('#panel form')`, 'the form to save');
  await page.eval(`[...document.querySelectorAll('#panel .btn')].find((b) => b.textContent === 'Edit').click();`);
  await page.waitFor(`document.querySelector('#panel form details.more')`, 'the edit form again');
  assert.equal(await page.eval(`return document.querySelector('#panel form details.more').open;`), true, 'More opens by itself when the card has a date');
  await page.key('Escape');
});

test('the whose-cards filter only shows on a shared trail', { skip }, async () => {
  const at = Date.UTC(2026, 10, 25, 12);
  const n = (id, parent, title, uid, by) => ({ id, parent, kind: 'idea', status: 'open', title, decision: '', reason: '', outcome: '', meta: { added: { by, uid, via: 'hand', at } } });
  const doc = (id, title, extra) => JSON.stringify({ id, title, here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [], ...extra,
    nodes: [n('w1', null, 'Plan', 'u_bola', 'Bola'), n('w2', 'w1', 'Bola idea', 'u_bola', 'Bola'), n('w3', 'w1', 'Ade idea', 'u_ade', 'Ade')] });
  await importText(doc('solo', 'Solo'));
  await page.waitFor(`document.title.startsWith('Solo')`, 'the imported tree');
  assert.equal(await page.eval(`return document.getElementById('whobtn').hidden;`), true, 'two people’s cards, but not shared: no filter');
  await importText(doc('duo', 'Duo', { sharing: { people: 1, link: false } }));
  await page.waitFor(`document.title.startsWith('Duo')`, 'the shared tree');
  assert.equal(await page.eval(`return document.getElementById('whobtn').hidden;`), false, 'shared: the filter shows');
  assert.deepEqual(await page.eval(`return [...document.querySelectorAll('#whorows input')].map((c) => c.dataset.label);`), ['Bola', 'Ade'], 'people only');
});

test('Claude sessions are named: bylines, the whose-cards filter, where people stand, and saves keep their views and removed cards', { skip }, async () => {
  const at = Date.UTC(2026, 10, 25, 12);
  const stamp = (by, uid, via, agent) => ({ added: { by, uid, via, at, ...(via === 'claude' ? { key: 'Claude Code on this Mac' } : {}), ...(agent ? { agent } : {}) } });
  const n = (id, parent, title, meta, extra = {}) => ({ id, parent, kind: 'idea', status: 'open', title, decision: '', reason: '', outcome: '', meta, ...extra });
  const positions = {
    u_bola: { name: 'Bola', status: 'done', reason: 'Ready to go', at },
    'u_bola~copy-session': { name: 'Bola', agent: 'Copy session', status: 'ended', reason: 'Too long for the page', at },
    'u_ade~research-session': { name: 'Ade', agent: 'Research session', status: 'open', reason: 'Needs data', at },
  };
  const removed = [{ id: 'gone1', title: 'Old idea', parent: 'q1', at, by: 'Bola', via: 'claude', agent: 'Copy session' }];
  await importText(JSON.stringify({ id: 'agents', title: 'Agents', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [], removed, sharing: { people: 1, link: false },
    nodes: [
      n('q1', null, 'Launch plan', stamp('Bola', 'u_bola', 'hand'), { positions }),
      n('c1', 'q1', 'Write the copy', stamp('Bola', 'u_bola', 'claude', 'Copy session')),
      n('c2', 'q1', 'Find numbers', stamp('Ade', 'u_ade', 'claude', 'Research session')),
      n('c3', 'q1', 'Call the venue', stamp('Ade', 'u_ade', 'hand')),
      n('c4', 'q1', 'Old style card', stamp('Bola', 'u_bola', 'claude')),
    ] }));
  await page.waitFor(`document.title.startsWith('Agents')`, 'the imported tree');
  await page.waitFor(`document.querySelector('#canvas .node[data-id="c1"]')`, 'the cards');
  const byline = async (id) => { await page.eval(`document.querySelector('#canvas .node[data-id="${id}"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`); await page.waitFor(`document.querySelector('#panel .byline')`, 'a byline'); return page.eval(`return document.querySelector('#panel .byline').textContent;`); };
  assert.match(await byline('c1'), /^Added by Bola’s Copy session, through Claude, \S/, 'a named session');
  assert.match(await byline('c4'), /^Added by Bola, through Claude \(Claude Code on this Mac\), /, 'no session name: today’s wording');
  assert.match(await byline('c3'), /^Added by Ade, by hand, /);

  const boxes = () => page.eval(`return document.getElementById('whobtn').hidden ? null : [...document.querySelectorAll('#whorows input')].map((c) => c.dataset.label);`);
  const tick = (label) => page.eval(`document.getElementById('whobtn').click(); [...document.querySelectorAll('#whorows input')].find((c) => c.dataset.label === ${JSON.stringify(label)}).click(); document.getElementById('whobtn').click();`);
  const clear = () => page.eval(`return [...document.querySelectorAll('#canvas .node[data-id]:not(.faded)')].map((e) => e.dataset.id).sort();`);
  const label = () => page.eval(`return document.getElementById('wholabel').textContent;`);
  const showAll = () => page.eval(`document.getElementById('whoall').click();`);
  assert.deepEqual(await boxes(), ['Bola', 'Ade'], 'people only: sessions count as their person');
  assert.equal(await label(), 'Everyone');
  await tick('Bola');
  assert.deepEqual(await clear(), ['c1', 'c4', 'q1'], 'a person covers their hand cards and all their sessions');
  assert.equal(await label(), 'Bola');
  const cls = () => page.eval(`return Object.fromEntries([...document.querySelectorAll('#canvas .node[data-id]')].map((e) => [e.dataset.id, e.classList.contains('faded') ? 'faded' : e.classList.contains('context') ? 'context' : 'clear']));`);
  await showAll(); await tick('Ade');
  assert.deepEqual(await cls(), { q1: 'context', c1: 'faded', c2: 'clear', c3: 'clear', c4: 'faded' }, 'Ade’s cards clear, the card they branch from readable, the rest faded');
  assert.deepEqual(await page.eval(`return [...document.querySelectorAll('#canvas .edgeg[data-edge="tree"]')].filter((e) => !e.classList.contains('dim')).map((e) => e.dataset.to).sort();`), ['c2', 'c3'], 'only the lines to Ade’s cards stay strong');
  await tick('Bola');
  assert.deepEqual(await clear(), ['c1', 'c2', 'c3', 'c4', 'q1'], 'two people: either will do');
  assert.equal(await label(), 'Bola +1');
  await showAll();
  assert.deepEqual(await clear(), ['c1', 'c2', 'c3', 'c4', 'q1']);
  assert.equal(await label(), 'Everyone');

  assert.ok(await page.eval(`return [...document.querySelectorAll('#canvas .node[data-id="q1"] text')].some((t) => t.textContent === '2 other views');`), 'the pill counts the sessions’ views too');
  await page.click('#canvas .node[data-id="q1"]');
  await page.waitFor(`document.querySelector('#panel .poslist')`, 'where people stand');
  const rows = await page.eval(`return [...document.querySelectorAll('#panel .poslist li')].map((li) => [li.dataset.key, li.classList.contains('agent'), li.textContent]);`);
  assert.deepEqual(rows, [
    ['u_bola', false, 'BBolaWould settle itReady to go'],
    ['u_bola~copy-session', true, 'BBola’s Copy sessionthrough ClaudeWould drop itToo long for the page'],
    ['u_ade~research-session', true, 'AAde’s Research sessionthrough ClaudeWould keep it openNeeds data'],
  ]);

  await page.key('F2'); await page.type('Launch plan v2'); await page.key('Enter');   // a hand edit
  let t = await saved('Agents', (t) => !!byTitle(t, 'Launch plan v2'), 'the hand edit');
  assert.deepEqual(byTitle(t, 'Launch plan v2').positions, positions, 'a hand save leaves every view as it was');
  assert.deepEqual(t.removed, removed, 'and keeps the removed cards');
  await page.key('z', 'Control');
  t = await saved('Agents', (t) => !!byTitle(t, 'Launch plan'), 'the undo');
  assert.deepEqual(t.removed, removed, 'undo does not touch the removed cards');
  assert.deepEqual(byTitle(t, 'Launch plan').positions, positions);
});

test('a Claude session named after its person is not repeated, whatever the apostrophe or form of the name', { skip }, async () => {
  const pos = { 'u_ben~bens-growth-chat': { name: 'Ben', agent: "Ben's growth chat", status: 'ended', reason: 'Too few to bring people back', at: 1 },
    'u_bc~ben-planning-chat': { name: 'Ben Carter', agent: 'Ben planning chat', status: 'open', reason: 'Worth a try', at: 2 },
    'u_ada~growth-chat': { name: 'Ada', agent: 'Growth chat', status: 'open', reason: 'Maybe', at: 3 } };
  await importText(JSON.stringify({ id: 'apos', title: 'Apostrophes', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [],
    nodes: [{ id: 'p1', parent: null, kind: 'idea', status: 'open', title: 'Three a day', decision: '', reason: '', outcome: '', positions: pos }] }));
  await page.waitFor(`document.title.startsWith('Apostrophes')`, 'the imported trail');
  await page.eval(`document.querySelector('#canvas .node[data-id="p1"]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await page.waitFor(`document.querySelector('#panel .poslist li')`, 'where people stand');
  const names = await page.eval(`return [...document.querySelectorAll('#panel .poslist .tn-person__head > span:first-child')].map((s) => s.textContent);`);
  assert.deepEqual(names, ["Ben's growth chat", 'Ben planning chat', 'Ada’s Growth chat'], 'a name the session already starts with, full or first, is not added again');
});

test('the trail list can be searched; Escape clears it', { skip }, async () => {
  await page.waitFor(`document.querySelectorAll('.sb-item').length > 2`, 'several trails');
  await page.eval(`if (document.body.classList.contains('sb-off')) document.getElementById('sbtoggle').click();`);   // an earlier phone test left the list closed
  const titles = () => page.eval(`return [...document.querySelectorAll('.sb-item .sb-title')].map((t) => t.textContent);`);
  const all = (await titles()).length;
  await page.eval(`const i = document.getElementById('trailsearch'); i.focus(); i.value = 'apostro'; i.dispatchEvent(new Event('input', { bubbles: true }));`);
  assert.deepEqual(await titles(), ['Apostrophes']);
  await page.eval(`const i = document.getElementById('trailsearch'); i.value = 'zzzz'; i.dispatchEvent(new Event('input', { bubbles: true }));`);
  assert.equal(await page.eval(`return document.getElementById('sbnone').hidden;`), false, 'says nothing matches');
  await page.key('Escape');
  assert.equal((await titles()).length, all, 'Escape shows them all again');
});

test('stickers: stick and take off your own from the card panel; they show on the card and are saved', { skip }, async () => {
  await page.eval(`document.getElementById('examplebtn').click();`);
  await page.waitFor(`document.title.startsWith('Example')`, 'the example');
  await page.eval(`const g = [...document.querySelectorAll('#canvas .node[data-id]')].find((x) => x.getAttribute('data-id') === 'e3'); g.dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await page.waitFor(`document.querySelectorAll('.stkbtn').length === 4`, 'the four stickers in the panel');
  await page.eval(`document.querySelector('.stkbtn').click();`);
  await page.waitFor(`document.querySelector('#canvas .node[data-id="e3"] .stk') && document.querySelector('.stkbtn').getAttribute('aria-pressed') === 'true'`, 'a gold star on the card');
  await new Promise((r) => setTimeout(r, 700));
  const saved = (await trees()).find((t) => t.id === 'example').nodes.find((n) => n.id === 'e3').stickers;
  assert.ok(saved && saved.star && saved.star.me && saved.star.me.via === 'hand', 'saved as mine');
  await page.eval(`document.querySelector('.stkbtn').click();`);
  await page.waitFor(`!document.querySelector('#canvas .node[data-id="e3"] .stk')`, 'the star taken off');
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(!(await trees()).find((t) => t.id === 'example').nodes.find((n) => n.id === 'e3').stickers, 'and gone from the saved trail');
});

test('fold to a level shows only the first levels of a long trail, and Show everything brings it all back', { skip }, async () => {
  await page.eval(`document.getElementById('examplebtn').click();`);
  await page.waitFor(`document.title.startsWith('Example') && document.querySelectorAll('#canvas .node[data-id]').length`, 'the example');
  await page.eval(`document.getElementById('foldbtn').click();`);
  await page.waitFor(`document.querySelectorAll('#treemenu .foldmi').length >= 3`, 'the fold menu');
  await page.eval(`[...document.querySelectorAll('#treemenu .foldmi')].find((b) => /Show 2 levels/.test(b.textContent)).click();`);
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 4`, 'the top card and its three children');
  assert.match(await page.eval(`return document.getElementById('foot').textContent;`), /4 of 12 cards/);
  await page.eval(`document.getElementById('foldbtn').click();`);
  await page.waitFor(`document.querySelectorAll('#treemenu .foldmi').length >= 3`, 'the fold menu again');
  await page.eval(`[...document.querySelectorAll('#treemenu .foldmi')].find((b) => /Show everything/.test(b.textContent)).click();`);
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 12`, 'every card again');
});

test('a long trail opens at three levels; folded cards say what they hold; finished branches fold in one go', { skip }, async () => {
  const c = (id, parent, status, title) => ({ id, parent, kind: 'idea', status, title, decision: '', reason: '', outcome: '' });
  const nodes = [c('r', null, 'open', 'Big question')];
  for (let s = 0; s < 4; s++) { nodes.push(c('s' + s, 'r', 'open', 'Section ' + s)); for (let g = 0; g < 3; g++) { nodes.push(c(`g${s}${g}`, 's' + s, 'open', `Group ${s}${g}`)); for (let k = 0; k < 4; k++) nodes.push(c(`c${s}${g}${k}`, `g${s}${g}`, g === 0 ? 'done' : k === 3 ? 'ended' : 'open', `Card ${s}${g}${k}`)); } }
  await importText(JSON.stringify({ id: 'bigone', title: 'Big one', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [], nodes }));
  await page.waitFor(`document.title.startsWith('Big one')`, 'the big trail');
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 17`, 'the top card, sections and groups only');
  assert.match(await page.eval(`return document.querySelector('.tog.col title').textContent;`), /^4 folded: 4 settled$/, 'a folded group says what it holds');
  assert.ok(await page.eval(`return document.querySelectorAll('.tog.col .fb').length > 0;`), 'with a small bar');
  await page.eval(`document.getElementById('foldbtn').click();`);
  await page.waitFor(`document.querySelectorAll('#treemenu .foldmi').length`, 'the fold menu');
  await page.eval(`[...document.querySelectorAll('#treemenu .foldmi')].find((b) => /everything/.test(b.textContent)).click();`);
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 65`, 'every card');
  await page.waitFor(`!document.getElementById('minimap').hidden`, 'a minimap once the trail is bigger than the screen');
  const jumped = await page.eval(`var c = document.getElementById('canvas'), m = document.getElementById('minimap'), r = m.querySelector('canvas').getBoundingClientRect(); c.scrollTop = 0;
    m.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: r.left + r.width / 2, clientY: r.bottom - 2 }));
    m.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 })); return c.scrollTop;`);
  assert.ok(jumped > 200, 'clicking the bottom of the minimap moves the map down');
  await page.eval(`document.getElementById('foldbtn').click();`);
  await page.waitFor(`[...document.querySelectorAll('#treemenu .foldmi')].some((b) => /Fold finished branches4/.test(b.textContent))`, 'four finished branches offered');
  await page.eval(`[...document.querySelectorAll('#treemenu .foldmi')].find((b) => /finished/.test(b.textContent)).click();`);
  await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 49`, 'the four all-settled groups folded');
});

test('a link an AI app gives after logging opens that trail with the card open, then tidies the address', { skip }, async () => {
  const base = url.split('#')[0];
  const visit = async (address) => { await page.eval(`window.onbeforeunload = null; location.href = ${JSON.stringify(address)};`).catch(() => {}); await new Promise((r) => setTimeout(r, 600)); };
  await visit(base + '?open=example&card=e5');
  await page.waitFor(`document.title.startsWith('Example') && document.body.classList.contains('panel-open')`, 'the example with a card open', 8000);
  assert.match(await page.eval(`return document.getElementById('panel').textContent;`), /Supervisor's feedback on the proposal/);
  assert.equal(await page.eval(`return location.search;`), '', 'the address is tidied');
  await visit(base + '?open=example&card=gone');
  await page.waitFor(`document.title.startsWith('Example') && /That card is no longer on this trail/.test(document.getElementById('foot').textContent)`, 'a note that the card has gone', 8000);
});

test('by hand, a card takes code and the trail its repository, and the code opens there', { skip }, async () => {
  await page.eval(`document.getElementById('foldbtn').click();`);
  await page.waitFor(`document.querySelectorAll('#treemenu .foldmi').length`, 'the fold menu');
  await page.eval(`[...document.querySelectorAll('#treemenu .foldmi')].find((b) => /everything/.test(b.textContent)).click();`);
  await page.eval(`document.querySelector('#treelist .sb-name[aria-current="true"]').parentNode.querySelector('.sb-more').click();`);
  await page.waitFor(`[...document.querySelectorAll('#treemenu .mi')].some((b) => /code project/.test(b.textContent))`, 'Use in a code project in the trail menu');
  await page.eval(`[...document.querySelectorAll('#treemenu .mi')].find((b) => /code project/.test(b.textContent)).click();`);
  await page.waitFor(`document.querySelector('.codeproj #repoin')`, 'the code project dialog');
  assert.equal(await page.eval(`return document.querySelector('.codeproj pre');`), null, 'no lines for an agent: a trail in this browser alone is out of its reach');
  assert.match(await page.eval(`return document.querySelector('.codeproj').textContent;`), /kept in this browser only, so a coding agent can’t reach it/);
  await page.eval(`var i = document.getElementById('repoin'); i.value = 'https://github.com/acme/widgets.git'; i.dispatchEvent(new Event('change')); [...document.querySelectorAll('.codeproj button')].find((b) => b.textContent === 'Done').click();`);
  await page.eval(`document.querySelector('#canvas .node[data-id]').dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
  await page.waitFor(`[...document.querySelectorAll('#panel button')].some((b) => b.textContent === 'Edit')`, 'a card open');
  await page.eval(`[...document.querySelectorAll('#panel button')].find((b) => b.textContent === 'Edit').click();`);
  await page.waitFor(`document.querySelector('#panel textarea[name=refs]')`, 'a code field in the edit form');
  await page.eval(`document.querySelector('#panel textarea[name=refs]').value = '3f9a2c1d\\n#42\\nsrc/app.js:120'; document.querySelector('#panel form').requestSubmit();`);
  await page.waitFor(`document.querySelectorAll('#panel a.coderef').length === 3`, 'three code links');
  assert.deepEqual(await page.eval(`return [...document.querySelectorAll('#panel a.coderef')].map((a) => a.getAttribute('href'));`),
    ['https://github.com/acme/widgets/commit/3f9a2c1d', 'https://github.com/acme/widgets/issues/42', 'https://github.com/acme/widgets/blob/HEAD/src/app.js#L120']);
});

test('no script errors were raised along the way', { skip }, async () => {
  assert.deepEqual(page.errors, []);
});
