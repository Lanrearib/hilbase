#!/usr/bin/env node
// Lets apps that start connectors as local programs (the Claude desktop app's chat)
// reach a Hilbase server. It speaks MCP over stdin/stdout, one JSON message per line,
// and forwards tool calls to the server's /mcp endpoint with a connection key.
//
//   TRAILNOTE_URL   default http://localhost:8787
//   TRAILNOTE_KEY   a connection key from the account menu (tn_...)
//
// It answers "initialize" and "tools/list" itself, so the app can load it even when the
// server is not running; tool calls then explain that Hilbase needs starting.
//
// The chat is one Claude session. Before its first tool call the bridge starts a session on the
// server (an "initialize" of its own, saying which tool list this bridge loaded) and sends the
// Mcp-Session-Id it gets back on every later request, so stamps and positions belong to this chat.
import { createInterface } from 'node:readline';
import { TOOLS, TOOLS_VERSION, INSTRUCTIONS, PROMPTS, getPrompt } from './tools.mjs';

const base = (process.env.TRAILNOTE_URL || 'http://localhost:8787').replace(/\/+$/, '');
const key = process.env.TRAILNOTE_KEY || '';
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
let sessionId = null;
const headers = () => ({ 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, 'X-Trailnote-Tools': TOOLS_VERSION, ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}) });
const keep = (res) => { const s = res.headers.get('mcp-session-id'); if (s) sessionId = s; };
/** Starts this chat's session on the server once. If the server is off, the tool call itself says so. */
async function startSession() {
  if (sessionId) return;
  try {
    const res = await fetch(base + '/mcp', { method: 'POST', headers: headers(), body: JSON.stringify({ jsonrpc: '2.0', id: 'bridge-init', method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'trailnote-bridge', version: '1.0.0' } } }) });
    if (res.ok) keep(res);
    await res.arrayBuffer().catch(() => {});
  } catch { /* the tool call below reports it */ }
}
const toolText = (id, text, isError) => out({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: !!isError } });

async function handle(msg) {
  if (!msg || typeof msg.method !== 'string') return;
  if (msg.id === undefined) return;   // notifications need no reply
  const reply = (result) => out({ jsonrpc: '2.0', id: msg.id, result });
  if (msg.method === 'initialize') return reply({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26', capabilities: { tools: {}, prompts: {} }, serverInfo: { name: 'hilbase', version: '1.0.0' }, instructions: INSTRUCTIONS });
  if (msg.method === 'ping') return reply({});
  if (msg.method === 'tools/list') return reply({ tools: TOOLS });
  // the ready-made prompts need no server, so they work even when Hilbase is off
  if (msg.method === 'prompts/list') return reply({ prompts: PROMPTS });
  if (msg.method === 'prompts/get') { const p = msg.params || {}, got = getPrompt(p.name, p.arguments || {}); return got ? reply(got) : out({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'No prompt named ' + String(p.name || '').slice(0, 60) + '.' } }); }
  if (msg.method !== 'tools/call') return out({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
  if (!key) return toolText(msg.id, 'Hilbase has no connection key set for this app. Create one in Hilbase\'s account menu and put it in TRAILNOTE_KEY.', true);
  await startSession();
  let res;
  try { res = await fetch(base + '/mcp', { method: 'POST', headers: headers(), body: JSON.stringify(msg) }); }
  catch { return toolText(msg.id, `Hilbase is not running at ${base}. Start it (npm start in the Hilbase folder) and try again.`, true); }
  keep(res);
  if (res.status === 401) return toolText(msg.id, 'Hilbase refused the connection key. It may have been removed; create a new one in the account menu.', true);
  const body = await res.json().catch(() => null);
  if (!body) return toolText(msg.id, 'Hilbase gave an answer that could not be read.', true);
  out(body);
}

const lines = createInterface({ input: process.stdin });
let pending = Promise.resolve();
lines.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  pending = pending.then(() => handle(msg)).catch((e) => { process.stderr.write('trailnote bridge: ' + e.message + '\n'); });   // in order, one at a time
});
lines.on('close', () => pending.then(() => process.exit(0)));
