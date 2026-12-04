// A very small Chrome driver over the DevTools protocol, so the smoke tests need
// no packages: Node's built-in WebSocket talks to a headless Chrome or Chromium.
// Set CHROME_PATH to point at a browser if it is not in a usual place.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findChrome() {
  const list = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  return list.find((p) => p && existsSync(p)) || null;
}

export class Connection {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Set();
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej, method } = this.pending.get(m.id); this.pending.delete(m.id);
        if (m.error) rej(new Error(`${method}: ${m.error.message}`)); else res(m.result);
      } else for (const f of this.listeners) f(m);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((res, rej) => this.pending.set(id, { res, rej, method }));
  }
}

const KEYS = {
  Enter: [13, '\r'], Tab: [9], Escape: [27], Delete: [46], Backspace: [8], F2: [113],
  ArrowUp: [38], ArrowDown: [40], ArrowLeft: [37], ArrowRight: [39],
};
const MOD = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

export class Page {
  constructor(conn, sessionId) {
    this.conn = conn; this.sid = sessionId; this.errors = []; this.onLoad = null;
    conn.listeners.add((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') {
        const d = m.params.exceptionDetails;
        this.errors.push((d.exception && d.exception.description) || d.text);
      } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        this.errors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
      } else if (m.method === 'Page.loadEventFired' && this.onLoad) {
        const f = this.onLoad; this.onLoad = null; f();
      }
    });
  }
  send(method, params) { return this.conn.send(method, params, this.sid); }
  async goto(url) { const done = new Promise((r) => (this.onLoad = r)); await this.send('Page.navigate', { url }); await done; }
  async reload() { const done = new Promise((r) => (this.onLoad = r)); await this.send('Page.reload'); await done; }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error('In page: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    return r.result.value;
  }
  async waitFor(expression, what, ms = 4000) {
    const t0 = Date.now();
    for (;;) {
      if (await this.eval(`return !!(${expression});`)) return;
      if (Date.now() - t0 > ms) throw new Error('Timed out waiting for ' + (what || expression));
      await sleep(40);
    }
  }
  /** Presses a key like 'Enter', 'ArrowUp', 's' or '2', with optional modifiers. */
  async key(name, ...mods) {
    const modifiers = mods.reduce((a, m) => a | MOD[m], 0);
    let key = name, code = name, vk, text;
    if (KEYS[name]) { [vk, text] = KEYS[name]; }
    else {
      key = mods.includes('Shift') ? name.toUpperCase() : name;
      code = /\d/.test(name) ? 'Digit' + name : 'Key' + name.toUpperCase();
      vk = name.toUpperCase().charCodeAt(0);
      if (!(modifiers & (MOD.Alt | MOD.Control | MOD.Meta))) text = key;
    }
    const base = { key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, unmodifiedText: text, ...base });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  }
  async type(text) { await this.send('Input.insertText', { text }); }
  /** Real mouse click at the centre of the first element matching a CSS selector. */
  async click(selector) {
    const r = await this.eval(`const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({block:'nearest', inline:'nearest'}); const b = el.getBoundingClientRect(); return {x:b.left + b.width/2, y:b.top + b.height/2};`);
    if (!r) throw new Error('Nothing to click for ' + selector);
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: r.x, y: r.y, button: 'left', clickCount: 1 });
  }
}

export async function launch({ width = 1280, height = 800 } = {}) {
  const bin = findChrome();
  if (!bin) return null;
  const profile = mkdtempSync(join(tmpdir(), 'trailnote-test-'));
  const proc = spawn(bin, [
    '--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-gpu',
    '--disable-background-networking', '--disable-sync', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = '';
    const t = setTimeout(() => rej(new Error('Chrome did not start: ' + buf.slice(-400))), 15000);
    proc.stderr.on('data', (d) => {
      buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(t); res(m[1]); }
    });
    proc.on('exit', (c) => { clearTimeout(t); rej(new Error('Chrome exited with ' + c + ': ' + buf.slice(-400))); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('Could not connect to Chrome')); });
  const conn = new Connection(ws);
  const { targetId } = await conn.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await conn.send('Target.attachToTarget', { targetId, flatten: true });
  const page = new Page(conn, sessionId);
  await page.send('Page.enable'); await page.send('Runtime.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: ['*fonts.googleapis.com*', '*fonts.gstatic.com*'] });
  return {
    page,
    async close() {
      try { ws.close(); } catch {}
      proc.kill();
      await new Promise((r) => { if (proc.exitCode !== null) r(); else proc.on('exit', r); setTimeout(r, 3000); });
      try { rmSync(profile, { recursive: true, force: true }); } catch {}
    },
  };
}
