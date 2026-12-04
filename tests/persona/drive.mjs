#!/usr/bin/env node
// Lets a simulated person use the real Hilbase page, one action per command.
// Each person gets their own headless Chrome and profile, kept running between
// commands, so their trees persist as they would in a real browser.
//
//   node tests/persona/drive.mjs <who> start [phone|tablet|desktop]
//   node tests/persona/drive.mjs <who> look
//   node tests/persona/drive.mjs <who> click "<visible text, button name or card title>"
//   node tests/persona/drive.mjs <who> dblclick "<card title>"
//   node tests/persona/drive.mjs <who> type "<text>"
//   node tests/persona/drive.mjs <who> key Enter | Tab | Escape | Delete | F2 | ArrowUp | ctrl+z | alt+ArrowDown | shift+s | 2
//   node tests/persona/drive.mjs <who> fill "<field label>" "<text>"
//   node tests/persona/drive.mjs <who> choose "<field label>" "<option>"
//   node tests/persona/drive.mjs <who> drag "<card>" "<target card>" [into|above|below]
//   node tests/persona/drive.mjs <who> scroll <dx> <dy>
//   node tests/persona/drive.mjs <who> data [out.json]
//   node tests/persona/drive.mjs <who> stop
//
// After each action it prints what is on screen and saves a screenshot.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, Connection, Page } from '../cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const APP = pathToFileURL(join(root, 'dist', 'index.html')).href;
const DEVICES = {
  phone: { width: 390, height: 844, mobile: true },
  tablet: { width: 820, height: 1180, mobile: true },
  desktop: { width: 1366, height: 820, mobile: false },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
process.stdout.on('error', () => {});   // a closed pipe (| head) is not an error
const [who, cmd, ...args] = process.argv.slice(2);
if (!who || !cmd || !/^[\w-]+$/.test(who)) {
  console.log('Usage: node tests/persona/drive.mjs <who> <command> [args]  (see the top of this file)');
  process.exit(2);
}
const home = join(tmpdir(), 'trailnote-personas', who);
const stateFile = join(home, 'state.json');
const shots = join(home, 'shots');

function readState() { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return null; } }
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }

async function start(device = 'desktop') {
  if (!DEVICES[device]) throw new Error('Device must be phone, tablet or desktop.');
  const st = readState();
  if (st && alive(st.pid)) throw new Error(`Already started (${st.device}). Use "stop" first.`);
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('Build the page first: npm run build');
  const bin = findChrome(); if (!bin) throw new Error('No Chrome or Chromium found. Set CHROME_PATH.');
  const profile = join(home, 'profile');
  mkdirSync(profile, { recursive: true }); mkdirSync(shots, { recursive: true });
  try { rmSync(join(profile, 'DevToolsActivePort')); } catch {}
  const d = DEVICES[device];
  const proc = spawn(bin, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
    `--window-size=${d.width},${d.height}`, '--allow-file-access-from-files', APP], { detached: true, stdio: 'ignore' });
  proc.unref();
  let port = null;
  for (let i = 0; i < 150 && !port; i++) {
    await sleep(100);
    try { port = +readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; } catch {}
  }
  if (!port) throw new Error('Chrome did not start.');
  writeFileSync(stateFile, JSON.stringify({ pid: proc.pid, port, device, step: (st && st.step) || 0 }));
}

async function connect() {
  const st = readState();
  if (!st || !alive(st.pid)) throw new Error('Not started. Run: start [phone|tablet|desktop]');
  let target = null;
  for (let i = 0; i < 50 && !target; i++) {
    const list = await fetch(`http://127.0.0.1:${st.port}/json/list`).then((r) => r.json()).catch(() => []);
    target = list.find((t) => t.type === 'page');
    if (!target) await sleep(100);
  }
  if (!target) throw new Error('The browser has no page open.');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Could not reach the browser.')); });
  const page = new Page(new Connection(ws), undefined);
  const d = DEVICES[st.device];
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: 1, mobile: d.mobile });
  await page.send('Emulation.setTouchEmulationEnabled', d.mobile ? { enabled: true, maxTouchPoints: 5 } : { enabled: false });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return { page, ws, st };
}

// ---- in-page helpers, injected as text ----
const FIND = `
function __label(el) {
  if (el.classList && el.classList.contains('sb-name')) return el.querySelector('.sb-title').textContent;
  if (el.matches && el.matches('.node[data-id]')) { const t = [...el.querySelectorAll('text.lbl tspan')].map((s) => s.textContent).join(' '); const a = el.getAttribute('aria-label') || ''; return a || t; }
  return (el.getAttribute && (el.getAttribute('aria-label') || '')) || (el.textContent || el.value || el.title || '');
}
function __visible(el) {
  if (el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1) return false;
  const cs = getComputedStyle(el); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0.05;
}
function __find(q, kinds) {
  q = q.trim().replace(/\\s+/g, ' ').toLowerCase();
  const scrim = document.getElementById('scrim');
  const pools = [];
  if (scrim && !scrim.hidden) pools.push([...scrim.querySelectorAll('button')]);
  else {
    const menu = document.getElementById('treemenu'); if (menu && !menu.hidden) pools.push([...menu.querySelectorAll('.mi')]);
    if (kinds !== 'card') pools.push([...document.querySelectorAll('button, a[href], [role=menuitem], input[type=checkbox], input[type=color], .sb-name')].filter((e) => !e.matches('.sb-name *')));
    pools.push([...document.querySelectorAll('#canvas .node[data-id], #canvas .r-stop[data-id], #canvas [data-edge]')]);
    if (kinds !== 'card') pools.push([...document.querySelectorAll('input[type=text], input[type=date], textarea, select')]);
  }
  const norm = (s) => String(s).trim().replace(/\\s+/g, ' ').toLowerCase();
  for (const test of [(l) => l === q, (l) => l.startsWith(q), (l) => l.includes(q)])
    for (const pool of pools) for (const el of pool) {
      const l = norm(__label(el)); if (l && test(l)) return el;
    }
  return null;
}`;

const SUMMARY = `(() => {
  const out = [];
  const vis = (el) => el && !el.closest('[hidden]') && el.getBoundingClientRect().width > 0;
  const txt = (s) => String(s || '').trim().replace(/\\s+/g, ' ');
  const view = document.querySelector('.segb[aria-pressed="true"]');
  const title = document.getElementById('ttitle');
  out.push('View: ' + (view ? txt(view.textContent) : '?') + '   Open tree: "' + (title ? title.value : '') + '"');
  const icons = [...document.querySelectorAll('header button, .zoomer button, .tip-x, .closex, .sb-more, #newtree')].filter((b) => vis(b) && !txt(b.textContent).replace(/[−+×]/g, '') && b.getAttribute('aria-label'));
  if (icons.length) out.push('Icon buttons on screen (click them by these names): ' + [...new Set(icons.map((b) => b.getAttribute('aria-label')))].join(' | '));
  const sb = document.getElementById('sidebar');
  if (sb && getComputedStyle(sb).display !== 'none') {
    out.push('Tree list: ' + [...document.querySelectorAll('.sb-item')].map((li) => { const t = li.querySelector('.sb-title'); const c = li.querySelector('.sb-count'); return t ? (li.classList.contains('is-active') ? '*' : '') + t.textContent + (c ? ' (' + c.textContent + ')' : '') : '(renaming)'; }).join(' | ') + '   [' + txt(document.getElementById('bktext').textContent) + ']');
  } else out.push('Tree list: hidden (menu button at top left shows it)');
  const scrim = document.getElementById('scrim');
  if (scrim && !scrim.hidden) out.push('DIALOG: ' + txt(document.getElementById('dlg-title').textContent) + ' - ' + txt(document.getElementById('dlg-text').textContent) + '  Buttons: ' + [...scrim.querySelectorAll('button')].map((b) => b.textContent).join(', '));
  const menu = document.getElementById('treemenu');
  if (menu && !menu.hidden) out.push('MENU open: ' + [...menu.querySelectorAll('.mi')].map((b) => b.textContent).join(', '));
  for (const id of ['help', 'lanes']) { const p = document.getElementById(id); if (p && !p.hidden) out.push((id === 'help' ? 'HELP popover: ' : 'LANES popover: ') + txt(p.innerText).slice(0, 900)); }
  const c = document.getElementById('canvas'), cr = c.getBoundingClientRect();
  const inView = (el) => { const r = el.getBoundingClientRect(); return r.right > cr.left && r.left < cr.right && r.bottom > cr.top && r.top < cr.bottom; };
  const nodes = [...c.querySelectorAll('.node[data-id]')], stops = [...c.querySelectorAll('.r-stop[data-id]')];
  if (nodes.length) {
    const shown = nodes.filter(inView);
    out.push('Cards: ' + nodes.length + ' in tree, ' + shown.length + ' on screen:');
    shown.slice(0, 30).forEach((g) => out.push('  - ' + txt(g.getAttribute('aria-label')) + (g.classList.contains('is-sel') ? '   <- selected' : '')));
    if (shown.length > 30) out.push('  ... and ' + (shown.length - 30) + ' more on screen');
    const col = c.querySelectorAll('.tog.col'); if (col.length) out.push('Collapsed branches: ' + col.length);
  } else if (stops.length) {
    out.push('Timeline: ' + stops.length + ' stops, lanes: ' + [...c.querySelectorAll('.r-lanes span')].map((s) => s.textContent).join(', '));
    stops.filter(inView).slice(0, 20).forEach((g) => out.push('  - ' + txt(g.getAttribute('aria-label'))));
  } else out.push('Canvas: ' + txt(c.innerText).slice(0, 200));
  const inl = document.querySelector('.inl'); if (inl) out.push('TITLE BOX open on a card, text so far: "' + inl.value + '"');
  const p = document.getElementById('panel');
  if (vis(p)) {
    const form = p.querySelector('form');
    if (form) {
      out.push('PANEL form: ' + txt((p.querySelector('h2') || {}).textContent));
      [...form.querySelectorAll('label')].forEach((l) => { const ctl = l.querySelector('input,textarea,select'); if (!ctl) return; const name = txt(l.firstChild && l.firstChild.textContent || l.textContent).slice(0, 40); let v = ctl.type === 'checkbox' ? (ctl.checked ? 'ticked' : 'not ticked') : ctl.tagName === 'SELECT' ? ctl.options[ctl.selectedIndex].text + '  (options: ' + [...ctl.options].map((o) => o.text).join(' / ').slice(0, 160) + ')' : '"' + ctl.value + '"'; out.push('  ' + name + ': ' + v); });
    } else out.push('PANEL: ' + txt(p.innerText).slice(0, 700));
    out.push('Panel buttons: ' + [...p.querySelectorAll('button')].filter(vis).map((b) => txt(b.textContent) || b.getAttribute('aria-label')).filter(Boolean).join(', '));
  }
  const tip = document.getElementById('tip'); if (tip && !tip.hidden) out.push('TIP shown: ' + txt(document.getElementById('tip-text').textContent));
  const toast = document.getElementById('toast'); if (toast && !toast.hidden) out.push('TOAST: ' + txt(toast.textContent));
  const foot = document.getElementById('foot'); if (foot && txt(foot.textContent)) out.push('Message line: ' + txt(foot.textContent));
  const a = document.activeElement; if (a && a !== document.body) out.push('Keyboard focus: ' + (a.className && a.className.baseVal != null ? 'card "' + txt(a.getAttribute('aria-label')).slice(0, 60) + '"' : a.tagName.toLowerCase() + (a.id ? '#' + a.id : '') + ' ' + txt(a.getAttribute('aria-label') || a.textContent || a.value).slice(0, 50)));
  return out.join('\\n');
})()`;

async function settle(page) { await sleep(320); }

async function shot(page, st, label) {
  st.step = (st.step || 0) + 1;
  const file = join(shots, String(st.step).padStart(3, '0') + '-' + label.replace(/[^a-z0-9]+/gi, '-').slice(0, 40) + '.png');
  const r = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(r.data, 'base64'));
  const cur = readState(); writeFileSync(stateFile, JSON.stringify({ ...cur, step: st.step }));
  return file;
}

async function mouseAt(page, x, y, type, extra = {}) {
  await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
}
async function center(page, q, kinds) {
  const r = await page.eval(`${FIND}
    const el = __find(${JSON.stringify(q)}, ${JSON.stringify(kinds || '')});
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    await new Promise((r) => setTimeout(r, 60));
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, bottom: b.bottom, h: b.height, what: (el.tagName.toLowerCase() === 'g' ? 'card' : el.tagName.toLowerCase()) + ' "' + String(__label(el)).trim().replace(/\\s+/g, ' ').slice(0, 70) + '"' };`);
  return r;
}

async function main() {
  if (cmd === 'start') {
    await start(args[0] || 'desktop');
    const { page, ws, st } = await connect();
    if (DEVICES[st.device].mobile) {   // a real phone has touch from the first moment: reload under touch emulation
      const loaded = new Promise((r) => (page.onLoad = r));
      await page.send('Page.reload'); await Promise.race([loaded, sleep(5000)]);
    }
    await page.waitFor(`document.querySelector('.sb-title')`, 'the app to load', 8000).catch(() => {});
    await settle(page);
    console.log(`Opened Hilbase on a ${st.device}.`);
    console.log(await page.eval(`return ${SUMMARY};`));
    console.log('Screenshot: ' + await shot(page, st, 'start'));
    ws.close(); return;
  }
  if (cmd === 'stop') {
    const st = readState();
    if (st && alive(st.pid)) {
      try {   // close like a person would, so the browser writes everything to disk
        const v = await fetch(`http://127.0.0.1:${st.port}/json/version`).then((r) => r.json());
        const ws = new WebSocket(v.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
      } catch {}
      for (let i = 0; i < 60 && alive(st.pid); i++) await sleep(100);
      if (alive(st.pid)) process.kill(st.pid);
    }
    console.log('Closed the browser. Trees stay saved in this person\'s profile; "start" opens them again.');
    return;
  }
  const { page, ws, st } = await connect();
  const phone = st.device !== 'desktop';
  let did = '';
  try {
    if (cmd === 'look') did = 'Looked.';
    else if (cmd === 'click' || cmd === 'dblclick') {
      const r = await center(page, args[0] || '', cmd === 'dblclick' ? 'card' : '');
      if (!r) throw new Error(`Nothing on screen matches "${args[0]}". Use "look" and pick text you can see.`);
      if (phone) {
        for (let i = 0; i < (cmd === 'dblclick' ? 2 : 1); i++) {
          await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
          await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          if (cmd === 'dblclick') await sleep(80);
        }
      } else {
        await mouseAt(page, r.x, r.y, 'mouseMoved');
        await mouseAt(page, r.x, r.y, 'mousePressed', { clickCount: 1 }); await mouseAt(page, r.x, r.y, 'mouseReleased', { clickCount: 1 });
        if (cmd === 'dblclick') { await mouseAt(page, r.x, r.y, 'mousePressed', { clickCount: 2 }); await mouseAt(page, r.x, r.y, 'mouseReleased', { clickCount: 2 }); }
      }
      did = `${phone ? (cmd === 'dblclick' ? 'Double-tapped' : 'Tapped') : (cmd === 'dblclick' ? 'Double-clicked' : 'Clicked')} ${r.what}.`;
    } else if (cmd === 'type') {
      const ok = await page.eval(`const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA');`);
      if (!ok) throw new Error('Nothing is ready for typing. Click a field or make a new card first.');
      await page.type(args[0] || ''); did = `Typed "${args[0]}".`;
    } else if (cmd === 'key') {
      const combo = String(args[0] || ''); const parts = combo.split('+'); const k = parts.pop();
      const mods = parts.map((m) => ({ ctrl: 'Control', control: 'Control', cmd: 'Meta', meta: 'Meta', alt: 'Alt', option: 'Alt', shift: 'Shift' })[m.toLowerCase()]);
      if (mods.includes(undefined) || !k) throw new Error('Write keys like Enter, Tab, ctrl+z, alt+ArrowUp, shift+s.');
      if (phone && !/^(Enter|Backspace)$/.test(k)) throw new Error('On a phone or tablet keyboard only Enter and Backspace (and typing) are available.');
      await page.key(k.length === 1 ? k.toLowerCase() : k, ...mods); did = `Pressed ${combo}.`;
    } else if (cmd === 'fill' || cmd === 'choose') {
      const r = await page.eval(`
        const q = ${JSON.stringify(String(args[0] || '').toLowerCase())};
        const labels = [...document.querySelectorAll('label')].filter((l) => !l.closest('[hidden]'));
        const l = labels.find((l) => (l.firstChild && l.firstChild.textContent || '').trim().toLowerCase().startsWith(q)) || labels.find((l) => l.textContent.trim().toLowerCase().includes(q));
        const ctl = l && l.querySelector('input, textarea, select'); if (!ctl) return 'no field';
        if (${cmd === 'choose'}) {
          if (ctl.tagName !== 'SELECT') return 'not a list';
          const o = [...ctl.options].find((o) => o.text.toLowerCase().startsWith(${JSON.stringify(String(args[1] || '').toLowerCase())}));
          if (!o) return 'no option; options are: ' + [...ctl.options].map((o) => o.text).join(' / ');
          ctl.value = o.value; ctl.dispatchEvent(new Event('change', { bubbles: true })); return 'ok ' + o.text;
        }
        if (ctl.type === 'date') {
          const v = ${JSON.stringify(String(args[1] || ''))};
          if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(v)) return 'dates are written as YYYY-MM-DD, for example 2026-12-05';
          ctl.focus(); ctl.value = v; ctl.dispatchEvent(new Event('input', { bubbles: true })); ctl.dispatchEvent(new Event('change', { bubbles: true })); return 'ok date';
        }
        ctl.focus(); if (ctl.select) ctl.select(); return 'ok';`);
      if (r !== 'ok' && !String(r).startsWith('ok ')) throw new Error(`Could not ${cmd} "${args[0]}": ${r}`);
      if (cmd === 'fill') { if (r !== 'ok date') await page.send('Input.insertText', { text: args[1] || '' }); did = `Filled "${args[0]}" with "${args[1]}".`; }
      else did = `Chose ${r.slice(3)} for "${args[0]}".`;
    } else if (cmd === 'drag') {
      if (phone) throw new Error('Cards cannot be dragged on a phone or tablet in this app.');
      const a = await center(page, args[0] || '', 'card'); if (!a) throw new Error(`No card matches "${args[0]}".`);
      const b0 = await page.eval(`${FIND} const el = __find(${JSON.stringify(args[1] || '')}, 'card'); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, top: b.top, h: b.height };`);
      if (!b0) throw new Error(`No card matches "${args[1]}".`);
      const how = (args[2] || 'into').toLowerCase();
      const ty = how === 'above' ? b0.top + 3 : how === 'below' ? b0.top + b0.h - 3 : b0.top + b0.h / 2;
      await mouseAt(page, a.x, a.y, 'mouseMoved'); await mouseAt(page, a.x, a.y, 'mousePressed', { clickCount: 1 });
      for (let i = 1; i <= 12; i++) await mouseAt(page, a.x + (b0.x - a.x) * i / 12, a.y + (ty - a.y) * i / 12, 'mouseMoved', { buttons: 1 });
      await sleep(80); await mouseAt(page, b0.x, ty, 'mouseReleased', { clickCount: 1 });
      did = `Dragged ${a.what} ${how} "${args[1]}".`;
    } else if (cmd === 'scroll') {
      await page.eval(`const c = document.getElementById('canvas'); c.scrollBy(${+args[0] || 0}, ${+args[1] || 0});`);
      did = `Scrolled the canvas by ${+args[0] || 0}, ${+args[1] || 0}.`;
    } else if (cmd === 'data') {
      const trees = await page.eval(`return await new Promise((res, rej) => { const r = indexedDB.open('thinking-trees', 1);
        r.onsuccess = () => { const db = r.result; const q = db.transaction('trees').objectStore('trees').getAll(); q.onsuccess = () => { db.close(); res(q.result); }; };
        r.onerror = () => rej(r.error); });`);
      const out = { who, saved_at: new Date().toISOString(), backup_at: await page.eval(`try { return +localStorage.getItem('dtree-backup-at') || null; } catch (e) { return null; }`), trees };
      if (args[0]) { mkdirSync(dirname(args[0]), { recursive: true }); writeFileSync(args[0], JSON.stringify(out, null, 2)); }
      for (const t of trees) {
        const kinds = {}, sts = {}; t.nodes.forEach((n) => { kinds[n.kind] = (kinds[n.kind] || 0) + 1; sts[n.status] = (sts[n.status] || 0) + 1; });
        console.log(`"${t.title}": ${t.nodes.length} cards, ${t.links.length} links, kinds ${JSON.stringify(kinds)}, statuses ${JSON.stringify(sts)}, ${t.nodes.filter((n) => n.decision || n.reason || n.outcome).length} with written text`);
      }
      if (args[0]) console.log('Saved to ' + args[0]);
      ws.close(); return;
    } else throw new Error(`Unknown command "${cmd}".`);
  } catch (e) {
    console.log('Could not do that: ' + e.message);
  }
  await settle(page);
  if (did) console.log(did);
  const errs = page.errors.filter((e) => !/Failed to load resource/.test(e));
  if (errs.length) console.log('PAGE ERROR: ' + errs.join(' | '));
  console.log(await page.eval(`return ${SUMMARY};`));
  console.log('Screenshot: ' + await shot(page, st, cmd + '-' + (args[0] || '')));
  ws.close();
}
main().catch((e) => { console.log('Driver problem: ' + e.message); process.exit(1); });
