// Tests for the hosted Hilbase: accounts, the trees API, the Claude connection,
// and one browser run of the whole loop. Each run uses a throwaway database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from '../scripts/build.mjs';
import { startServer } from '../server/server.mjs';
import { derivedEvents } from '../server/trail.mjs';
import { setAnalyticsSink, analyticsSnippet } from '../server/analytics.mjs';
import { LIMITS } from '../server/db.mjs';
import { setEmailSink } from '../server/email.mjs';
import { launch, findChrome } from './cdp.mjs';

let srv, dir;
const jar = () => ({ cookie: '' });
async function call(who, method, path, body, headers = {}) {
  const r = await fetch(srv.url + path, { method, redirect: 'manual', headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(who && who.cookie ? { Cookie: who.cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  const set = r.headers.get('set-cookie'); if (who && set) who.cookie = set.split(';')[0];
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
  await Promise.all(confirming.splice(0));   // a sign-up's confirmation link is followed before the test goes on
  return { status: r.status, json, text, headers: r.headers };
}
// Test accounts confirm their email at once: the welcome email's link is followed as it is sent. A test that
// wants to look at the emails, or keep an account unconfirmed, installs its own sink and puts this one back after.
const confirming = [];
const autoConfirm = (m) => { const t = /\/verify\?token=([\w-]+)/.exec(m.text || ''); if (t) confirming.push(fetch(srv.url + '/verify?token=' + t[1], { redirect: 'manual' })); };
let rpcId = 0;
async function mcp(key, method, params, headers = {}) {
  const r = await call(null, 'POST', '/mcp', { jsonrpc: '2.0', id: ++rpcId, method, params }, { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...headers });
  return { status: r.status, headers: r.headers, ...(r.json || {}) };
}
// sid: the Mcp-Session-Id of a Claude session, from session() below; leave it out to call as an older client would
const tool = async (key, name, args, sid) => { const r = await mcp(key, 'tools/call', { name, arguments: args }, sid ? { 'Mcp-Session-Id': sid } : {}); return { text: r.result.content[0].text, isError: !!r.result.isError }; };
/** Starts a Claude session on a key and, given a name, introduces it. Returns its session id. */
async function session(key, name, headers = {}) {
  const r = await mcp(key, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } }, headers);
  const sid = r.headers.get('mcp-session-id'); assert.ok(sid, 'initialize issues a session id');
  if (name) assert.match((await tool(key, 'introduce', { name }, sid)).text, /now recorded as/);
  return sid;
}
/** Joins through an invite link the way a browser does: the link shows a Join page, and Join posts back. */
const joinLink = (who, token) => call(who, 'POST', '/join/' + token, null, { Origin: srv.url });
/** Accepts every trail shared with this person by email that waits for them (sharing by email now needs an Accept). */
async function acceptShares(who) { for (const p of (await call(who, 'GET', '/api/trees')).json.pending || []) await call(who, 'POST', '/api/shares/' + p.id + '/accept', {}, { Origin: srv.url }); }
const tree = (id, title, nodes = []) => ({ id, title, here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], nodes, links: [] });
const card = (id, title, parent = null) => ({ id, parent, kind: 'idea', status: 'open', title, decision: '', reason: '', outcome: '' });

before(async () => {
  build();
  dir = mkdtempSync(join(tmpdir(), 'trailnote-srv-'));
  srv = await startServer({ port: 0, dbFile: join(dir, 'test.db'), quiet: true, authLimit: 1000 });
  setEmailSink(autoConfirm);
});
after(async () => { await srv.close(); rmSync(dir, { recursive: true, force: true }); });

test('pages are served; the app itself needs an account', async () => {
  for (const [path, marker] of [['/', 'Keep the reasons'], ['/signin', 'Sign in'], ['/signup', 'Sign in'], ['/privacy', 'Privacy']]) {
    const r = await call(null, 'GET', path); assert.equal(r.status, 200, path); assert.ok(r.text.includes(marker), path + ' content');
  }
  assert.equal((await call(null, 'GET', '/app')).status, 302);
  assert.ok(!(await call(null, 'GET', '/')).text.includes('without an account'), 'the landing page no longer offers it');
  assert.equal((await call(null, 'GET', '/nope')).status, 404);
  // a shared link shows a title and a picture: the picture's address is absolute, and it is served
  const home = (await call(null, 'GET', '/')).text;
  assert.match(home, /<meta property="og:image" content="https?:\/\/[^"]+\/og\.png">/);
  assert.ok(!home.includes('<!--og-->') && home.includes('rel="icon"'), 'preview tags and icon are in place');
  // site files answer byte ranges (Safari needs them for any video served this way)
  const part = await fetch(srv.url + '/og.png', { headers: { Range: 'bytes=0-99' } });
  assert.equal(part.status, 206); assert.equal(part.headers.get('content-type'), 'image/png');
  assert.match(part.headers.get('content-range'), /^bytes 0-99\/\d+$/); assert.equal((await part.arrayBuffer()).byteLength, 100);
  assert.equal((await fetch(srv.url + '/og.png', { headers: { Range: 'bytes=99999999-' } })).status, 416);
  for (const img of ['/og.png', '/apple-touch-icon.png']) {
    const r = await call(null, 'GET', img); assert.equal(r.status, 200, img); assert.equal(r.headers.get('content-type'), 'image/png', img);
  }
  // the Claude Code capture hooks: the script the app tells people to save is served as a script, to anyone
  const hook = await fetch(srv.url + '/hooks/hilbase.mjs');
  assert.equal(hook.status, 200); assert.match(hook.headers.get('content-type'), /^text\/javascript/);
  assert.match(await hook.text(), /Hilbase capture hooks for Claude Code/);
  assert.deepEqual((await call(null, 'GET', '/api/me')).json, { user: null, hosted: true, live: true });
});

test('sign-up validates, signs in, and refuses a second account on the same email', async () => {
  const a = jar();
  assert.equal((await call(a, 'POST', '/api/signup', { email: 'not-an-email', password: 'long enough password' })).status, 400);
  assert.equal((await call(a, 'POST', '/api/signup', { email: 'ada@example.com', password: 'short' })).status, 400);
  const ok = await call(a, 'POST', '/api/signup', { email: 'Ada@Example.com', password: 'correct horse battery' });
  assert.equal(ok.status, 200); assert.match(ok.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal((await call(a, 'GET', '/api/me')).json.user.email, 'ada@example.com');
  assert.equal((await call(jar(), 'POST', '/api/signup', { email: 'ada@example.com', password: 'another long password' })).status, 409);
});

test('sign-in checks the password, and sign-out ends the session', async () => {
  const a = jar();
  assert.equal((await call(a, 'POST', '/api/signin', { email: 'ada@example.com', password: 'wrong password!!' })).status, 401);
  assert.equal((await call(a, 'POST', '/api/signin', { email: 'nobody@example.com', password: 'whatever it is' })).status, 401);
  assert.equal((await call(a, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' })).status, 200);
  const old = a.cookie;
  await call(a, 'POST', '/api/signout', {});
  assert.equal((await call({ cookie: old }, 'GET', '/api/trees')).status, 401, 'the old cookie no longer works');
});

test('trees need a session, validate their contents, and are private to their owner', async () => {
  const ada = jar(), bob = jar();
  await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  await call(bob, 'POST', '/api/signup', { email: 'bob@example.com', password: 'bob has a long password' });
  assert.equal((await call(null, 'GET', '/api/trees')).status, 401);
  assert.equal((await call(ada, 'PUT', '/api/trees/t1', { doc: tree('other-id', 'Mismatch'), baseRev: 0 })).status, 400);
  assert.equal((await call(ada, 'PUT', '/api/trees/t1', { doc: tree('t1', 'Bad', [{ ...card('n1', 'x'), kind: 'nonsense' }]), baseRev: 0 })).status, 400);
  const put = await call(ada, 'PUT', '/api/trees/t1', { doc: tree('t1', 'Flat or house share', [card('n1', 'Give notice?')]), baseRev: 0 });
  assert.equal(put.status, 200); assert.equal(put.json.rev, 1);
  assert.equal((await call(ada, 'GET', '/api/trees')).json.trees.length, 1);
  assert.equal((await call(bob, 'GET', '/api/trees')).json.trees.length, 0);
  assert.equal((await call(bob, 'GET', '/api/trees/t1')).status, 404);
  assert.equal((await call(bob, 'DELETE', '/api/trees/t1')).status, 404);
  assert.equal((await call(ada, 'GET', '/api/trees/t1')).json.tree.nodes[0].title, 'Give notice?');
});

test('a save from a stale copy is refused and returns the newer tree', async () => {
  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const next = await call(ada, 'PUT', '/api/trees/t1', { doc: tree('t1', 'Flat or house share', [card('n1', 'Give notice?'), card('n2', 'Stay put', 'n1')]), baseRev: 1 });
  assert.equal(next.json.rev, 2);
  const stale = await call(ada, 'PUT', '/api/trees/t1', { doc: tree('t1', 'Overwrite attempt'), baseRev: 1 });
  assert.equal(stale.status, 409); assert.equal(stale.json.tree.rev, 2); assert.equal(stale.json.tree.nodes.length, 2);
});

test('writes from another site are refused', async () => {
  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  assert.equal((await call(ada, 'DELETE', '/api/trees/t1', null, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(ada, 'GET', '/api/trees/t1')).status, 200);
});

let key;
test('a connection key is shown once, and the Claude connection refuses anything without one', async () => {
  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const made = await call(ada, 'POST', '/api/tokens', { name: 'Claude' });
  key = made.json.token.secret; assert.match(key, /^tn_/);
  const listed = (await call(ada, 'GET', '/api/tokens')).json.tokens;
  assert.equal(listed.length, 1); assert.equal(listed[0].secret, undefined, 'the key itself is never listed');
  assert.equal((await mcp(null, 'tools/list')).status, 401);
  assert.equal((await mcp('tn_wrong', 'tools/list')).status, 401);
  assert.equal((await call(null, 'GET', '/mcp')).status, 405);
});

test('Claude can read, add to, and drop options on a trail, keeping the reason', async () => {
  const init = await mcp(key, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(init.result.serverInfo.name, 'hilbase'); assert.match(init.result.instructions, /Logged on Hilbase/); assert.match(init.result.instructions, /send_feedback/);
  assert.equal((await call(null, 'POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { Authorization: 'Bearer ' + key })).status, 202);
  const names = (await mcp(key, 'tools/list')).result.tools.map((t) => t.name);
  for (const n of ['list_trails', 'show_trail', 'create_trail', 'add_card', 'add_cards', 'move_card', 'update_card', 'drop_option', 'settle', 'record_event', 'link_cards', 'set_here']) assert.ok(names.includes(n), n);

  assert.match((await tool(key, 'list_trails', {})).text, /Flat or house share/);
  assert.match((await tool(key, 'add_card', { trail: 'flat', title: 'House share again', parent: 'Give notice', note: 'Fallowfield, cheaper' })).text, /Added idea "House share again"/);
  const dropped = await tool(key, 'drop_option', { trail: 'flat', card: 'House share', reason: 'Not going back to a shared kitchen', replaced_by: 'Stay put' });
  assert.equal(dropped.isError, false);
  await tool(key, 'record_event', { trail: 'flat', title: 'Recruiter messaged', details: '34k at a bigger agency', turning_point: true, under: 'Stay put' });
  await tool(key, 'link_cards', { trail: 'flat', from: 'Recruiter messaged', to: 'Give notice', note: 'A rise makes the rent workable' });
  await tool(key, 'set_here', { trail: 'flat', card: 'Recruiter messaged' });
  await tool(key, 'settle', { trail: 'flat', card: 'Stay put', outcome: 'Staying if the job comes through' });

  const out = (await tool(key, 'show_trail', { trail: 'flat', detail: 'full' })).text;
  assert.match(out, /House share again \[idea, Dropped, replaced by "Stay put"\]/);
  assert.match(out, /outcome: \d{4}-\d{2}-\d{2}: Dropped\. Not going back to a shared kitchen/);
  assert.match(out, /Recruiter messaged \[event, Turning point, \d{4}-\d{2}-\d{2}, YOU ARE HERE\]/);
  assert.match(out, /link: "Recruiter messaged" -> "Give notice\?" \(A rise makes the rent workable\)/);

  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const saved = (await call(ada, 'GET', '/api/trees/t1')).json.tree;
  assert.equal(saved.nodes.length, 4); assert.equal(saved.nodes.find((n) => n.title === 'House share again').status, 'ended');
});

test('Claude gets a useful message instead of a guess when something is unclear', async () => {
  assert.match((await tool(key, 'show_trail', { trail: 'no such trail', detail: 'full' })).text, /No trail matches/);
  const vague = await tool(key, 'drop_option', { trail: 'flat', card: 'Stay put' });
  assert.equal(vague.isError, true); assert.match(vague.text, /Say why it was dropped/);
  await tool(key, 'add_card', { trail: 'flat', title: 'Stay put for a year' });
  assert.match((await tool(key, 'settle', { trail: 'flat', card: 'stay put' })).text, /Settled "Stay put"/, 'an exact title wins over a longer one');
  assert.match((await tool(key, 'update_card', { trail: 'flat', card: 'st', status: 'open' })).text, /matches \d+ cards/);
  const made = await tool(key, 'create_trail', { title: 'Second sewing machine', question: 'Buy a second machine?' });
  assert.match(made.text, /Started the trail "Second sewing machine"/);
  assert.match((await tool(key, 'show_trail', { trail: 'sewing', detail: 'full' })).text, /Buy a second machine\? \[question, Open\]/);
});

test('the short view keeps shape, ids, where you are and why options were dropped, in far less text', async () => {
  await tool(key, 'create_trail', { title: 'Short view', question: 'Which supplier?' });
  await tool(key, 'add_cards', { trail: 'Short view', cards: [
    { title: 'Supplier A', note: 'Cheapest. ' + 'Long detail about pricing tiers and delivery windows. '.repeat(8) },
    { title: 'Supplier B', note: 'Reliable but slower.' },
    { title: 'Ask A for references', parent: 'Supplier A', kind: 'task' },
    { title: 'Visit B in person', parent: 'Supplier B', kind: 'task' },
  ] });
  await tool(key, 'drop_option', { trail: 'Short view', card: 'Supplier A', reason: 'Two late deliveries in October' });
  await tool(key, 'settle', { trail: 'Short view', card: 'Supplier B', outcome: 'Signed a 3-month trial' });
  await tool(key, 'set_here', { trail: 'Short view', card: 'Visit B' });
  const short = (await tool(key, 'show_trail', { trail: 'Short view' })).text, full = (await tool(key, 'show_trail', { trail: 'Short view', detail: 'full' })).text;
  assert.match(short, /4 open|3 open/); assert.match(short, /1 dropped/);
  assert.match(short, /You are here: Which supplier\? > Supplier B > Visit B in person/);
  assert.match(short, /- Dropped: Supplier A \(n\w+\): Two late deliveries in October \(1 more under it\)/);
  assert.ok(!short.includes('Ask A for references'), 'cards under a dropped option are counted, not listed');
  assert.match(short, /- Supplier B \[idea, Settled\] \(n\w+\)\n\s+note: Reliable but slower\.\n\s+outcome: Signed a 3-month trial/);
  assert.match(short, /Visit B in person \[task, Open, YOU ARE HERE\]/);
  assert.match(short, /Ask for detail "full"/);
  assert.ok(full.includes('Ask A for references') && full.includes('pricing tiers and delivery windows. Long detail'), 'the full view still has everything');
  assert.ok(short.length < full.length * 0.75, `short is ${short.length} chars, full is ${full.length}`);
});

test('every card records who added or changed it, by hand or through Claude, and the client cannot fake it', async () => {
  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const forged = { ...card('h1', 'Typed by hand'), meta: { added: { by: 'someone@else.com', via: 'claude', at: 1 } } };
  const put = await call(ada, 'PUT', '/api/trees/who', { doc: tree('who', 'Who did what', [forged]), baseRev: 0 });
  assert.equal(put.json.meta.h1.added.via, 'hand'); assert.equal(put.json.meta.h1.added.by, 'ada', 'the stamp comes from the session, not the request, and holds a display name, never an email');
  await tool(key, 'add_card', { trail: 'Who did what', title: 'Added by Claude', parent: 'Typed by hand' });
  await tool(key, 'update_card', { trail: 'Who did what', card: 'Typed by hand', note: 'Claude edited this' });
  let t = (await call(ada, 'GET', '/api/trees/who')).json.tree;
  const hand = t.nodes.find((n) => n.id === 'h1'), cl = t.nodes.find((n) => n.title === 'Added by Claude');
  assert.deepEqual([hand.meta.added.via, hand.meta.changed.via, hand.meta.changed.key], ['hand', 'claude', 'Claude']);
  assert.deepEqual([cl.meta.added.via, cl.meta.added.key, cl.meta.added.by, cl.meta.changed], ['claude', 'Claude', 'ada', undefined]);
  // a hand save that sends no stamps and changes only one card keeps every other stamp and marks just that card
  const next = { ...t, nodes: t.nodes.map((n) => { const { meta, ...rest } = n; return rest.id === cl.id ? { ...rest, status: 'done' } : rest; }) };
  const again = await call(ada, 'PUT', '/api/trees/who', { doc: next, baseRev: t.rev });
  assert.deepEqual(Object.keys(again.json.meta), [cl.id], 'only the card that changed is stamped');
  t = (await call(ada, 'GET', '/api/trees/who')).json.tree;
  assert.equal(t.nodes.find((n) => n.id === cl.id).meta.changed.via, 'hand'); assert.equal(t.nodes.find((n) => n.id === cl.id).meta.added.via, 'claude', 'the original stamp survives');
  assert.equal(t.nodes.find((n) => n.id === 'h1').meta.changed.via, 'claude', 'untouched cards keep their stamps');
  const full = (await tool(key, 'show_trail', { trail: 'Who did what', detail: 'full' })).text;
  assert.match(full, /added: ada, by hand, \d{4}-\d{2}-\d{2}/); assert.match(full, /added: ada, through Claude \(Claude\), /);
  assert.ok(!full.includes('@'), 'no email addresses in what Claude reads');
  assert.ok(!(await tool(key, 'show_trail', { trail: 'Who did what' })).text.includes('added:'), 'the short view leaves stamps out');
});

test('Claude can get a trail as a diagram to draw in the conversation', async () => {
  const d = (await tool(key, 'trail_diagram', { trail: 'Short view' })).text;
  assert.match(d, /^```mermaid\nflowchart LR\n/);
  assert.match(d, /c0\["Which supplier\?<br\/><i>Question<\/i>"\]:::open/);
  assert.match(d, /\["Supplier A<br\/><i>Dropped<\/i>"\]:::dropped/);
  assert.match(d, /<b>You are here<\/b>"\]:::here/);
  assert.match(d, /c0 --> c1/); assert.match(d, /classDef dropped /);
  await tool(key, 'add_card', { trail: 'Short view', title: 'Odd "quotes" [brackets] <b>tags</b> | pipes' });
  const odd = (await tool(key, 'trail_diagram', { trail: 'Short view' })).text.split('\n').find((l) => l.includes('Odd'));
  assert.ok(!/"quotes"|\[brackets\]|<b>tags|\|/.test(odd.replace(/^\s*c\d+\["/, '').replace(/"\]:::\w+$/, '')), 'characters that would break the diagram are removed: ' + odd);
});

// ---------- sharing ----------
const signIn = async (email, password) => { const j = jar(); const r = await call(j, 'POST', '/api/signin', { email, password }); assert.equal(r.status, 200, 'sign in ' + email); return j; };
const ADA = ['ada@example.com', 'correct horse battery'];

test('a read-only link shows the trail to anyone, with a name and no email, until it is turned off', async () => {
  const ada = await signIn(...ADA);
  await call(ada, 'POST', '/api/name', { name: 'Ada L' });
  await call(ada, 'PUT', '/api/trees/sh1', { doc: tree('sh1', 'Shared plan', [card('s1', 'Which venue?')]), baseRev: 0 });
  assert.equal((await call(null, 'POST', '/api/trees/sh1/link', {})).status, 401, 'needs the owner');
  const made = await call(ada, 'POST', '/api/trees/sh1/link', {});
  const token = made.json.link; assert.match(token, /^[\w-]{20,}$/);
  assert.equal((await call(ada, 'POST', '/api/trees/sh1/link', {})).json.link, token, 'asking again gives the same link');
  assert.equal((await call(null, 'GET', '/s/' + token)).status, 200, 'the link opens the app');
  const pub = await call(null, 'GET', '/api/shared/' + token);
  assert.equal(pub.status, 200); assert.equal(pub.json.owner, 'Ada L'); assert.equal(pub.json.tree.nodes[0].title, 'Which venue?');
  assert.ok(!JSON.stringify(pub.json).includes('@'), 'nothing in a shared trail carries an email address');
  assert.equal((await call(null, 'PUT', '/api/trees/shared', { doc: { ...pub.json.tree }, baseRev: pub.json.tree.rev })).status, 401, 'a link cannot write');
  assert.equal((await call(null, 'GET', '/api/shared/' + 'x'.repeat(24))).status, 404);
  await call(ada, 'DELETE', '/api/trees/sh1/link');
  assert.equal((await call(null, 'GET', '/api/shared/' + token)).status, 404, 'turned off means gone');
  assert.equal((await call(ada, 'GET', '/api/trees/sh1/sharing')).json.link, null);
});

let dan, eve, danKey;
test('a trail can be shared with people by email, before or after they sign up, to edit or only to read', async () => {
  const ada = await signIn(...ADA);
  // Dan is invited before he has an account; Eve already has one
  eve = jar(); await call(eve, 'POST', '/api/signup', { email: 'eve@example.com', password: 'eve has a long password' });
  assert.equal((await call(ada, 'POST', '/api/trees/sh1/people', { email: 'ada@example.com' })).status, 400, 'not yourself');
  let st = (await call(ada, 'POST', '/api/trees/sh1/people', { email: 'Dan@Example.com', role: 'editor' })).json;
  st = (await call(ada, 'POST', '/api/trees/sh1/people', { email: 'eve@example.com', role: 'viewer' })).json;
  // nobody counts as joined until they accept, so sharing never reveals whether an address has an account
  assert.deepEqual(st.people.map((p) => [p.email, p.role, p.joined]), [['dan@example.com', 'editor', false], ['eve@example.com', 'viewer', false]]);
  dan = jar(); await call(dan, 'POST', '/api/signup', { email: 'dan@example.com', password: 'dan has a long password' });
  const waiting = (await call(dan, 'GET', '/api/trees')).json;
  assert.equal(waiting.trees.length, 0, 'nothing opens before he accepts');
  assert.deepEqual(waiting.pending.map((p) => [p.title, p.owner, p.role]), [['Shared plan', 'Ada L', 'editor']]);
  assert.equal((await call(dan, 'GET', '/api/trees/' + waiting.pending[0].id)).status, 404, 'not even by its id');
  await acceptShares(dan); await acceptShares(eve);
  const dTrees = (await call(dan, 'GET', '/api/trees')).json.trees;
  assert.equal(dTrees.length, 1); danKey = dTrees[0].id;
  assert.notEqual(danKey, 'sh1', 'he sees it under his own id for it');
  assert.deepEqual([dTrees[0].title, dTrees[0].shared.role, dTrees[0].shared.owner], ['Shared plan', 'editor', 'Ada L']);
  assert.equal((await call(dan, 'GET', '/api/trees/sh1')).status, 404, 'the owner\'s id means nothing to him');

  // Dan edits: it lands in Ada's tree, stamped with his name
  const d = dTrees[0], next = { ...d, nodes: [...d.nodes, card('d1', 'The church hall', 's1')] }; delete next.shared;
  const put = await call(dan, 'PUT', '/api/trees/' + danKey, { doc: next, baseRev: d.rev });
  assert.equal(put.status, 200); assert.equal(put.json.meta.d1.added.by, 'dan');
  const adaSees = (await call(ada, 'GET', '/api/trees/sh1')).json.tree;
  assert.equal(adaSees.nodes.length, 2); assert.deepEqual(adaSees.sharing, { people: 2, link: false });
  assert.equal((await call(ada, 'GET', '/api/trees')).json.trees.filter((t) => t.title === 'Shared plan').length, 1, 'no copy was made');

  // Eve can read and cannot write
  const e = (await call(eve, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Shared plan');
  assert.equal(e.shared.role, 'viewer'); assert.equal(e.nodes.length, 2);
  const eDoc = { ...e, title: 'Hijacked' }; delete eDoc.shared;
  assert.equal((await call(eve, 'PUT', '/api/trees/' + e.id, { doc: eDoc, baseRev: e.rev })).status, 403);
  // only the owner manages sharing
  assert.equal((await call(dan, 'POST', '/api/trees/' + danKey + '/people', { email: 'x@example.com' })).status, 403);
  assert.equal((await call(dan, 'POST', '/api/trees/' + danKey + '/link', {})).status, 403);
  // someone not invited sees nothing
  const bob = await signIn('bob@example.com', 'bob has a long password');
  assert.equal((await call(bob, 'GET', '/api/trees/' + danKey)).status, 404, 'another person cannot use Dan\'s id');
  assert.ok(!(await call(bob, 'GET', '/api/trees')).json.trees.some((t) => t.title === 'Shared plan'));
});

test('an invite link: whoever opens it signs in or up and joins, to edit or read; it can change role or be turned off', async () => {
  const ada = await signIn(...ADA);
  assert.equal((await call(ada, 'PUT', '/api/trees/inv1', { doc: tree('inv1', 'Team plan', [card('i1', 'What do we build?')]), baseRev: 0 })).status, 200);
  let st = (await call(ada, 'POST', '/api/trees/inv1/invite', { role: 'editor' })).json;
  assert.ok(st.invite && /^[\w-]{20,}$/.test(st.invite.token)); assert.equal(st.invite.role, 'editor');
  const token = st.invite.token;
  assert.equal((await call(ada, 'POST', '/api/trees/inv1/invite', { role: 'editor' })).json.invite.token, token, 'one link per trail');
  const info = (await call(null, 'GET', '/api/invite/' + token)).json;
  assert.deepEqual(info, { title: 'Team plan', owner: 'Ada L', role: 'editor' }, 'the sign-in page may say what it is, with no emails');

  // someone new: sent to sign up with the invite, then joins and lands on the trail
  const fay = jar();
  let r = await call(fay, 'GET', '/join/' + token);
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/signup?join=' + token);
  await call(fay, 'POST', '/api/signup', { email: 'fay@example.com', password: 'fay has a long password' });
  assert.equal((await call(fay, 'GET', '/signup?join=' + token)).headers.get('location'), '/join/' + token, 'already signed in: straight to joining');
  r = await call(fay, 'GET', '/join/' + token);
  assert.equal(r.status, 200, 'opening the link only asks'); assert.match(r.text, /Join “Team plan”\?/); assert.match(r.text, /method="post"/);
  assert.equal((await call(fay, 'GET', '/api/trees')).json.trees.filter((t) => t.title === 'Team plan').length, 0, 'nothing changed yet');
  assert.equal((await call(fay, 'POST', '/join/' + token, null, { Origin: 'https://evil.example' })).headers.get('location'), '/join/' + token, 'a post from another site does not join');
  r = await joinLink(fay, token);
  assert.equal(r.status, 302); const fKey = /^\/app\?open=([\w-]+)$/.exec(r.headers.get('location'))[1];
  const ft = (await call(fay, 'GET', '/api/trees')).json.trees.find((t) => t.id === fKey);
  assert.deepEqual([ft.title, ft.shared.role], ['Team plan', 'editor']);
  assert.equal((await joinLink(fay, token)).headers.get('location'), '/app?open=' + fKey, 'joining again changes nothing');
  assert.equal((await joinLink(ada, token)).headers.get('location'), '/app?open=inv1', 'the owner just opens it');

  // switched to read: the next person joins to read, and Fay keeps editing
  st = (await call(ada, 'POST', '/api/trees/inv1/invite', { role: 'viewer' })).json;
  assert.equal(st.invite.token, token); assert.equal(st.invite.role, 'viewer');
  const gus = jar(); await call(gus, 'POST', '/api/signup', { email: 'gus@example.com', password: 'gus has a long password' });
  await joinLink(gus, token);
  assert.equal((await call(gus, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Team plan').shared.role, 'viewer');
  assert.equal((await call(fay, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Team plan').shared.role, 'editor', 'a read link never takes editing away');
  assert.deepEqual((await call(ada, 'GET', '/api/trees/inv1/sharing')).json.people.map((p) => [p.email, p.role]), [['fay@example.com', 'editor'], ['gus@example.com', 'viewer']]);
  // back to edit: someone who joined to read is raised
  await call(ada, 'POST', '/api/trees/inv1/invite', { role: 'editor' }); await joinLink(gus, token);
  assert.equal((await call(gus, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Team plan').shared.role, 'editor');

  // only the owner manages it; turned off, it stops working
  assert.equal((await call(fay, 'POST', '/api/trees/' + fKey + '/invite', { role: 'editor' })).status, 403);
  st = (await call(ada, 'DELETE', '/api/trees/inv1/invite')).json; assert.equal(st.invite, null);
  r = await call(gus, 'GET', '/join/' + token); assert.equal(r.status, 404);
  assert.match(r.text, /This invite link no longer works/, 'a dead invite link gets a real page');
  assert.match(r.text, /--accent:/, 'built on the design system');
  assert.equal((await call(null, 'GET', '/api/invite/' + token)).status, 404);
  await call(ada, 'DELETE', '/api/trees/inv1');
});

test('history: every change is logged with who and how, members and read-only links can read it, and older trails show what their stamps say', async () => {
  const jo = jar(); await call(jo, 'POST', '/api/signup', { email: 'jo@example.com', password: 'jo has a long password' });
  await call(jo, 'POST', '/api/name', { name: 'Jo' });
  const jk = (await call(jo, 'POST', '/api/tokens', { name: 'Jo laptop' })).json.token.secret, jSid = await session(jk, 'Plan chat');
  // a trail made through Claude, then changed by hand
  await tool(jk, 'create_trail', { title: 'History plan', question: 'Which venue?' }, jSid);
  const id = (await call(jo, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'History plan').id;
  await tool(jk, 'add_cards', { trail: id, cards: [{ title: 'Town hall' }, { title: 'Pub' }] }, jSid);
  let t = (await call(jo, 'GET', '/api/trees/' + id)).json.tree;
  const pub = t.nodes.find((n) => n.title === 'Pub'), hall = t.nodes.find((n) => n.title === 'Town hall');
  t.nodes = t.nodes.filter((n) => n.id !== pub.id).map((n) => n.id === hall.id ? { ...n, status: 'done', title: 'The town hall' } : n);
  assert.equal((await call(jo, 'PUT', '/api/trees/' + id, { doc: t, baseRev: t.rev })).status, 200);
  await tool(jk, 'set_position', { trail: id, card: 'town hall', status: 'open', reason: 'Wait for the quote' }, jSid);

  const h = (await call(jo, 'GET', '/api/trees/' + id + '/history')).json;
  assert.equal(h.derived, false, 'logged from the start: nothing derived');
  const brief = h.events.map((e) => [e.type, e.title, e.via, e.agent || '', e.to || e.status || ''].join(' | '));
  assert.deepEqual(brief, [
    'added | Which venue? | claude | Plan chat | open',
    'added | Town hall | claude | Plan chat | open',
    'added | Pub | claude | Plan chat | open',
    'changed | The town hall | hand |  | done',
    'removed | Pub | hand |  | ',
    'view | The town hall | claude | Plan chat | open',
  ]);
  const ch = h.events[3];
  assert.deepEqual([ch.by, ch.from, ch.was, ch.what.sort()], ['Jo', 'open', 'Town hall', ['status', 'title']]);
  assert.ok(h.events.every((e, i) => !i || e.at >= h.events[i - 1].at), 'oldest first');
  assert.ok(!JSON.stringify(h).includes('@'), 'no emails');
  assert.equal(h.events[5].reason, 'Wait for the quote');

  // a trail saved before the log: its history is what its stamps, views and tombstones still say
  const old = { ...tree('h0', 'Old plan', [{ ...card('o1', 'Old card'), meta: { added: { by: 'Jo', uid: 'u1', via: 'hand', at: 1000 }, changed: { by: 'Al', uid: 'u2', via: 'claude', agent: 'Chat', at: 3000, what: ['status'], from: 'open' } }, status: 'ended', positions: { u2: { name: 'Al', status: 'open', reason: 'Not yet', at: 2000 } } }]), removed: [{ id: 'o2', title: 'Gone', parent: 'o1', at: 4000, by: 'Jo', via: 'hand' }] };
  assert.deepEqual(derivedEvents(old).map((e) => [e.type, e.by, e.at, e.to || e.status || '']), [['added', 'Jo', 1000, ''], ['view', 'Al', 2000, 'open'], ['changed', 'Al', 3000, 'ended'], ['removed', 'Jo', 4000, '']]);

  // a member reads it under their own id; a read-only link reads it; a stranger cannot
  await call(jo, 'POST', '/api/trees/' + id + '/people', { email: 'kim@example.com', role: 'viewer' });
  const kim = jar(); await call(kim, 'POST', '/api/signup', { email: 'kim@example.com', password: 'kim has a long password' });
  await acceptShares(kim);
  const kid = (await call(kim, 'GET', '/api/trees')).json.trees.find((x) => x.title === 'History plan').id;
  assert.equal((await call(kim, 'GET', '/api/trees/' + kid + '/history')).json.events.length, 6);
  const link = (await call(jo, 'POST', '/api/trees/' + id + '/link', {})).json.link;
  assert.equal((await call(null, 'GET', '/api/shared/' + link + '/history')).json.events.length, 6);
  const lou = jar(); await call(lou, 'POST', '/api/signup', { email: 'lou@example.com', password: 'lou has a long password' });
  assert.equal((await call(lou, 'GET', '/api/trees/' + id + '/history')).status, 404);
  // deleting the trail deletes its history
  await call(jo, 'DELETE', '/api/trees/' + id);
  assert.equal((await call(jo, 'GET', '/api/trees/' + id + '/history')).status, 404);
});

test('the app needs an account; feedback comes from the app and from Claude; only the people running the server can read it', async () => {
  assert.equal((await call(null, 'GET', '/app')).headers.get('location'), '/signin', 'signed out, the app sends you to sign in');
  const mo = jar(); await call(mo, 'POST', '/api/signup', { email: 'mo@example.com', password: 'mo has a long password' });
  assert.equal((await call(mo, 'GET', '/app')).status, 200);
  assert.equal((await call(null, 'POST', '/api/feedback', { text: 'hi' })).status, 401);
  assert.equal((await call(mo, 'POST', '/api/feedback', { text: '  ' })).status, 400);
  assert.equal((await call(mo, 'POST', '/api/feedback', { text: 'I could not find where to share', trail: 'Team plan' })).status, 200);
  const mk = (await call(mo, 'POST', '/api/tokens', { name: 'Mo laptop' })).json.token.secret, sid = await session(mk, 'Mo chat');
  const sent = await tool(mk, 'send_feedback', { text: 'They expected Enter to save the note, not add a card' }, sid);
  assert.match(sent.text, /Sent to the Hilbase team/);
  assert.equal((await call(mo, 'GET', '/admin/feedback')).status, 404, 'not for everyone');
  process.env.TRAILNOTE_ADMINS = 'boss@example.com, mo@example.com';
  try {
    const page = await call(mo, 'GET', '/admin/feedback');
    assert.equal(page.status, 200);
    assert.match(page.text, /They expected Enter to save the note.*through Claude \(Mo chat\)/s);
    assert.match(page.text, /I could not find where to share.*typed in the app · trail: Team plan/s);
    assert.ok(page.text.indexOf('They expected') < page.text.indexOf('I could not find'), 'newest first');
    // deleting an account keeps the feedback it sent, no longer linked to the person
    const zed = jar(); await call(zed, 'POST', '/api/signup', { email: 'zed@example.com', password: 'zed has a long password' });
    assert.equal((await call(zed, 'POST', '/api/feedback', { text: 'Zed wrote this before leaving' })).status, 200);
    assert.match((await call(mo, 'GET', '/admin/feedback')).text, /zed@example\.com/);
    assert.equal((await call(zed, 'DELETE', '/api/account', { password: 'zed has a long password' })).status, 200);
    const after = (await call(mo, 'GET', '/admin/feedback')).text;
    assert.match(after, /Zed wrote this before leaving/, 'the feedback stays');
    assert.doesNotMatch(after, /zed@example\.com/, 'but no longer says who sent it');
  } finally { delete process.env.TRAILNOTE_ADMINS; }
});

test('through Claude, a shared trail is listed as shared, edits land in the owner\'s tree, and read-only is respected', async () => {
  const dKey = (await call(dan, 'POST', '/api/tokens', { name: 'Dan\'s Claude' })).json.token.secret, eKey = (await call(eve, 'POST', '/api/tokens', { name: 'Eve\'s Claude' })).json.token.secret;
  assert.match((await tool(dKey, 'list_trails', {})).text, /"Shared plan" \(m_[\w-]+\): 2 cards, .*shared by Ada L \(you can edit\)/);
  assert.match((await tool(eKey, 'list_trails', {})).text, /shared by Ada L \(read only\)/);
  assert.match((await tool(key, 'list_trails', {})).text, /"Shared plan" \(sh1\).*shared with 2 people/);
  assert.match((await tool(dKey, 'add_card', { trail: 'Shared plan', title: 'The pub upstairs', parent: 'Which venue' })).text, /Added idea/);
  const blocked = await tool(eKey, 'add_card', { trail: 'Shared plan', title: 'Sneaky' });
  assert.equal(blocked.isError, true); assert.match(blocked.text, /read only/);
  const ada = await signIn(...ADA), t = (await call(ada, 'GET', '/api/trees/sh1')).json.tree;
  const pub = t.nodes.find((n) => n.title === 'The pub upstairs');
  assert.deepEqual([pub.meta.added.by, pub.meta.added.via, pub.meta.added.key], ['dan', 'claude', "Dan's Claude"]);
  // "mine" for Dan: his two cards in full, Ada's question only as the path to them
  const mine = (await tool(dKey, 'show_trail', { trail: 'Shared plan', by: 'me' })).text;
  assert.match(mine, /- Which venue\? \(s1, someone else's card\)\n\s+- The church hall \[idea, Open\]/); assert.match(mine, /The pub upstairs/);
  const adaMine = (await tool(key, 'show_trail', { trail: 'Shared plan', by: 'me' })).text;
  assert.match(adaMine, /- Which venue\? \[idea, Open\]/); assert.ok(!adaMine.includes('church hall') && !adaMine.includes('pub upstairs'), 'Ada\'s own view leaves out Dan\'s cards');
});

test('each person can hold their own position on a card, and nobody can write someone else\'s', async () => {
  const dKey = (await call(dan, 'POST', '/api/tokens', { name: 'Dan 2' })).json.token.secret, dSid = await session(dKey, 'Dan desk');
  const ada = await signIn(...ADA);
  const overturn = await tool(key, 'drop_option', { trail: 'Shared plan', card: 'church hall', reason: 'No parking' });
  assert.ok(overturn.isError, 'on a shared trail Claude does not drop a card someone else added');
  assert.match(overturn.text, /"The church hall" was added by dan.*set_position/);
  assert.match((await tool(key, 'settle', { trail: 'Shared plan', card: 'church hall' })).text, /was added by dan/, 'nor settle it');
  assert.match((await tool(key, 'update_card', { trail: 'Shared plan', card: 'church hall', status: 'dropped' })).text, /was added by dan/, 'nor change its status');
  assert.match((await tool(key, 'update_card', { trail: 'Shared plan', card: 'church hall', note: 'Seats 80' })).text, /Updated/, 'other edits are fine');
  assert.match((await tool(dKey, 'drop_option', { trail: 'Shared plan', card: 'church hall', reason: 'No parking' })).text, /Dropped "The church hall"/, 'Dan can drop his own card');
  const said = await tool(dKey, 'set_position', { trail: 'Shared plan', card: 'church hall', status: 'open', reason: 'Parking is free on Sundays' }, dSid);
  assert.match(said.text, /Recorded your position as "Dan desk".*keep open\. The card itself is still Dropped/);
  assert.match((await tool(dKey, 'set_position', { trail: 'Shared plan', card: 'church hall', status: 'open' }, dSid)).text, /Say why/);
  let t = (await call(ada, 'GET', '/api/trees/sh1')).json.tree, hall = t.nodes.find((n) => n.id === 'd1');
  assert.equal(hall.status, 'ended', 'the card keeps its own status'); 
  const danUid = Object.keys(hall.positions)[0];
  assert.match(danUid, /^u_[\w-]+~dan-desk$/, 'a Claude session\'s position is kept under the person and the session');
  assert.deepEqual([hall.positions[danUid].name, hall.positions[danUid].agent, hall.positions[danUid].status, hall.positions[danUid].reason], ['dan', 'Dan desk', 'open', 'Parking is free on Sundays']);
  assert.match((await tool(key, 'show_trail', { trail: 'Shared plan' })).text, /- Dropped: The church hall \(d1\): No parking\n\s+people differ: dan \(Dan desk\): Open \(Parking is free on Sundays\)/);
  assert.match((await tool(key, 'show_trail', { trail: 'Shared plan', detail: 'full' })).text, /positions: dan \(Dan desk\): Open \(Parking is free on Sundays\)/);

  // Ada saves by hand with Dan's position rewritten, and her own added: his is untouched, hers is kept
  const meUid = (await call(ada, 'GET', '/api/me')).json.user.id;
  const forged = { ...t, nodes: t.nodes.map((n) => n.id === 'd1' ? { ...n, positions: { [danUid]: { name: 'dan', status: 'ended', reason: 'I changed my mind' }, [meUid]: { name: 'Mallory', status: 'ended', reason: 'Still no parking on weekdays' } } } : n) };
  delete forged.sharing;
  assert.equal((await call(ada, 'PUT', '/api/trees/sh1', { doc: forged, baseRev: t.rev })).status, 200);
  hall = (await call(ada, 'GET', '/api/trees/sh1')).json.tree.nodes.find((n) => n.id === 'd1');
  assert.equal(hall.positions[danUid].reason, 'Parking is free on Sundays', 'Dan\'s position cannot be rewritten by Ada');
  assert.deepEqual([hall.positions[meUid].name, hall.positions[meUid].status], ['Ada L', 'ended'], 'her own is saved under her real name');
  await tool(dKey, 'set_position', { trail: 'Shared plan', card: 'church hall', clear: true }, dSid);
  hall = (await call(ada, 'GET', '/api/trees/sh1')).json.tree.nodes.find((n) => n.id === 'd1');
  assert.deepEqual(Object.keys(hall.positions), [meUid], 'clearing removes only your own');
});

test('on a shared trail: views show in changes_since, another person\'s id works, and each person has their own "You are here"', async () => {
  const dKey = (await call(dan, 'POST', '/api/tokens', { name: 'Dan 3' })).json.token.secret, dSid = await session(dKey, 'Dan planner');
  // a view set after a time shows in changes_since, with who and why, and the card is unchanged
  const since = new Date(Date.now() - 1000).toISOString();
  assert.match((await tool(dKey, 'set_position', { trail: 'Shared plan', card: 'pub upstairs', status: 'dropped', reason: 'Too loud for speeches' }, dSid)).text, /Recorded/);
  const ch = (await tool(key, 'changes_since', { trail: 'Shared plan', since })).text;
  assert.match(ch, /\d+ new views?\./);
  assert.match(ch, /\* dan \(Dan planner\) would drop it: The pub upstairs \(\w+\), because Too loud for speeches; the card is still Open/);

  // Dan's Claude can find the trail by Ada's id for it, and Ada's by Dan's
  assert.match((await tool(dKey, 'show_trail', { trail: 'sh1' })).text, new RegExp(`Trail: Shared plan \\(${danKey}\\)`), 'Ada\'s id works for Dan, and he is told his own');
  assert.match((await tool(key, 'show_trail', { trail: danKey })).text, /Trail: Shared plan \(sh1\)/, 'and Dan\'s works for Ada');
  const bob = await signIn('bob@example.com', 'bob has a long password'), bobKey = (await call(bob, 'POST', '/api/tokens', { name: 'Bob' })).json.token.secret;
  assert.match((await tool(bobKey, 'show_trail', { trail: 'sh1' })).text, /No trail matches/, 'but not for someone it is not shared with');

  // "You are here" belongs to each person
  await tool(key, 'set_here', { trail: 'Shared plan', card: 'Which venue' });
  await tool(dKey, 'set_here', { trail: 'Shared plan', card: 'pub upstairs' });
  assert.match((await tool(key, 'show_trail', { trail: 'Shared plan' })).text, /You are here: Which venue\?\n/, 'Dan moving his marker leaves Ada\'s');
  assert.match((await tool(dKey, 'show_trail', { trail: 'Shared plan' })).text, /You are here: Which venue\? > The pub upstairs/);
  const ada = await signIn(...ADA), at = (await call(ada, 'GET', '/api/trees/sh1')).json.tree, dt = (await call(dan, 'GET', '/api/trees/' + danKey)).json.tree;
  assert.equal(at.nodes.find((n) => n.id === at.here).title, 'Which venue?');
  assert.equal(dt.nodes.find((n) => n.id === dt.here).title, 'The pub upstairs');
  assert.ok(!('heres' in at) && !('heres' in dt), 'nobody is sent the others\' markers');
  // a hand save by Dan that clears his marker leaves Ada's alone, and cannot touch hers
  const put = await call(dan, 'PUT', '/api/trees/' + danKey, { doc: { ...dt, here: null }, baseRev: dt.rev });
  assert.equal(put.status, 200);
  assert.equal((await call(ada, 'GET', '/api/trees/sh1')).json.tree.here, at.here);
  assert.equal((await call(dan, 'GET', '/api/trees/' + danKey)).json.tree.here, null);
});

test('Claude sessions on one key get their own ids, names on their stamps, and positions of their own', async () => {
  const sam = jar(); await call(sam, 'POST', '/api/signup', { email: 'sam@example.com', password: 'sam has a long password' });
  const k = (await call(sam, 'POST', '/api/tokens', { name: 'Claude Code on this Mac' })).json.token.secret;
  await call(sam, 'PUT', '/api/trees/ss1', { doc: tree('ss1', 'Launch copy', [card('q1', 'Which headline?')]), baseRev: 0 });
  const copy = await session(k), plan = await session(k);
  assert.notEqual(copy, plan, 'two sessions on one key get different ids');
  assert.ok(Buffer.from(copy, 'base64url').length >= 16, 'at least 128 bits');

  // naming: trimmed, spaces collapsed, at most 40 characters; empty refused
  assert.match((await tool(k, 'introduce', { name: '  Copy   session ' }, copy)).text, /now recorded as "Copy session"/);
  assert.match((await tool(k, 'introduce', { name: '   ' }, plan)).text, /Give this session a name/);
  assert.match((await tool(k, 'introduce', { name: 'Planning session that has a very long name indeed' }, plan)).text, /now recorded as "Planning session that has a very long na"/);
  assert.match((await tool(k, 'introduce', { name: 'Plan session' }, plan)).text, /Renamed this session from "Planning session that has a very long na" to "Plan session"/);
  assert.match((await tool(k, 'introduce', { name: 'Old client' })).text, /did not send a session id/, 'no id: nothing to name');
  assert.match((await tool(k, 'introduce', { name: 'Lost' }, 'not-a-session-we-know')).text, /no longer knows this session/);

  // stamps carry the session's name; an unnamed or id-less client still works, without one
  await tool(k, 'add_card', { trail: 'Launch copy', title: 'Short and plain', parent: 'Which headline' }, copy);
  await tool(k, 'update_card', { trail: 'Launch copy', card: 'Which headline', note: 'Two options so far' }, plan);
  assert.match((await tool(k, 'add_card', { trail: 'Launch copy', title: 'From an old client' })).text, /Added idea/, 'a client with no session id still works');
  assert.match((await tool(k, 'add_card', { trail: 'Launch copy', title: 'From a lost session' }, 'not-a-session-we-know')).text, /Added idea/, 'an unknown id still works');
  let t = (await call(sam, 'GET', '/api/trees/ss1')).json.tree;
  const by = (title) => t.nodes.find((n) => n.title === title);
  assert.deepEqual([by('Short and plain').meta.added.agent, by('Short and plain').meta.added.via, by('Short and plain').meta.added.key], ['Copy session', 'claude', 'Claude Code on this Mac']);
  assert.equal(by('Which headline?').meta.changed.agent, 'Plan session'); assert.equal(by('Which headline?').meta.added.agent, undefined, 'a hand stamp never has one');
  assert.equal(by('From an old client').meta.added.agent, undefined); assert.equal(by('From a lost session').meta.added.agent, undefined);
  const full = (await tool(k, 'show_trail', { trail: 'Launch copy', detail: 'full' }, copy)).text;
  assert.match(full, /added: sam, Copy session through Claude \(Claude Code on this Mac\), \d{4}-\d{2}-\d{2}/);
  assert.match(full, /changed: sam, Plan session through Claude \(Claude Code on this Mac\), /);
  assert.match((await tool(k, 'show_trail', { trail: 'Launch copy' })).text, /Short and plain \[idea, Open, by Copy session\]/, 'the short view says which session added a card');

  // positions: one per session, on the same card; neither can touch the other's; an unnamed session is refused
  await tool(k, 'set_position', { trail: 'Launch copy', card: 'Short and plain', status: 'settled', reason: 'Reads well aloud' }, copy);
  await tool(k, 'set_position', { trail: 'Launch copy', card: 'Short and plain', status: 'dropped', reason: 'Too plain for the launch' }, plan);
  const unnamed = await session(k);
  for (const sid of [unnamed, undefined]) {
    const r = await tool(k, 'set_position', { trail: 'Launch copy', card: 'Short and plain', status: 'open', reason: 'Mine' }, sid);
    assert.equal(r.isError, true); assert.match(r.text, /Call introduce first/);
  }
  await tool(k, 'set_position', { trail: 'Launch copy', card: 'Short and plain', clear: true }, plan);
  await tool(k, 'set_position', { trail: 'Launch copy', card: 'Short and plain', status: 'dropped', reason: 'Too plain for the launch' }, plan);
  t = (await call(sam, 'GET', '/api/trees/ss1')).json.tree;
  const uid = (await call(sam, 'GET', '/api/me')).json.user.id, pos = by('Short and plain').positions;
  assert.deepEqual(Object.keys(pos).sort(), [`${uid}~copy-session`, `${uid}~plan-session`]);
  assert.deepEqual([pos[`${uid}~copy-session`].status, pos[`${uid}~copy-session`].agent, pos[`${uid}~plan-session`].status, pos[`${uid}~plan-session`].agent], ['done', 'Copy session', 'ended', 'Plan session'], 'clearing one session\'s position left the other\'s');
  assert.match((await tool(k, 'show_trail', { trail: 'Launch copy', detail: 'full' })).text, /positions: sam \(Copy session\): Settled \(Reads well aloud\); sam \(Plan session\): Dropped \(Too plain for the launch\)/);

  // a hand save can change only the person's own position, never a session's
  const forged = { ...t, nodes: t.nodes.map((n) => n.title === 'Short and plain' ? { ...n, positions: { [`${uid}~copy-session`]: { name: 'sam', agent: 'Copy session', status: 'ended', reason: 'Forged' }, [uid]: { name: 'sam', status: 'open', reason: 'Still deciding' } } } : n) };
  delete forged.sharing;
  assert.equal((await call(sam, 'PUT', '/api/trees/ss1', { doc: forged, baseRev: t.rev })).status, 200);
  const after = (await call(sam, 'GET', '/api/trees/ss1')).json.tree.nodes.find((n) => n.title === 'Short and plain').positions;
  assert.equal(after[`${uid}~copy-session`].reason, 'Reads well aloud', 'the session\'s position is untouched');
  assert.equal(after[`${uid}~plan-session`].reason, 'Too plain for the launch', 'and the one the save left out is kept');
  assert.deepEqual([after[uid].status, after[uid].agent], ['open', undefined], 'the person\'s own is saved, with no session name');

  // sessions unused for 14 days are forgotten, and then act as unnamed
  const { DatabaseSync } = await import('node:sqlite'), raw = new DatabaseSync(join(dir, 'test.db'));
  raw.exec(`UPDATE agent_sessions SET last_seen = last_seen - ${15 * 864e5}`); raw.close();
  assert.match((await tool(k, 'add_card', { trail: 'Launch copy', title: 'After two weeks' }, copy)).text, /Added idea/);
  assert.equal((await call(sam, 'GET', '/api/trees/ss1')).json.tree.nodes.find((n) => n.title === 'After two weeks').meta.added.agent, undefined);
});

test('a session started with an older tool list is told to restart, on every result, until it lists the tools again', async () => {
  const sam = await signIn('sam@example.com', 'sam has a long password');
  const k = (await call(sam, 'POST', '/api/tokens', { name: 'Old tools' })).json.token.secret;
  const NOTICE = 'This session has an older Hilbase tool list. Restart it to get the newest tools.';
  const current = await session(k), old = await session(k, null, { 'X-Trailnote-Tools': 'deadbeef0000' });
  assert.ok(!(await tool(k, 'list_trails', {}, current)).text.includes(NOTICE), 'not on a current session');
  assert.ok(!(await tool(k, 'list_trails', {})).text.includes(NOTICE), 'not without a session id');
  const r = await tool(k, 'list_trails', {}, old);
  assert.ok(r.text.endsWith('\n' + NOTICE), r.text);
  const err = await tool(k, 'show_trail', { trail: 'no such trail' }, old);
  assert.equal(err.isError, true); assert.ok(err.text.endsWith(NOTICE), 'errors carry it too');
  await mcp(k, 'tools/list', {}, { 'Mcp-Session-Id': old });
  assert.ok(!(await tool(k, 'list_trails', {}, old)).text.includes(NOTICE), 'gone once the session has the new list');
});

test('leaving, being removed, and deleting all cut access cleanly', async () => {
  const ada = await signIn(...ADA);
  assert.equal((await call(dan, 'DELETE', '/api/trees/' + danKey)).json.left, true, 'a member leaves; the trail is not deleted');
  assert.equal((await call(ada, 'GET', '/api/trees/sh1')).status, 200);
  assert.equal((await call(dan, 'GET', '/api/trees')).json.trees.length, 0);
  const st = (await call(ada, 'GET', '/api/trees/sh1/sharing')).json; assert.deepEqual(st.people.map((p) => p.email), ['eve@example.com']);
  const eId = (await call(eve, 'GET', '/api/trees')).json.trees[0].id;
  await call(ada, 'DELETE', '/api/trees/sh1/people/' + st.people[0].id);
  assert.equal((await call(eve, 'GET', '/api/trees/' + eId)).status, 404, 'removed means no access');
  await call(ada, 'POST', '/api/trees/sh1/people', { email: 'eve@example.com', role: 'editor' }); const link = (await call(ada, 'POST', '/api/trees/sh1/link', {})).json.link;
  await call(ada, 'DELETE', '/api/trees/sh1');
  assert.equal((await call(eve, 'GET', '/api/trees')).json.trees.length, 0, 'deleting the trail removes it for everyone');
  assert.equal((await call(null, 'GET', '/api/shared/' + link)).status, 404);
});

test('a long title is shortened at a word and its full text kept; nothing is cut silently', async () => {
  const long = 'How do we build a Bible app that people open more, stay with for years, and where they feel themselves growing?';
  const made = await tool(key, 'create_trail', { title: 'Long question', question: long });
  assert.match(made.text, /New cards go under it/);
  const out = (await tool(key, 'show_trail', { trail: 'Long question', detail: 'full' })).text;
  const first = out.split('\n')[1];
  assert.match(first, /^- How do we build .*… \[question, Open\]/); assert.ok(first.indexOf(' [question') - 2 <= 80, 'title fits on a card');
  assert.ok(!/wher…/.test(first), 'not cut mid-word');
  assert.ok(out.includes('note: ' + long), 'the full question is in the note');
  const short = (await tool(key, 'show_trail', { trail: 'Long question' })).text.split('\n');
  assert.ok(short.some((l) => l.startsWith('- ' + long + ' [question')), 'the short view shows the full question once');
  assert.ok(!short.some((l) => /^\s+note: How do we build/.test(l)), 'and does not repeat it as a note');
  assert.match((await tool(key, 'add_card', { trail: 'Long question', title: 'x'.repeat(30) + ' ' + 'y'.repeat(70) })).text, /shortened and the full text is in the note/);
});

test('cards go under the main question by default, several can be added at once, and a card can be moved', async () => {
  await tool(key, 'create_trail', { title: 'Bible app', question: 'Web app or native iOS?' });
  const many = await tool(key, 'add_cards', { trail: 'Bible app', cards: [
    { title: 'Web app', kind: 'idea', why: 'Fastest to test' },
    { title: 'Native iOS', kind: 'idea' },
    { title: 'Needs a developer account', parent: 'Native iOS', kind: 'finding' },
    { title: 'Guardrail: no guilt', kind: 'decision', status: 'settled', top_level: true },
  ] });
  assert.equal(many.text.split('\n').filter((l) => l.startsWith('Added')).length, 4);
  let out = (await tool(key, 'show_trail', { trail: 'Bible app', detail: 'full' })).text.split('\n');
  assert.match(out[1], /^- Web app or native iOS\?/);
  assert.match(out.find((l) => l.includes('Web app [')), /^  - Web app \[idea/, 'no parent means under the question');
  assert.match(out.find((l) => l.includes('Needs a developer')), /^    - Needs a developer account \[finding/, 'a parent added in the same call works');
  assert.match(out.find((l) => l.includes('Guardrail')), /^- Guardrail/, 'top_level is honoured');
  await tool(key, 'add_cards', { trail: 'Bible app', cards: [{ title: 'First version published', kind: 'event' }, { title: 'Launch planned', kind: 'event', status: 'open' }] });
  out = (await tool(key, 'show_trail', { trail: 'Bible app', detail: 'full' })).text.split('\n');
  assert.match(out.find((l) => l.includes('First version published')), /\[event, Settled\]/, 'an event has already happened, so it is settled unless told otherwise');
  assert.match(out.find((l) => l.includes('Launch planned')), /\[event, Open\]/, 'an explicit status wins');

  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const before = (await call(ada, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Bible app');
  const bad = await tool(key, 'add_cards', { trail: 'Bible app', cards: [{ title: 'Fine' }, { title: 'Broken', kind: 'nonsense' }] });
  assert.equal(bad.isError, true); assert.match(bad.text, /Card 2 \("Broken"\).*Nothing was added/);
  const after = (await call(ada, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Bible app');
  assert.equal(after.nodes.length, before.nodes.length, 'a failed batch adds nothing'); assert.equal(after.rev, before.rev + 0);

  assert.match((await tool(key, 'move_card', { trail: 'Bible app', card: 'Guardrail', under: 'Web app or native' })).text, /Moved "Guardrail: no guilt"/);
  out = (await tool(key, 'show_trail', { trail: 'Bible app', detail: 'full' })).text.split('\n');
  assert.match(out.find((l) => l.includes('Guardrail')), /^  - Guardrail/);
  const loop = await tool(key, 'move_card', { trail: 'Bible app', card: 'Native iOS', under: 'Needs a developer' });
  assert.equal(loop.isError, true); assert.match(loop.text, /cannot go under itself/);
});

test('changes_since lists cards added, changed and removed since a revision or a time, with who did each', async () => {
  const cara = jar(); await call(cara, 'POST', '/api/signup', { email: 'cara@since.example.com', password: 'cara has a long password' });
  const k = (await call(cara, 'POST', '/api/tokens', { name: 'Laptop' })).json.token.secret;
  assert.ok((await mcp(k, 'tools/list')).result.tools.some((t) => t.name === 'changes_since'));
  assert.match((await mcp(k, 'initialize', {})).result.instructions, /call changes_since before each big step and when resuming/);
  await tool(k, 'create_trail', { title: 'Launch script', question: 'Which script for the launch video?' });
  await tool(k, 'add_cards', { trail: 'Launch script', cards: [{ title: 'Script A' }, { title: 'Script B' }, { title: 'Shot list for B', parent: 'Script B', kind: 'task' }] });
  const id = (await call(cara, 'GET', '/api/trees')).json.trees.find((t) => t.title === 'Launch script').id;
  let t = (await call(cara, 'GET', '/api/trees/' + id)).json.tree;
  const r0 = t.rev, t0 = new Date(t.updated).toISOString();

  await tool(k, 'add_card', { trail: 'Launch script', title: 'Script C', note: 'Shorter, one voice' });
  await tool(k, 'drop_option', { trail: 'Launch script', card: 'Script A', reason: 'Too long for the slot' });
  t = (await call(cara, 'GET', '/api/trees/' + id)).json.tree;
  const b = t.nodes.find((n) => n.title === 'Script B');
  // by hand: remove Script B with the card under it, and try to wipe the tombstones while at it
  const kept = t.nodes.filter((n) => n.id !== b.id && n.parent !== b.id);
  assert.equal((await call(cara, 'PUT', '/api/trees/' + id, { doc: { ...t, nodes: kept, removed: [] }, baseRev: t.rev })).status, 200);
  t = (await call(cara, 'GET', '/api/trees/' + id)).json.tree;
  assert.equal(t.removed.length, 2, 'the client cannot erase tombstones');
  assert.deepEqual(Object.keys(t.removed[0]).sort(), ['at', 'by', 'id', 'parent', 'title', 'via']);
  assert.deepEqual([t.removed[0].title, t.removed[0].by, t.removed[0].via], ['Script B', 'cara', 'hand']);

  for (const since of [String(r0), t0]) {
    const out = (await tool(k, 'changes_since', { trail: 'Launch script', since })).text;
    const lines = out.split('\n');
    assert.match(lines[0], /^"Launch script" \(t\w+\) since .*: 1 added, 1 changed, 1 removed\.$/, out);
    assert.match(out, /\n\+ Script C \(n\w+\) under Which script for the launch video\?: idea, Open; cara through Claude\n/);
    assert.match(out, /\n~ Script A \(n\w+\): status Open → Dropped, outcome; cara through Claude\n/);
    assert.match(out, /\n- Script B \(n\w+\), was under Which script for the launch video\? \(and 1 under it\); cara by hand\n/);
    assert.ok(!out.includes('Shot list'), 'a card removed with its parent is counted, not listed');
    assert.match(lines[lines.length - 1], new RegExp(`^Now at revision ${t.rev}, \\d{4}-.*Z\\. Next time call changes_since with since "${t.rev}"\\.$`));
    assert.ok(!out.includes('@'), 'no email addresses');
  }
  const none = (await tool(k, 'changes_since', { trail: 'Launch script', since: String(t.rev) })).text;
  assert.equal(none.split('\n').length, 1); assert.match(none, /^Nothing changed on "Launch script" since revision \d+\. Now at revision/);
  assert.match((await tool(k, 'changes_since', { trail: 'Launch script', since: new Date(t.updated).toISOString() })).text, /^Nothing changed/);
  assert.match((await tool(k, 'changes_since', { trail: 'Launch script', since: String(t.rev + 5) })).text, /is only at revision/);
  assert.match((await tool(k, 'changes_since', { trail: 'Launch script', since: 'last week' })).text, /not a time or a revision number/);
  // a hand edit to a status is named too, and shows up after the hand removal
  const s = t.nodes.find((n) => n.title === 'Script C');
  await call(cara, 'PUT', '/api/trees/' + id, { doc: { ...t, nodes: t.nodes.map((n) => n.id === s.id ? { ...n, status: 'done' } : n) }, baseRev: t.rev });
  assert.match((await tool(k, 'changes_since', { trail: 'Launch script', since: String(t.rev) })).text, /: 1 changed\.\n~ Script C \(n\w+\): status Open → Settled; cara by hand\n/);
});

test('changes_since for one change on a 50-card trail is a small fraction of the short view', async () => {
  const dee = jar(); await call(dee, 'POST', '/api/signup', { email: 'dee@since.example.com', password: 'dee has a long password' });
  const k = (await call(dee, 'POST', '/api/tokens', { name: 'Desktop' })).json.token.secret;
  await tool(k, 'create_trail', { title: 'Big trail', question: 'Where should the studio move?' });
  const towns = ['Leeds', 'York', 'Hull', 'Bath', 'Derby', 'Exeter', 'Truro'];
  await tool(k, 'add_cards', { trail: 'Big trail', cards: towns.map((tn) => ({ title: tn, note: `Rent, transport and hiring in ${tn}, as discussed with the team.` })) });
  await tool(k, 'add_cards', { trail: 'Big trail', cards: Array.from({ length: 42 }, (_, i) => ({ title: `${towns[i % 7]}: check ${['rent', 'rail links', 'schools', 'broadband', 'hiring', 'grants'][i % 6]}`, parent: towns[i % 7], kind: 'task', note: 'Ask two people who moved there last year and write down what they said.' })) });
  const t = (await call(dee, 'GET', '/api/trees')).json.trees.find((x) => x.title === 'Big trail');
  assert.equal(t.nodes.length, 50);
  await tool(k, 'drop_option', { trail: 'Big trail', card: 'Truro', reason: 'Too far from the clients' });
  const short = (await tool(k, 'show_trail', { trail: 'Big trail' })).text, since = (await tool(k, 'changes_since', { trail: 'Big trail', since: String(t.rev) })).text;
  assert.match(since, /~ Truro \(n\w+\): status Open → Dropped, outcome; dee through Claude/);
  assert.ok(since.length < short.length * 0.1, `changes_since is ${since.length} chars, the short view ${short.length}`);
  console.log(`# changes_since: ${since.length} chars against show_trail short ${short.length} (${(100 * since.length / short.length).toFixed(1)}%)`);
});

test('tombstones keep the newest 200, and a document with them passes the check', async () => {
  const { stampChanges, REMOVED_CAP } = await import('../server/trail.mjs');
  const { checkData } = await import('../scripts/check.mjs');
  const old = tree('cap', 'Cap', Array.from({ length: 250 }, (_, i) => card('c' + i, 'Card ' + i)));
  const next = tree('cap', 'Cap', [card('c249', 'Card 249')]);
  stampChanges(old, next, { who: 'ada', uid: 'u1', via: 'claude', key: 'Laptop', agent: 'Copy session' });
  assert.equal(next.removed.length, REMOVED_CAP); assert.equal(REMOVED_CAP, 200);
  assert.deepEqual([next.removed[0].id, next.removed[199].id], ['c49', 'c248'], 'the oldest fall off the front');
  assert.equal(next.removed[0].agent, 'Copy session'); assert.equal(next.removed[0].key, undefined); assert.equal(next.removed[0].uid, undefined);
  assert.deepEqual(checkData(next), []);
  const last = tree('cap', 'Cap', []);
  stampChanges(next, last, { who: 'ada', via: 'hand' });
  assert.equal(last.removed.length, 200); assert.equal(last.removed[199].id, 'c249'); assert.equal(last.removed[199].agent, undefined);
  assert.deepEqual(checkData({ ...last, removed: 'nope' }), ['document: removed must be a list']);
  const kept = tree('cap', 'Cap', [card('x', 'X')]); stampChanges(null, kept, { who: 'ada', via: 'hand' }); assert.equal(kept.removed, undefined, 'no tombstones, no field');
});

test('Claude can sign in with OAuth: discovery, registration, allow, PKCE, tokens, refresh and revoking', async () => {
  const { createHash, randomBytes } = await import('node:crypto');
  const { DatabaseSync } = await import('node:sqlite');
  const form = async (path, fields, headers = {}) => { const r = await fetch(srv.url + path, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {} return { status: r.status, json, text, location: r.headers.get('location') }; };
  const mcpWith = async (token, name = 'list_trails', args = {}) => (await call(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Authorization: 'Bearer ' + token }));

  // discovery: an unsigned request says where to look, and the documents point at each other
  const bare = await call(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.equal(bare.status, 401); assert.match(bare.headers.get('www-authenticate'), new RegExp(`^Bearer resource_metadata="${srv.url}/\\.well-known/oauth-protected-resource/mcp"$`));
  const prm = (await call(null, 'GET', '/.well-known/oauth-protected-resource/mcp')).json;
  assert.equal(prm.resource, srv.url + '/mcp'); assert.deepEqual(prm.authorization_servers, [srv.url]);
  const as = (await call(null, 'GET', '/.well-known/oauth-authorization-server')).json;
  assert.equal(as.issuer, srv.url); assert.deepEqual(as.code_challenge_methods_supported, ['S256']); assert.equal(as.registration_endpoint, srv.url + '/oauth/register');
  assert.equal((await call(null, 'OPTIONS', '/oauth/token')).headers.get('access-control-allow-origin'), '*');

  // registration: https or this computer only
  assert.equal((await call(null, 'POST', '/oauth/register', { client_name: 'Evil', redirect_uris: ['http://evil.example/cb'] })).status, 400);
  const CB = 'https://claude.ai/api/mcp/auth_callback';
  const reg = await call(null, 'POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [CB, 'http://localhost:33418/callback'], token_endpoint_auth_method: 'none' });
  assert.equal(reg.status, 201); const clientId = reg.json.client_id; assert.match(clientId, /^c_/);

  const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = (extra = {}) => '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'st8', resource: srv.url + '/mcp', ...extra });

  // signed out: to sign in, then straight back
  const out = await call(null, 'GET', q());
  assert.equal(out.status, 302); assert.equal(out.headers.get('location'), '/signin?next=' + encodeURIComponent(q()));
  const olu = jar(); await call(olu, 'POST', '/api/signup', { email: 'olu@oauth.example.com', password: 'olu has a long password' });
  assert.equal((await call(olu, 'GET', '/signin?next=' + encodeURIComponent(q()))).headers.get('location'), q(), 'signed in already: back to allow');
  assert.equal((await call(olu, 'GET', '/signin?next=' + encodeURIComponent('https://evil.example/'))).headers.get('location'), '/app', 'never elsewhere');

  // the allow page; a bad client or redirect is never redirected to
  const page = await call(olu, 'GET', q());
  assert.equal(page.status, 200); assert.match(page.text, /Connect Claude to Hilbase\?/); assert.match(page.text, /signed in as <b>olu<\/b>/); assert.match(page.text, /Not you\? Sign in as someone else/); assert.match(page.text, /marked as made through Claude/); assert.ok(!page.text.includes('olu@'), 'no email on the page');
  assert.equal((await call(olu, 'GET', q({ redirect_uri: 'https://evil.example/cb' }))).status, 400);
  assert.equal((await call(olu, 'GET', q({ client_id: 'c_nope' }))).status, 400);
  const noPkce = await call(olu, 'GET', q({ code_challenge: '' }));
  assert.equal(noPkce.status, 302); assert.match(noPkce.headers.get('location'), /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?error=invalid_request/);

  const allowFields = (decision) => ({ ...Object.fromEntries(new URL(srv.url + q()).searchParams), decision });
  assert.equal((await form('/oauth/authorize', allowFields('allow'), { Cookie: olu.cookie, Origin: 'https://evil.example' })).status, 403, 'not from another site');
  const denied = await form('/oauth/authorize', allowFields('deny'), { Cookie: olu.cookie, Origin: srv.url });
  assert.match(denied.location, /error=access_denied/); assert.match(denied.location, /state=st8/);
  const codeOf = async () => { const r = await form('/oauth/authorize', allowFields('allow'), { Cookie: olu.cookie, Origin: srv.url }); assert.equal(r.status, 302); const u = new URL(r.location); assert.equal(u.origin + u.pathname, CB); assert.equal(u.searchParams.get('state'), 'st8'); assert.equal(u.searchParams.get('iss'), srv.url); return u.searchParams.get('code'); };

  // tokens: the verifier must match, and a code works once
  const bad = await form('/oauth/token', { grant_type: 'authorization_code', code: await codeOf(), redirect_uri: CB, client_id: clientId, code_verifier: randomBytes(32).toString('base64url') });
  assert.equal(bad.status, 400); assert.equal(bad.json.error, 'invalid_grant');
  const code = await codeOf();
  const tok = await form('/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: clientId, code_verifier: verifier });
  assert.equal(tok.status, 200, tok.text); assert.equal(tok.json.token_type, 'Bearer'); assert.equal(tok.json.expires_in, 3600); assert.match(tok.json.refresh_token, /^tnr_/);
  assert.equal((await form('/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: clientId, code_verifier: verifier })).json.error, 'invalid_grant', 'used once');

  // the token works on /mcp, and changes are marked as made through Claude
  await mcpWith(tok.json.access_token, 'create_trail', { title: 'Signed in with OAuth', question: 'Does it work?' });
  assert.match((await mcpWith(tok.json.access_token)).json.result.content[0].text, /Signed in with OAuth/);
  const keys = (await call(olu, 'GET', '/api/tokens')).json.tokens;
  assert.deepEqual(keys.map((k) => [k.name, k.signedIn]), [['Claude', true]], 'the grant is listed with the keys');

  // refresh: new tokens, the old access token stops, and the old refresh token is good for a minute
  const ref = await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token, client_id: clientId });
  assert.equal(ref.status, 200); assert.notEqual(ref.json.access_token, tok.json.access_token);
  assert.equal((await mcpWith(tok.json.access_token)).status, 401);
  assert.equal((await mcpWith(ref.json.access_token)).status, 200);
  assert.equal((await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token, client_id: clientId })).status, 200, 'a racing renewal still works');
  assert.equal((await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: ref.json.refresh_token, client_id: 'c_other' })).status, 400, 'only for its own client');
  // signing in again from the same client replaces the grant instead of adding a second
  const again = await form('/oauth/token', { grant_type: 'authorization_code', code: await codeOf(), redirect_uri: CB, client_id: clientId, code_verifier: verifier });
  assert.equal((await call(olu, 'GET', '/api/tokens')).json.tokens.length, 1);

  // an expired access token is refused
  const raw = new DatabaseSync(join(dir, 'test.db'));
  raw.prepare('UPDATE tokens SET expires = ? WHERE client = ?').run(Date.now() - 1000, clientId); raw.close();
  assert.equal((await mcpWith(again.json.access_token)).status, 401);
  // removing it in the account menu ends it, refresh included
  await call(olu, 'DELETE', '/api/tokens/' + keys[0].id);
  assert.equal((await form('/oauth/token', { grant_type: 'refresh_token', refresh_token: again.json.refresh_token, client_id: clientId })).json.error, 'invalid_grant');
});

test('a new person\'s Claude offers to start a trail, and says where to see it; that stops once they have cards', async () => {
  const neo = jar(); await call(neo, 'POST', '/api/signup', { email: 'neo@first.example.com', password: 'neo has a long password' });
  const k = (await call(neo, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  const init = async () => (await mcp(k, 'initialize', { protocolVersion: '2025-06-18' })).result.instructions;
  assert.match(await init(), /This person is new to Hilbase[\s\S]*offer once, in one short line, to start a Hilbase trail/);
  assert.match((await tool(k, 'list_trails', {})).text, /^No trails yet: this person is just starting\. When they talk about a decision, offer to start a trail/);
  // the app makes an empty first trail: still new
  await call(neo, 'PUT', '/api/trees/blank1', { doc: tree('blank1', 'My first trail'), baseRev: 0 });
  assert.match((await tool(k, 'list_trails', {})).text, /"My first trail"[^\n]*\nNone of these has a card yet: this person is just starting/);
  assert.match(await init(), /This person is new/);

  const made = (await tool(k, 'create_trail', { title: 'Which flat', question: 'Which flat should I take?' })).text;
  const link = new RegExp(`\\nLink: ${srv.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/app\\?open=(t\\w+)$`);
  assert.match(made, link);
  const id = link.exec(made)[1];
  assert.equal((await call(neo, 'GET', '/api/trees')).json.trees.some((t) => t.id === id), true, 'the link points at the trail just made');

  // with a card on a trail, they are no longer new
  assert.ok(!/This person is new/.test(await init()));
  assert.ok(!/just starting/.test((await tool(k, 'list_trails', {})).text));
  assert.match(await init(), /Hilbase keeps the trail/, 'the usual instructions stay');
});

test('every log ends with a link to the card it touched, and the ready-made prompts work on the server and the bridge', async () => {
  const lia = jar(); await call(lia, 'POST', '/api/signup', { email: 'lia@assistant.example.com', password: 'lia has a long password' });
  const k = (await call(lia, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  const base = srv.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const linkOf = (text) => { const m = new RegExp(`\\nLink: ${base}/app\\?open=(t\\w+)(?:&card=(n\\w+))?$`).exec(text); assert.ok(m, 'a link at the end: ' + text); return { trail: m[1], card: m[2] || null }; };

  const made = linkOf((await tool(k, 'create_trail', { title: 'Where to launch', question: 'Which city first?' })).text);
  assert.equal(made.card, null, 'a new trail links to the trail');
  const t = () => call(lia, 'GET', '/api/trees/' + made.trail).then((r) => r.json.tree);
  const byTitle = async (title) => (await t()).nodes.find((n) => n.title === title).id;
  assert.equal(linkOf((await tool(k, 'add_card', { trail: made.trail, title: 'Berlin' })).text).card, await byTitle('Berlin'));
  assert.equal(linkOf((await tool(k, 'add_cards', { trail: made.trail, cards: [{ title: 'Lisbon' }, { title: 'Lagos' }] })).text).card, await byTitle('Which city first?'), 'several under one card: that card');
  assert.equal(linkOf((await tool(k, 'add_cards', { trail: made.trail, cards: [{ title: 'Rent', parent: 'Berlin' }, { title: 'Visa', parent: 'Lisbon' }] })).text).card, await byTitle('Rent'), 'under different cards: the first one added');
  for (const [name, args, title] of [['update_card', { card: 'Lagos', note: 'Big market' }, 'Lagos'], ['drop_option', { card: 'Berlin', reason: 'Two rivals launched there' }, 'Berlin'], ['settle', { card: 'Lisbon' }, 'Lisbon'],
    ['record_event', { title: 'Met the Lagos team' }, 'Met the Lagos team'], ['move_card', { card: 'Visa', under: 'Lagos' }, 'Visa'], ['link_cards', { from: 'Rent', to: 'Visa' }, 'Rent'], ['set_here', { card: 'Lagos' }, 'Lagos']])
    assert.equal(linkOf((await tool(k, name, { trail: made.trail, ...args })).text).card, await byTitle(title), name);

  // the instructions say how to behave as an assistant
  const ins = (await mcp(k, 'initialize', { protocolVersion: '2025-06-18' })).result;
  assert.deepEqual(ins.capabilities.prompts, {});
  assert.match(ins.instructions, /Never ask the person to re-explain/); assert.match(ins.instructions, /You dropped Berlin on 14 Oct/);
assert.ok(ins.instructions.indexOf('log it on the spot') < 600, 'the logging habit comes first, before anything an app might cut');
    assert.match(ins.instructions, /log it on the spot without asking/); assert.match(ins.instructions, /ending with the link the tool returns/);
  assert.ok(!/other Claude sessions/.test(ins.instructions), 'neutral about which AI');

  // prompts
  const list = (await mcp(k, 'prompts/list')).result.prompts;
  assert.deepEqual(list.map((p) => p.title), ['Catch me up', 'Log this decision', 'What did we drop, and why?', 'Weekly recap']);
  const get = async (name, args) => (await mcp(k, 'prompts/get', { name, arguments: args })).result.messages[0].content.text;
  assert.match(await get('catch-me-up', { trail: 'Where to launch' }), /the Hilbase trail "Where to launch"[\s\S]*changes_since/);
  assert.match(await get('catch-me-up', {}), /the one we are working on|what we are working on/);
  assert.match(await get('log-this-decision', { decision: 'Lagos first' }), /"Lagos first"[\s\S]*Logged on Hilbase/);
  assert.match(await get('weekly-recap', {}), /since "\d{4}-\d{2}-\d{2}T/);
  assert.equal((await mcp(k, 'prompts/get', { name: 'nope' })).error.code, -32602);

  // the local bridge answers prompts itself, even when the server is off
  const { spawn } = await import('node:child_process');
  const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'stdio-bridge.mjs')], { env: { ...process.env, TRAILNOTE_URL: 'http://127.0.0.1:9', TRAILNOTE_KEY: k }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = ''; p.stdout.on('data', (d) => (buf += d));
  for (const m of [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'prompts/list' }, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'what-did-we-drop', arguments: { trail: 'Where to launch' } } }]) p.stdin.write(JSON.stringify(m) + '\n');
  p.stdin.end(); await new Promise((r) => p.on('exit', r));
  const out = buf.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(out[0].result.capabilities.prompts, {}); assert.equal(out[1].result.prompts.length, 4);
  assert.match(out[2].result.messages[0].content.text, /every option dropped on the Hilbase trail "Where to launch"/);
});

test('in a code project: cards carry code, the trail its repository, and changes_since says the code changed', async () => {
  const kit = jar();
  await call(kit, 'POST', '/api/signup', { email: 'kit@code.example.com', password: 'kit has a long password' });
  const key = (await call(kit, 'POST', '/api/tokens', { name: 'Kit laptop' })).json.token.secret;
  await tool(key, 'create_trail', { title: 'Widgets API', question: 'How do we store sessions?' });
  let r = await tool(key, 'set_repo', { trail: 'Widgets API', repo: 'https://github.com/acme/widgets.git' });
  assert.match(r.text, /linked to https:\/\/github.com\/acme\/widgets:/);
  assert.equal((await tool(key, 'set_repo', { trail: 'Widgets API', repo: 'acme/widgets' })).isError, true, 'a repository needs its web address');
  assert.match((await tool(key, 'list_trails', {})).text, /"Widgets API" \(\w+\): [^\n]*, code at https:\/\/github.com\/acme\/widgets/, 'list_trails names the repository, so a session can find the trail by it');
  await tool(key, 'add_card', { trail: 'Widgets API', title: 'Redis', code: ['3f9a2c1d', '#42', '#42', ' src/session.js:12 '] });
  let full = (await tool(key, 'show_trail', { trail: 'Widgets API', detail: 'full' })).text;
  assert.match(full, /Repository: https:\/\/github.com\/acme\/widgets\n/);
  assert.match(full, /code: 3f9a2c1d, #42, src\/session.js:12\n/, 'cleaned and without repeats');
  assert.match((await tool(key, 'show_trail', { trail: 'Widgets API' })).text, /code: 3f9a2c1d, #42, src\/session.js:12/);
  const since = new Date(Date.now() - 1).toISOString(); await new Promise((ok) => setTimeout(ok, 5));
  r = await tool(key, 'update_card', { trail: 'Widgets API', card: 'Redis', code: ['#57'], remove_code: ['#42'] });
  assert.match(r.text, /Updated code/);
  full = (await tool(key, 'show_trail', { trail: 'Widgets API', detail: 'full' })).text;
  assert.match(full, /code: 3f9a2c1d, src\/session.js:12, #57\n/);
  assert.match((await tool(key, 'changes_since', { trail: 'Widgets API', since })).text, /Redis.*code/);
  // by hand: the app saves them in the same shape, and a bad shape is refused
  const t = (await call(kit, 'GET', '/api/trees')).json.trees.find((x) => x.title === 'Widgets API');
  const doc = (await call(kit, 'GET', '/api/trees/' + t.id)).json.tree;
  assert.equal(doc.repo, 'https://github.com/acme/widgets');
  r = await call(kit, 'PUT', '/api/trees/' + t.id, { doc: { ...doc, nodes: doc.nodes.map((n) => n.title === 'Redis' ? { ...n, refs: 'not a list' } : n) }, baseRev: doc.rev });
  assert.equal(r.status, 400);
});

test('stickers are personal: each person sticks and unsticks only their own, by hand or through their AI', async () => {
  const sam = jar(), mia = jar();
  await call(sam, 'POST', '/api/signup', { email: 'sam@stick.example.com', password: 'sam has a long password' });
  await call(mia, 'POST', '/api/signup', { email: 'mia@stick.example.com', password: 'mia has a long password' });
  const samId = (await call(sam, 'GET', '/api/me')).json.user.id, miaId = (await call(mia, 'GET', '/api/me')).json.user.id;
  // by hand: someone else's sticker cannot be forged; your own is kept with your name
  const forged = { ...card('c1', 'Referral scheme'), stickers: { star: { u_fake: { name: 'fake', at: 1 }, [samId]: { name: 'not me', at: 2 } }, glitter: { [samId]: {} } } };
  let r = await call(sam, 'PUT', '/api/trees/st1', { doc: tree('st1', 'Growth', [forged]), baseRev: 0 });
  assert.equal(r.status, 200);
  let t = (await call(sam, 'GET', '/api/trees/st1')).json.tree, c = t.nodes[0];
  assert.deepEqual(Object.keys(c.stickers), ['star']); assert.deepEqual(Object.keys(c.stickers.star), [samId]);
  assert.equal(c.stickers.star[samId].name, 'sam'); assert.equal(c.stickers.star[samId].via, 'hand');
  // a sticker is not a change to the card
  r = await call(sam, 'PUT', '/api/trees/st1', { doc: { ...t, nodes: [{ ...c, stickers: { ...c.stickers, spark: { [samId]: { name: 'sam' } } } }] }, baseRev: t.rev });
  assert.deepEqual(Object.keys(r.json.meta || {}), [], 'no "changed" byline for a sticker');

  // shared: Mia can add her own and cannot take Sam's off
  await call(sam, 'POST', '/api/trees/st1/people', { email: 'mia@stick.example.com', role: 'editor' });
  await acceptShares(mia);
  const miaKey = (await call(mia, 'GET', '/api/trees')).json.trees.find((x) => x.title === 'Growth').id;
  t = (await call(mia, 'GET', '/api/trees/' + miaKey)).json.tree;
  await call(mia, 'PUT', '/api/trees/' + miaKey, { doc: { ...t, nodes: [{ ...t.nodes[0], stickers: { spark: { [miaId]: {} } } }] }, baseRev: t.rev });
  c = (await call(sam, 'GET', '/api/trees/st1')).json.tree.nodes[0];
  assert.ok(c.stickers.star[samId], 'Sam\'s star stays'); assert.deepEqual(Object.keys(c.stickers.spark).sort(), [samId, miaId].sort());

  // through her AI: the same rules, on anyone's card
  const k = (await call(mia, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  const stuck = (await tool(k, 'stick', { trail: 'Growth', card: 'Referral scheme', sticker: 'flag' })).text;
  assert.match(stuck, /^Flagged "Referral scheme" \(c1\): careful\./); assert.match(stuck, /\nLink: .*\/app\?open=.*&card=c1$/);
  assert.match((await tool(k, 'stick', { trail: 'Growth', card: 'Referral', sticker: 'flag' })).text, /already has your flag/);
  assert.equal((await tool(k, 'stick', { trail: 'Growth', card: 'Referral', sticker: 'glitter' })).isError, true);
  c = (await call(sam, 'GET', '/api/trees/st1')).json.tree.nodes[0];
  assert.equal(c.stickers.flag[miaId].via, 'claude'); assert.equal(c.stickers.flag[miaId].name, 'mia');

  // how an AI sees them: compact in the short view, with a count only when two agree; names in the full view
  const short = (await tool(k, 'show_trail', { trail: 'Growth' })).text;
  assert.match(short, /Referral scheme \[idea, Open\] \(c1\) ⭐ ⚡2 🚩/);
  assert.match((await tool(k, 'show_trail', { trail: 'Growth', detail: 'full' })).text, /stickers: ⭐ star: sam; ⚡ spark: (sam, mia|mia, sam); 🚩 flag: mia/);
  assert.match((await tool(k, 'changes_since', { trail: 'Growth', since: '1' })).text, /🚩 mia flagged Referral scheme \(c1\) through AI/);

  assert.match((await tool(k, 'stick', { trail: 'Growth', card: 'Referral', sticker: 'flag', remove: true })).text, /^Took your flag off/);
  assert.match((await tool(k, 'stick', { trail: 'Growth', card: 'Referral', sticker: 'star', remove: true })).text, /no star of yours/, 'cannot take Sam\'s star off');
  c = (await call(sam, 'GET', '/api/trees/st1')).json.tree.nodes[0];
  assert.equal(c.stickers.flag, undefined); assert.ok(c.stickers.star[samId]);
  const ins = (await mcp(k, 'initialize', {})).result.instructions;
  assert.match(ins, /Trophy: the winning decision, settled after real deliberation/); assert.match(ins, /Spark: only when the person says they like/); assert.match(ins, /at most one per exchange/);
});

test('once, on a person\'s next log, their AI is asked to look over the trail for stickers; a chat from before stickers waits', async () => {
  const zed = jar(); await call(zed, 'POST', '/api/signup', { email: 'zed@once.example.com', password: 'zed has a long password' });
  const k = (await call(zed, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  await tool(k, 'create_trail', { title: 'Which bike', question: 'Which bike to buy?' });
  // a chat that started with an older tool list cannot stick yet, so it is not told, and the pass is kept for later
  const init = await call(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { Authorization: 'Bearer ' + k, 'X-Trailnote-Tools': '000000' });
  const sid = init.headers.get('mcp-session-id'); assert.ok(sid);
  const old = await call(null, 'POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'add_card', arguments: { trail: 'Which bike', title: 'Road bike' } } }, { Authorization: 'Bearer ' + k, 'Mcp-Session-Id': sid });
  assert.ok(!/New in Hilbase: stickers/.test(old.json.result.content[0].text), 'an old chat is not told');
  // a new chat: told once, before the link, which stays last
  const first = (await tool(k, 'add_card', { trail: 'Which bike', title: 'Gravel bike' })).text;
  assert.match(first, /New in Hilbase: stickers[\s\S]*add up to two stickers with stick where they clearly fit[\s\S]*\nLink: \S+$/);
  assert.ok(!/New in Hilbase: stickers/.test((await tool(k, 'add_card', { trail: 'Which bike', title: 'E-bike' })).text), 'only once');
});

test('after their first day, people are asked once what almost made them give up', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-ask-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000 });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const me = async (who) => (await go(who, 'GET', '/api/me')).json.user.askFeedback;
    const [boss, ann, ben, cat] = [{}, {}, {}, {}];
    for (const [who, email] of [[boss, 'boss'], [ann, 'ann'], [ben, 'ben'], [cat, 'cat']]) await go(who, 'POST', '/api/signup', { email: email + '@example.com', password: 'a long enough password' });
    assert.equal(await me(ann), undefined, 'not on the first day');
    await go(cat, 'POST', '/api/feedback', { text: 'Already told you' });
    const raw = new DatabaseSync(join(d2, 'test.db')); raw.prepare('UPDATE users SET created = ?').run(Date.now() - 2 * 864e5); raw.close();
    assert.equal(await me(ann), true, 'a day in: ask');
    assert.equal(await me(cat), undefined, 'not someone who already sent feedback');
    assert.equal(await me(boss), undefined, 'not the admin');

    assert.equal((await go(ann, 'POST', '/api/feedback-prompt', {})).status, 200, 'not now');
    assert.equal(await me(ann), undefined, 'and never again');
    assert.equal((await go(ben, 'POST', '/api/feedback-prompt', { answer: 'I did not know what a card was' })).status, 200);
    assert.equal(await me(ben), undefined);
    assert.equal((await go({}, 'POST', '/api/feedback-prompt', { answer: 'x' })).status, 401, 'signed in only');
    const page = await (await fetch(s2.url + '/admin/feedback', { headers: { Cookie: boss.cookie } })).text();
    assert.match(page, /Asked what almost made them give up: I did not know what a card was/);
    assert.equal((page.match(/<li>/g) || []).length, 2, 'Ben\'s answer and Cat\'s note; nothing from Ann');
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('the example trail is not the person\'s work: no "added by you" stamps, and the onboarding page does not count it', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-ex-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000 });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text };
    };
    const boss = {}, new1 = {};
    await go(boss, 'POST', '/api/signup', { email: 'boss@example.com', password: 'a long enough password' });
    await go(new1, 'POST', '/api/signup', { email: 'nia@example.com', password: 'a long enough password' });
    const example = JSON.parse((await import('node:fs')).readFileSync(join(import.meta.dirname, '..', 'data', 'example.json'), 'utf8'));
    const put = await go(new1, 'PUT', '/api/trees/example', { doc: { ...example, id: 'example' }, baseRev: 0 });
    assert.equal(put.status, 200); assert.deepEqual(put.json.meta, {}, 'no stamps on the example');
    let t = (await go(new1, 'GET', '/api/trees/example')).json.tree;
    assert.ok(t.nodes.every((n) => !n.meta), 'nothing says the person added these');
    assert.deepEqual((await go(new1, 'GET', '/api/trees/example/history')).json.events, []);
    // a change the person makes to it later is still recorded as theirs
    const edited = await go(new1, 'PUT', '/api/trees/example', { doc: { ...t, nodes: t.nodes.map((n, i) => i === 0 ? { ...n, title: 'My edit' } : n) }, baseRev: t.rev });
    assert.deepEqual(Object.keys(edited.json.meta), [t.nodes[0].id]);
    // and the onboarding page counts none of it
    const page = (await go(boss, 'GET', '/admin')).text;
    assert.match(page, /<b>nia<\/b>[\s\S]*?<td><span class="m">not yet<\/span><\/td>[\s\S]*?<span class="m">–<\/span><div class="m">0 trails<\/div>/, 'no first card, no cards, no trails');
    assert.match(page, />First card<\/span><span class="step__n">0</);
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('the onboarding page shows admins how far each person got, and how many are waiting for an invite', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-admin-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000, invites: 'boss@example.com,tess@example.com' });
  try {
    const go = async (who, method, path, body, headers = {}) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}), ...headers }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text };
    };
    const boss = {}, tess = {};
    await go(boss, 'POST', '/api/signup', { email: 'boss@example.com', password: 'a long enough password' });
    await go(tess, 'POST', '/api/signup', { email: 'tess@example.com', password: 'a long enough password' });
    assert.equal((await go({}, 'GET', '/admin')).status, 404, 'not signed in');
    assert.equal((await go(tess, 'GET', '/admin')).status, 404, 'not an admin');

    // Tess adds a card by hand and one through Claude; Ama joins by link and does nothing yet
    await go(tess, 'PUT', '/api/trees/t1', { doc: tree('t1', 'Tess\'s trail', [card('c1', 'By hand')]), baseRev: 0 });
    const key = (await go(tess, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
    await go({}, 'POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'add_card', arguments: { trail: 't1', title: 'Through Claude' } } }, { Authorization: 'Bearer ' + key });
    const link = (await go(boss, 'POST', '/api/signup-invites', { note: 'Ama' })).json.invite.token;
    await go({}, 'POST', '/api/signup', { email: 'ama@example.com', password: 'a long enough password', invite: link });
    await go({}, 'POST', '/api/invite-requests', { email: 'kemi@example.com', note: 'please' });
    await go({}, 'POST', '/api/invite-requests', { email: 'tess@example.com' });

    assert.equal((await go(boss, 'GET', '/api/me')).json.user.waiting, 1, 'one waiting: Tess already has an account');
    assert.equal((await go(tess, 'GET', '/api/me')).json.user.waiting, undefined);
    const page = (await go(boss, 'GET', '/admin')).text;
    assert.match(page, /<b>1 person is<\/b> waiting for an invite/);
    assert.match(page, />Joined<\/span><span class="step__n">2</, 'the admin is not counted');
    assert.match(page, />First card<\/span><span class="step__n">1</); assert.match(page, />Card through AI<\/span><span class="step__n">1</);
    assert.ok(!page.includes('<b>boss</b>'), 'nor listed');
    assert.match(page, /<b>tess<\/b>[\s\S]*?title="by hand">1<\/span>[\s\S]*?title="through AI">1<\/span>[\s\S]*?<td>Claude \(key\)<\/td>/);
    assert.match(page, /<b>ama<\/b>[\s\S]*?tn-pill--open">New<[\s\S]*?invite link \(Ama\)[\s\S]*?<span class="m">–<\/span>/);
    assert.match(page, /14 days/);
    assert.ok(!page.includes("Tess's trail") && !page.includes('>By hand<'), 'no trail or card titles');
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('people bring people: everyone gets 3 invite links, the people they invite get 3 more, and the admin sees who brought whom', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-peer-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000, invites: 'boss@example.com,tess@example.com' });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text };
    };
    const [boss, tess, ola] = [{}, {}, {}];
    await go(boss, 'POST', '/api/signup', { email: 'boss@example.com', password: 'a long enough password' });
    await go(tess, 'POST', '/api/signup', { email: 'tess@example.com', password: 'a long enough password' });
    assert.equal((await go(tess, 'GET', '/api/me')).json.user.invitesLeft, 3);
    assert.equal((await go(boss, 'GET', '/api/me')).json.user.invitesLeft, undefined, 'the admin has no limit');

    const links = [];
    for (const who of ['Ola', 'Femi', 'Zara']) links.push((await go(tess, 'POST', '/api/signup-invites', { note: who })).json);
    assert.deepEqual(links.map((l) => l.left), [2, 1, 0]);
    const fourth = await go(tess, 'POST', '/api/signup-invites', { note: 'one more' });
    assert.equal(fourth.status, 403); assert.match(fourth.json.error, /used your 3 invites\. Cancel an unused one/);
    for (let i = 0; i < 5; i++) assert.equal((await go(boss, 'POST', '/api/signup-invites', {})).status, 200, 'the admin is not limited');

    // a link brings someone in; they can invite too
    assert.equal((await go({}, 'GET', '/api/signup-invite/' + links[0].invite.token)).json.from, 'tess');
    assert.equal((await go(ola, 'POST', '/api/signup', { email: 'ola@example.com', password: 'a long enough password', invite: links[0].invite.token })).status, 200);
    assert.equal((await go(ola, 'GET', '/api/me')).json.user.invitesLeft, 3, 'pass it on');
    assert.equal((await go(ola, 'POST', '/api/signup-invites', {})).status, 200);

    // people see and cancel only their own; a used link cannot be cancelled; cancelling gives the place back
    assert.deepEqual((await go(tess, 'GET', '/api/signup-invites')).json.invites.map((i) => i.note).sort(), ['Femi', 'Ola', 'Zara']);
    assert.equal((await go(ola, 'DELETE', '/api/signup-invites/' + links[1].invite.token)).status, 404, 'not someone else\'s');
    assert.equal((await go(tess, 'DELETE', '/api/signup-invites/' + links[0].invite.token)).status, 404, 'not a used one');
    assert.equal((await go(tess, 'DELETE', '/api/signup-invites/' + links[2].invite.token)).status, 200);
    assert.equal((await go(tess, 'GET', '/api/signup-invites')).json.left, 1);
    assert.equal((await go(boss, 'GET', '/api/signup-invites')).json.invites.length, 8, 'the admin sees every link');

    const page = (await go(boss, 'GET', '/admin')).text;
    assert.match(page, /<b>ola<\/b>[\s\S]*?invited by tess/);
    assert.match(page, /<b>tess<\/b>[\s\S]*?brought 1 person/);
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('while the invite list is on, people request an invite; approving makes their link', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-req-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000, invites: 'boss@example.com' });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {}
      return { status: r.status, json, text };
    };
    // the pages ask for an invite instead of offering a sign-up that would be refused
    const landing = (await go({}, 'GET', '/')).text;
    assert.ok(!/Get started/.test(landing) && (landing.match(/href="\/request"[^>]*>Request an invite/g) || []).length === 4, 'every start button asks for an invite (top bar, hero, closing panel, footer)');
    assert.ok(!landing.includes('<!--start'), 'no markers left');
    assert.match((await go({}, 'GET', '/signup')).text, /No invite yet\? <a class="tn-link" href="\/request">Request one/);
    assert.match((await go({}, 'GET', '/request')).text, /What would you use it for\?/);
    const connect = (await go({}, 'GET', '/connect')).text;
    assert.match(connect, /Hilbase is invite-only while it is being tested: open your invite link first, or <a class="tn-link" href="\/request">request an invite/);
    assert.ok(!connect.includes('You can create one on the sign-in page') && !/<!--\/?(open|closed)-->/.test(connect));

    assert.equal((await go({}, 'POST', '/api/invite-requests', { email: 'nope' })).status, 400);
    assert.equal((await go({}, 'POST', '/api/invite-requests', { email: 'Kemi@Example.com', note: 'Choosing a master\'s course' })).status, 200);
    assert.equal((await go({}, 'POST', '/api/invite-requests', { email: 'kemi@example.com', note: 'Choosing a master\'s course, and a flat' })).status, 200, 'asking twice refreshes it');
    assert.equal((await go({}, 'POST', '/api/invite-requests', { email: 'spam@example.com' })).status, 200);
    assert.equal((await go({}, 'POST', '/api/invite-requests', { email: 'boss@example.com' })).status, 200, 'the same answer whether or not the email has an account');
    assert.equal((await go({}, 'GET', '/api/invite-requests')).status, 401, 'requests are not public');

    const boss = {}; await go(boss, 'POST', '/api/signup', { email: 'boss@example.com', password: 'a long enough password' });
    let reqs = (await go(boss, 'GET', '/api/invite-requests')).json.requests;
    const kemi = reqs.find((r) => r.email === 'kemi@example.com'), spam = reqs.find((r) => r.email === 'spam@example.com');
    assert.equal(reqs.filter((r) => r.email === 'kemi@example.com').length, 1); assert.match(kemi.note, /and a flat/); assert.equal(kemi.status, 'new');
    assert.equal(reqs.find((r) => r.email === 'boss@example.com').hasAccount, true);

    assert.equal((await go(boss, 'POST', `/api/invite-requests/${spam.id}/dismiss`, {})).status, 200);
    const ok = (await go(boss, 'POST', `/api/invite-requests/${kemi.id}/approve`, {})).json;
    assert.equal(ok.email, 'kemi@example.com'); assert.match(ok.token, /^[\w-]{16}$/);
    assert.equal((await go(boss, 'POST', `/api/invite-requests/${kemi.id}/approve`, {})).json.token, ok.token, 'approving again gives the same link');
    reqs = (await go(boss, 'GET', '/api/invite-requests')).json.requests;
    assert.ok(!reqs.some((r) => r.email === 'spam@example.com'), 'dismissed ones are gone');
    assert.equal(reqs.find((r) => r.email === 'kemi@example.com').status, 'approved');
    assert.deepEqual((await go(boss, 'GET', '/api/signup-invites')).json.invites.map((i) => i.note), ['kemi@example.com'], 'the link is listed with the others');

    assert.equal((await go({}, 'POST', '/api/signup', { email: 'kemi@example.com', password: 'a long enough password', invite: ok.token })).status, 200, 'and it lets her in');
    assert.equal((await go(boss, 'GET', '/api/invite-requests')).json.requests.find((r) => r.email === 'kemi@example.com').hasAccount, true);
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('the connect page shows how to add Hilbase to each AI app, and the homepage links to it', async () => {
  const page = (await call(null, 'GET', '/connect'));
  assert.equal(page.status, 200);
  for (const app of ['Claude', 'Claude Code', 'ChatGPT', 'Codex', 'Cursor', 'VS Code', 'Gemini CLI', 'Any MCP app']) assert.match(page.text, new RegExp(`>${app}</button>`), app);
  assert.match(page.text, /Sign in and choose Allow/);
  assert.match(page.text, /You can create one on the sign-in page/, 'open sign-up: no invite talk');
  assert.ok(!page.text.includes('<!--') || !/<!--\/?(open|closed)-->/.test(page.text), 'no markers left');
  assert.ok(!page.text.includes('request an invite'));
  const landing = (await call(null, 'GET', '/')).text;
  assert.match(landing, /<a class="connect" href="\/connect">[\s\S]*?MCP<\/a>/, 'the top bar says MCP');
  for (const app of ['claude', 'chatgpt', 'codex', 'cursor', 'vscode', 'gemini']) assert.match(landing, new RegExp(`class="mcprow__apps"[\\s\\S]*href="/connect#${app}"`), app);
  assert.ok(!/Connect your AI|With Claude/.test(landing), 'no Claude-only wording');
});

test('with open sign-up, the pages keep their start buttons', async () => {
  const landing = (await call(null, 'GET', '/')).text;
  assert.match(landing, /href="\/signup">Get started free/); assert.ok(!landing.includes('/request') && !landing.includes('<!--start'));
  assert.ok(!(await call(null, 'GET', '/signup')).text.includes('Request one'));
});

test('an admin makes invite links; each lets one person sign up, past the invite list, until it expires', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-links-')), was = process.env.TRAILNOTE_ADMINS;
  process.env.TRAILNOTE_ADMINS = 'boss@example.com';
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000, invites: 'boss@example.com,tess@example.com' });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      return { status: r.status, json: await r.json().catch(() => null) };
    };
    const boss = {}, tess = {};
    await go(boss, 'POST', '/api/signup', { email: 'boss@example.com', password: 'a long enough password' });
    await go(tess, 'POST', '/api/signup', { email: 'tess@example.com', password: 'a long enough password' });
    assert.equal((await go(boss, 'GET', '/api/me')).json.user.admin, true);
    assert.equal((await go(tess, 'GET', '/api/me')).json.user.admin, undefined);
    const tl = await go(tess, 'POST', '/api/signup-invites', { note: 'x' });
    assert.equal(tl.status, 200, 'members make links too'); assert.equal(tl.json.left, 2);
    assert.equal((await go(tess, 'DELETE', '/api/signup-invites/' + tl.json.invite.token)).status, 200, 'and can cancel their own');

    const inv = (await go(boss, 'POST', '/api/signup-invites', { note: 'Ama from the lab' })).json.invite;
    assert.match(inv.token, /^[\w-]{16}$/);
    assert.deepEqual((await go({}, 'GET', '/api/signup-invite/' + inv.token)).json, { from: 'boss' });
    assert.equal((await go({}, 'POST', '/api/signup', { email: 'ama@example.com', password: 'a long enough password' })).status, 403, 'not on the list, no link');
    const ama = {};
    assert.equal((await go(ama, 'POST', '/api/signup', { email: 'ama@example.com', password: 'a long enough password', invite: inv.token })).status, 200, 'the link lets her in');
    assert.equal((await go(ama, 'GET', '/api/trees')).status, 200, 'and she is signed in');
    const again = await go({}, 'POST', '/api/signup', { email: 'kofi@example.com', password: 'a long enough password', invite: inv.token });
    assert.equal(again.status, 410, 'one person per link'); assert.match(again.json.error, /used or has expired/);
    assert.equal((await go({}, 'GET', '/api/signup-invite/' + inv.token)).status, 410);
    assert.equal((await go({}, 'POST', '/api/signin', { email: 'kofi@example.com', password: 'a long enough password' })).status, 401, 'no account was made');

    const listed = (await go(boss, 'GET', '/api/signup-invites')).json.invites;
    assert.deepEqual(listed.map((i) => [i.note, i.usedBy]), [['Ama from the lab', 'ama']]);
    assert.ok(!JSON.stringify(listed).includes('@'), 'no emails in the list');
    assert.equal((await go(boss, 'DELETE', '/api/signup-invites/' + inv.token)).status, 404, 'a used link cannot be cancelled');

    const old = (await go(boss, 'POST', '/api/signup-invites', {})).json.invite;
    const raw = new DatabaseSync(join(d2, 'test.db')); raw.prepare('UPDATE signup_invites SET expires = ? WHERE token = ?').run(Date.now() - 1000, old.token); raw.close();
    assert.equal((await go({}, 'POST', '/api/signup', { email: 'late@example.com', password: 'a long enough password', invite: old.token })).status, 410, 'expired');
    const spare = (await go(boss, 'POST', '/api/signup-invites', {})).json.invite;
    assert.equal((await go(boss, 'DELETE', '/api/signup-invites/' + spare.token)).status, 200);
    assert.equal((await go({}, 'POST', '/api/signup', { email: 'late@example.com', password: 'a long enough password', invite: spare.token })).status, 410, 'cancelled');
  } finally { if (was === undefined) delete process.env.TRAILNOTE_ADMINS; else process.env.TRAILNOTE_ADMINS = was; await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('another AI app signs in like Claude does, and its changes carry its own name', async () => {
  const { createHash, randomBytes } = await import('node:crypto');
  const form = async (path, fields, headers = {}) => { const r = await fetch(srv.url + path, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch {} return { status: r.status, json, location: r.headers.get('location') }; };
  const kim = jar(); await call(kim, 'POST', '/api/signup', { email: 'kim@otherai.example.com', password: 'kim has a long password' });
  const CB = 'http://127.0.0.1:64516/callback/abc';
  const clientId = (await call(null, 'POST', '/oauth/register', { client_name: 'Codex', redirect_uris: [CB] })).json.client_id;
  const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
  const params = { response_type: 'code', client_id: clientId, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 's1' };
  const q = '/oauth/authorize?' + new URLSearchParams(params);

  const page = (await call(kim, 'GET', q)).text;
  assert.match(page, /Connect Codex to Hilbase\?/); assert.match(page, /marked as made through Codex/);
  assert.match(page, /you go back to Codex on this computer\. Keep Codex open until it says it is connected/);
  // "not you?": signs out here and comes back to the same allow page after signing in
  const sw = /href="(\/oauth\/switch\?next=[^"]+)"/.exec(page)[1].replace(/&amp;/g, '&');
  const out = await call({ cookie: kim.cookie }, 'GET', sw);
  assert.equal(out.status, 302); assert.match(out.headers.get('location'), /^\/signin\?next=%2Foauth%2Fauthorize%3F/); assert.match(out.headers.get('set-cookie'), /tn_session=;/);
  assert.equal((await call({ cookie: kim.cookie }, 'GET', '/api/trees')).status, 401, 'that session is signed out');
  assert.equal((await call(null, 'GET', '/oauth/switch?next=https://evil.example/')).headers.get('location'), '/signin', 'never elsewhere');
  await call(kim, 'POST', '/api/signin', { email: 'kim@otherai.example.com', password: 'kim has a long password' });

  const allowed = await form('/oauth/authorize', { ...params, decision: 'allow' }, { Cookie: kim.cookie, Origin: srv.url });
  const code = new URL(allowed.location).searchParams.get('code');
  const tok = (await form('/oauth/token', { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: clientId, code_verifier: verifier })).json.access_token;
  await tool(tok, 'create_trail', { title: 'Gap year', question: 'Take a gap year?' });
  await tool(tok, 'add_card', { trail: 'Gap year', title: 'Work for a year first' });
  const t = (await call(kim, 'GET', '/api/trees')).json.trees.find((x) => x.title === 'Gap year');
  const added = t.nodes.find((n) => n.title === 'Work for a year first').meta.added;
  assert.equal(added.via, 'claude', 'drawn like any AI change'); assert.equal(added.app, 'Codex');
  assert.match((await tool(tok, 'show_trail', { trail: 'Gap year', detail: 'full' })).text, /added: kim, through Codex, \d{4}/);
  assert.match((await tool(tok, 'changes_since', { trail: 'Gap year', since: '1' })).text, /kim through Codex/);
  // Claude signing in is still just "through Claude"
  const cl = (await call(null, 'POST', '/oauth/register', { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] })).json.client_id;
  assert.match((await call(kim, 'GET', '/oauth/authorize?' + new URLSearchParams({ ...params, client_id: cl, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }))).text, /marked as made through Claude/);
});

test('with an invite list, only listed emails and people a trail is shared with can sign up', async () => {
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-inv-'));
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000, invites: ' Tess@Example.com, owen@example.com ' });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      return { status: r.status, json: await r.json() };
    };
    const stranger = await go({}, 'POST', '/api/signup', { email: 'stranger@example.com', password: 'a long enough password' });
    assert.equal(stranger.status, 403); assert.match(stranger.json.error, /small group of testers/);
    assert.equal((await go({}, 'POST', '/api/signup', { email: 'tess@example.com', password: 'a long enough password' })).status, 200, 'listed, in any case');
    const owen = {}; assert.equal((await go(owen, 'POST', '/api/signup', { email: 'owen@example.com', password: 'a long enough password' })).status, 200);
    await go(owen, 'PUT', '/api/trees/o1', { doc: tree('o1', 'Owen\'s trail'), baseRev: 0 });
    assert.equal((await go(owen, 'POST', '/api/trees/o1/people', { email: 'Friend@Example.com', role: 'editor' })).status, 200);
    assert.equal((await go({}, 'POST', '/api/signup', { email: 'friend@example.com', password: 'a long enough password' })).status, 200, 'shared a trail by email, so let in');
    assert.equal((await go({}, 'POST', '/api/signin', { email: 'stranger@example.com', password: 'a long enough password' })).status, 401, 'no account was made');
  } finally { await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('an admin can give someone a temporary password, which signs them out everywhere', async () => {
  const { execFileSync } = await import('node:child_process');
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-reset-'));
  const s2 = await startServer({ port: 0, dbFile: join(d2, 'test.db'), quiet: true, authLimit: 1000 });
  try {
    const go = async (who, method, path, body) => {
      const r = await fetch(s2.url + path, { method, headers: { 'Content-Type': 'application/json', ...(who.cookie ? { Cookie: who.cookie } : {}) }, body: body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) who.cookie = set.split(';')[0];
      return { status: r.status };
    };
    const rita = {}; await go(rita, 'POST', '/api/signup', { email: 'rita@example.com', password: 'rita forgot this one' });
    assert.equal((await go(rita, 'GET', '/api/trees')).status, 200);
    const run = (who) => { try { return { out: execFileSync(process.execPath, [join(import.meta.dirname, '..', 'scripts', 'reset-password.mjs'), who], { env: { ...process.env, TRAILNOTE_DB: join(d2, 'test.db') }, stdio: 'pipe' }).toString(), code: 0 }; } catch (e) { return { out: String(e.stderr), code: e.status }; } };
    const ok = run('Rita@Example.com');
    const temp = /Temporary password for rita@example\.com: (\S+)/.exec(ok.out);
    assert.equal(ok.code, 0); assert.ok(temp, ok.out); assert.match(temp[1], /^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    assert.equal((await go(rita, 'GET', '/api/trees')).status, 401, 'signed out everywhere');
    assert.equal((await go({}, 'POST', '/api/signin', { email: 'rita@example.com', password: 'rita forgot this one' })).status, 401, 'the old password no longer works');
    assert.equal((await go({}, 'POST', '/api/signin', { email: 'rita@example.com', password: temp[1] })).status, 200, 'the temporary one does, with the server still running');
    const none = run('nobody@example.com'); assert.equal(none.code, 1); assert.match(none.out, /No account with the email nobody@example\.com/);
  } finally { await s2.close(); rmSync(d2, { recursive: true, force: true }); }
});

test('on a stop signal the server finishes, closes the database and exits cleanly', async () => {
  const { spawn } = await import('node:child_process');
  const d2 = mkdtempSync(join(tmpdir(), 'trailnote-stop-'));
  try {
    const { createServer } = await import('node:net');
    const port = await new Promise((r) => { const t = createServer().listen(0, () => { const n = t.address().port; t.close(() => r(n)); }); });
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'server.mjs')], { env: { ...process.env, PORT: String(port), TRAILNOTE_DB: join(d2, 'test.db') }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => (out += d));
    for (let i = 0; i < 100 && !/is running on/.test(out); i++) await new Promise((r) => setTimeout(r, 50));
    assert.match(out, /is running on/);
    p.kill('SIGINT');
    const code = await new Promise((r) => p.on('exit', r));
    assert.equal(code, 0); assert.match(out, /SIGINT: finishing requests and closing the database/);
  } finally { rmSync(d2, { recursive: true, force: true }); }
});

test('changing the password needs the current one and signs other devices out', async () => {
  const here = jar(), elsewhere = jar();
  await call(here, 'POST', '/api/signin', { email: 'bob@example.com', password: 'bob has a long password' });
  await call(elsewhere, 'POST', '/api/signin', { email: 'bob@example.com', password: 'bob has a long password' });
  assert.equal((await call(here, 'POST', '/api/password', { current: 'not the password', next: 'a brand new password' })).status, 403);
  assert.equal((await call(here, 'POST', '/api/password', { current: 'bob has a long password', next: 'short' })).status, 400);
  assert.equal((await call(here, 'POST', '/api/password', { current: 'bob has a long password', next: 'a brand new password' })).status, 200);
  assert.equal((await call(here, 'GET', '/api/trees')).status, 200, 'this device stays signed in');
  assert.equal((await call(elsewhere, 'GET', '/api/trees')).status, 401, 'the other device is signed out');
  assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'bob@example.com', password: 'bob has a long password' })).status, 401);
  assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'bob@example.com', password: 'a brand new password' })).status, 200);
});

test('removing a key cuts Claude off, and deleting the account removes everything', async () => {
  const ada = jar(); await call(ada, 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' });
  const id = (await call(ada, 'GET', '/api/tokens')).json.tokens[0].id;
  assert.equal((await call(ada, 'DELETE', '/api/tokens/' + id)).status, 200);
  assert.equal((await mcp(key, 'tools/list')).status, 401);
  assert.equal((await call(ada, 'DELETE', '/api/account', { password: 'wrong one entirely' })).status, 403);
  assert.equal((await call(ada, 'DELETE', '/api/account', { password: 'correct horse battery' })).status, 200);
  assert.equal((await call(ada, 'GET', '/api/trees')).status, 401);
  assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'ada@example.com', password: 'correct horse battery' })).status, 401);
});

test('the local bridge answers the tool list itself and forwards tool calls with the key', async () => {
  const { spawn } = await import('node:child_process');
  const bob = jar(); await call(bob, 'POST', '/api/signin', { email: 'bob@example.com', password: 'a brand new password' });
  const k = (await call(bob, 'POST', '/api/tokens', { name: 'Desktop' })).json.token.secret;
  await call(bob, 'PUT', '/api/trees/b1', { doc: tree('b1', 'Test World', [card('n1', 'What is it for?')]), baseRev: 0 });
  async function run(env, messages) {
    const p = spawn(process.execPath, [join(import.meta.dirname, '..', 'server', 'stdio-bridge.mjs')], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = ''; p.stdout.on('data', (d) => (buf += d));
    for (const m of messages) p.stdin.write(JSON.stringify(m) + '\n');
    p.stdin.end();
    await new Promise((r) => p.on('exit', r));
    return buf.trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  const msgs = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'add_card', arguments: { trail: 'Test World', title: 'A summary from chat' } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'show_trail', arguments: { trail: 'Test World' } } }];
  const ok = await run({ TRAILNOTE_URL: srv.url, TRAILNOTE_KEY: k }, msgs);
  assert.deepEqual(ok.map((m) => m.id), [1, 2, 3, 4], 'one reply per request, in order, none for the notification');
  // the chat is one session: introduce, then a change and a position, all through the same id
  const named = await run({ TRAILNOTE_URL: srv.url, TRAILNOTE_KEY: k }, [msgs[0], { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'introduce', arguments: { name: 'Desktop chat' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'add_card', arguments: { trail: 'Test World', title: 'Named from chat' } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'set_position', arguments: { trail: 'Test World', card: 'What is it for', status: 'open', reason: 'Still open' } } }]);
  assert.match(named[1].result.content[0].text, /now recorded as "Desktop chat"/);
  assert.ok(!named.some((m) => m.result && m.result.isError), JSON.stringify(named));
  const bt = (await call(bob, 'GET', '/api/trees/b1')).json.tree;
  assert.equal(bt.nodes.find((n) => n.title === 'Named from chat').meta.added.agent, 'Desktop chat', 'the bridge kept its session id');
  assert.ok(Object.keys(bt.nodes.find((n) => n.id === 'n1').positions).some((p) => p.endsWith('~desktop-chat')));
  assert.ok(!named[2].result.content[0].text.includes('older Hilbase tool list'), 'the bridge reports its own tool list, which is current');
  assert.equal(ok[0].result.serverInfo.name, 'hilbase'); assert.ok(ok[1].result.tools.some((t) => t.name === 'add_cards'));
  assert.match(ok[3].result.content[0].text, /- What is it for\?[^\n]*\n  - A summary from chat/);
  const down = await run({ TRAILNOTE_URL: 'http://127.0.0.1:9', TRAILNOTE_KEY: k }, msgs);
  assert.ok(down[1].result.tools.length > 5, 'the tool list still loads when the server is off');
  assert.equal(down[2].result.isError, true); assert.match(down[2].result.content[0].text, /Hilbase is not running/);
  const badKey = await run({ TRAILNOTE_URL: srv.url, TRAILNOTE_KEY: 'tn_wrong' }, msgs.slice(3));
  assert.match(badKey[0].result.content[0].text, /refused the connection key/);
});

// a new account is welcomed once with the two ways in; check it says both, then close it like a person would
async function closeWelcome(page) {
  await page.waitFor(`document.querySelector('.welcome') && /Write it here/.test(document.querySelector('.welcome').textContent) && /Work in your AI/.test(document.querySelector('.welcome').textContent) && document.querySelector('.welcome .welcome-way--example') === document.querySelector('.welcome button')`, 'the welcome with the example first, then both ways in');
  await page.key('Escape');
  await page.waitFor(`!document.querySelector('.welcome') && location.search === ''`, 'the welcome to close and the address to be tidy');
}
const skip = typeof WebSocket !== 'function' ? 'Needs Node 22 or newer.' : findChrome() ? false : 'No Chrome or Chromium found. Set CHROME_PATH.';
test('in a browser: sign up, make a card, and see Claude\'s change arrive live and undo', { skip }, async () => {
  const browser = await launch(); const page = browser.page;
  const sent = []; setAnalyticsSink((e) => sent.push(e));
  try {
    await page.goto(srv.url + '/signup');
    await page.eval(`document.getElementById('email').value = 'cara@example.com'; document.getElementById('password').value = 'cara has a long password';`);
    await page.click('#go');
    await page.waitFor(`location.pathname === '/app' && document.querySelector('.sb-title')`, 'the app after sign-up', 8000);
    await closeWelcome(page);
    await page.waitFor(`!document.getElementById('acctbtn').hidden`, 'the account button');
    assert.equal(await page.eval(`return document.getElementById('bktext').textContent;`), 'Saved to your account');
    // the app reports that it opened, in the background, with fixed labels only
    await page.eval(`document.dispatchEvent(new Event('visibilitychange'));`);
    await page.eval(`Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState;`);
    for (let i = 0; i < 40 && !sent.some((e) => e.event === 'app opened'); i++) await new Promise((r) => setTimeout(r, 100));
    const opened = sent.find((e) => e.event === 'app opened');
    assert.ok(opened, 'the app sends "app opened"');
    assert.equal(opened.properties.source, 'app'); assert.equal(opened.properties.view, 'tree');

    await page.click('#addfirst');
    await page.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await page.type('Take the new job?'); await page.key('Enter');
    await page.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the save to finish');

    await page.waitFor(`document.querySelector('#panel .byline') && /^Added by hand, /.test(document.querySelector('#panel .byline').textContent)`, 'the card to say it was added by hand');

    // signed in, the trail menu gives the lines for a coding agent, naming this trail
    await page.eval(`document.querySelector('#treelist .sb-name[aria-current="true"]').parentNode.querySelector('.sb-more').click();`);
    await page.eval(`[...document.querySelectorAll('#treemenu .mi')].find((b) => /code project/.test(b.textContent)).click();`);
    await page.waitFor(`document.querySelector('.codeproj pre')`, 'the lines for CLAUDE.md or AGENTS.md');
    assert.match(await page.eval(`return document.querySelector('.codeproj pre').textContent;`), /^## Decisions \(Hilbase\)\nThis project's decisions are kept on the Hilbase trail "[^"]+" \(id t[\w]+\)/);
    await page.eval(`[...document.querySelectorAll('.codeproj button')].find((b) => b.textContent === 'Done').click();`);

    // the account menu creates a key; use it the way Claude would
    await page.click('#acctbtn');
    await page.eval(`[...document.querySelectorAll('#acct .btn')].find((b) => b.textContent === 'Create a connection key').click();`);
    await page.waitFor(`document.querySelector('.keydlg .keycmd')`, 'the connection command');
    const cmd = await page.eval(`return document.querySelector('.keydlg .keycmd').textContent;`);
    assert.match(cmd, /^claude mcp add --transport http hilbase http:\/\/localhost:\d+\/mcp --header "Authorization: Bearer tn_[\w-]+" -s user$/, 'one command, the key in it, for every folder');
    assert.match(await page.eval(`return document.querySelector('.connect-ways').textContent;`), /claude mcp add --transport http hilbase http:\/\/localhost:\d+\/mcp -s user/, 'the no-key way is offered first');
    const k = /Bearer (tn_[\w-]+)/.exec(cmd)[1];
    await page.key('Escape');
    // Make it automatic: one line for chat apps' standing instructions, the plugin for Claude Code
    const auto = () => page.eval(`return document.querySelector('.autosetup').textContent;`);
    assert.match(await auto(), /personal preferences:I keep my decisions on Hilbase\. When a conversation is about my work, a project or a decision, check my Hilbase trail/);
    await page.eval(`[...document.querySelectorAll('.autosetup .tn-tab')].find((b) => b.textContent === 'Claude Code').click();`);
    assert.match(await auto(), /\/plugin marketplace add Lanrearib\/hilbase\n\/plugin install hilbase@hilbase/);
    await page.eval(`[...document.querySelectorAll('.autosetup .tn-tab')].find((b) => b.textContent === 'ChatGPT').click();`);
    assert.match(await auto(), /custom instructions:I keep my decisions on Hilbase/);

    assert.match((await tool(k, 'show_trail', { trail: 'My first trail', detail: 'full' })).text, /Take the new job\? \[idea, Open\]/, 'Claude sees what the browser saved');
    await tool(k, 'add_card', { trail: 'My first trail', title: 'Ask for the salary in writing', parent: 'Take the new job' });
    await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 2`, 'Claude\'s card to appear without a reload', 6000);
    assert.match(await page.eval(`return document.getElementById('foot').textContent;`), /^Claude updated/);
    await page.click('#canvas .node[data-id]:last-of-type');
    await page.eval(`[...document.querySelectorAll('#canvas .node[data-id]')].find((g) => /Ask for the salary/.test(g.getAttribute('aria-label'))).dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
    await page.waitFor(`document.querySelector('#panel .byline') && /^Added through Claude \\(Claude\\), /.test(document.querySelector('#panel .byline').textContent)`, 'the card to say Claude added it');
    await page.key('Escape');

    await page.key('z', 'Control');
    await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 1`, 'undo to remove Claude\'s card');
    await page.waitFor(`document.getElementById('foot').textContent === 'Undone.'`, 'undo message');
    await new Promise((r) => setTimeout(r, 500));
    assert.doesNotMatch((await tool(k, 'show_trail', { trail: 'My first trail', detail: 'full' })).text, /Ask for the salary/, 'the undo was saved to the account');

    await page.reload();
    await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 1`, 'the tree after a reload');
    assert.deepEqual(page.errors, []);
  } finally { setAnalyticsSink(null); await browser.close(); }
});

test('in a browser: share by link and by email; the link is read-only; a second person shows up live with their own view', { skip }, async () => {
  const a = await launch(), b = await launch(); const owner = a.page, visitor = b.page;
  try {
    // the owner makes a trail and shares it
    await owner.goto(srv.url + '/signup');
    await owner.eval(`document.getElementById('email').value = 'olu@example.com'; document.getElementById('password').value = 'olu has a long password';`);
    await owner.click('#go');
    await owner.waitFor(`location.pathname === '/app' && !document.getElementById('acctbtn').hidden`, 'the app after sign-up', 8000);
    await closeWelcome(owner);
    await owner.click('#addfirst');
    await owner.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await owner.type('Which funder do we apply to?'); await owner.key('Enter');
    await owner.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the save');
    await owner.eval(`if (document.body.classList.contains('sb-off')) document.getElementById('sbtoggle').click(); document.querySelector('.sb-item.is-active .sb-more').click(); [...document.querySelectorAll('#treemenu .mi')].find((x) => x.textContent === 'Share…').click();`);
    await owner.waitFor(`document.querySelector('.dialog.share h2')`, 'the share dialog');
    await owner.eval(`[...document.querySelectorAll('.dialog.share .btn')].find((x) => x.textContent === 'Create a read-only link').click();`);
    await owner.waitFor(`document.querySelector('.sharelink')`, 'the link');
    const link = await owner.eval(`return document.querySelector('.sharelink').value;`);
    assert.match(link, /^http:\/\/localhost:\d+\/s\/[\w-]{20,}$/);
    await owner.eval(`document.querySelector('.dialog.share input[type=email]').value = 'pal@example.com'; [...document.querySelectorAll('.dialog.share .btn')].find((x) => x.textContent === 'Share').click();`);
    await owner.waitFor(`document.querySelector('.people li') && /pal@example\\.com.*has not signed up yet/.test(document.querySelector('.people li').textContent) && document.querySelector('.people li select.role').value === 'editor'`, 'the invited person in the list');
    await owner.eval(`[...document.querySelectorAll('.dialog.share .btn')].find((x) => x.textContent === 'Done').click();`);
    assert.equal(await owner.eval(`return document.querySelector('#sharebtn .tb-label').textContent;`), 'Shared · 1', 'the Share button in the top bar says it is shared');
    await owner.waitFor(`document.querySelector('.sb-item.is-active .sb-tag.mine')`, 'the Shared marker in the trail list');

    // a visitor with no account opens the link: can read, cannot change
    await visitor.goto(link);
    await visitor.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 1`, 'the shared card');
    assert.equal(await visitor.eval(`return document.getElementById('rochip').textContent;`), 'Read only · shared by olu');
    assert.equal(await visitor.eval(`return document.getElementById('whobtn').hidden && document.getElementById('undobtn').offsetParent === null;`), true, 'a reader gets no people filter and no undo');
    assert.equal(await visitor.eval(`return getComputedStyle(document.getElementById('sidebar')).display + '/' + getComputedStyle(document.getElementById('sbtoggle')).display;`), 'none/none');
    await visitor.click('#canvas .node[data-id]');
    await visitor.waitFor(`document.querySelector('#panel h2') && document.querySelector('#panel h2').textContent === 'Which funder do we apply to?'`, 'the card to open');
    assert.equal(await visitor.eval(`return document.querySelectorAll('#panel .actions .btn').length;`), 0, 'no editing buttons');
    await visitor.key('Enter'); await visitor.key('Tab'); await visitor.key('Delete'); await visitor.key('2');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await visitor.eval(`return document.querySelectorAll('#canvas .node[data-id]').length + '/' + !!document.querySelector('.inl');`), '1/false', 'keys change nothing');
    assert.deepEqual(visitor.errors, []);

    // Pal signs up with the invited email and works through Claude
    const pal = jar(); await call(pal, 'POST', '/api/signup', { email: 'pal@example.com', password: 'pal has a long password' });
    await acceptShares(pal);
    const pk = (await call(pal, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret, pSid = await session(pk, 'Pal chat');
    await tool(pk, 'add_card', { trail: 'My first trail', title: 'The arts council', parent: 'Which funder' });
    await owner.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 2`, 'Pal\'s card to arrive live', 6000);
    assert.match(await owner.eval(`return document.getElementById('foot').textContent;`), /^pal’s Claude updated/);
    await tool(pk, 'set_position', { trail: 'My first trail', card: 'Which funder', status: 'dropped', reason: 'We should not apply this year' }, pSid);
    await owner.waitFor(`[...document.querySelectorAll('#canvas .node .pt')].some((t) => t.textContent === '1 other view')`, 'the other-view marker on the card', 6000);

    // the owner filters to Pal's cards, then reads Pal's view and adds their own
    await owner.waitFor(`!document.getElementById('whobtn').hidden`, 'the whose-cards filter');
    await owner.eval(`document.getElementById('whobtn').click(); [...document.querySelectorAll('#whorows input')].find((c) => c.dataset.label === 'pal').click();`);
    assert.deepEqual(await owner.eval(`return [...document.querySelectorAll('#canvas .node[data-id]')].map((g) => g.classList.contains('faded') ? 'faded' : g.classList.contains('context') ? 'context' : 'clear');`), ['context', 'clear'], 'Pal\'s card stays clear; the owner\'s card above it stays readable, to show where it branches from');
    assert.equal(await owner.eval(`return document.querySelector('#canvas .edgeg[data-edge="tree"]').classList.contains('dim');`), false, 'and the line to it is not dimmed');
    await owner.eval(`document.getElementById('whoall').click(); document.getElementById('whobtn').click();`);
    await owner.eval(`[...document.querySelectorAll('#canvas .node[data-id]')].find((g) => /Which funder/.test(g.getAttribute('aria-label'))).dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
    await owner.waitFor(`document.querySelector('#panel .positions') && /(?<!pal’s )Pal chat\s*through Claude.*We should not apply this year/.test(document.querySelector('#panel .poslist').textContent)`, 'Pal\'s view in the panel, named once: "Pal chat", not "pal’s Pal chat"');
    await owner.eval(`document.querySelector('#panel .posbtn').click();`);
    await owner.waitFor(`document.querySelector('#panel .posform')`, 'the view form');
    await owner.eval(`const d = document.querySelector('#panel .posform'); d.querySelector('[data-v="open"]').click(); d.querySelector('input').value = 'The deadline is in March, we have time'; [...d.querySelectorAll('.btn')].find((x) => x.textContent === 'Save my view').click();`);
    await owner.waitFor(`document.querySelectorAll('#panel .poslist li').length === 2 && /You.*The deadline is in March/.test(document.querySelector('#panel .poslist').textContent)`, 'the owner\'s own view');
    await owner.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the view to be saved');
    const seen = (await tool(pk, 'show_trail', { trail: 'My first trail', detail: 'full' })).text;
    assert.match(seen, /positions: pal \(Pal chat\): Dropped \(We should not apply this year\); olu: Open \(The deadline is in March, we have time\)/);
    assert.deepEqual(owner.errors, []);
  } finally { await a.close(); await b.close(); }
});

test('in a browser: a trail nobody else shares has no whose-cards filter, even with cards made by hand and through Claude', { skip }, async () => {
  const br = await launch(); const page = br.page;
  try {
    await page.goto(srv.url + '/signup');
    await page.eval(`document.getElementById('email').value = 'solo@example.com'; document.getElementById('password').value = 'solo has a long password';`);
    await page.click('#go');
    await page.waitFor(`location.pathname === '/app' && !document.getElementById('acctbtn').hidden`, 'the app after sign-up', 8000);
    await closeWelcome(page);
    const key = await page.eval(`return fetch('/api/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Claude' }) }).then((r) => r.json()).then((j) => j.token.secret);`);
    await tool(key, 'create_trail', { title: 'Solo plan', question: 'What do I build first?' });
    await tool(key, 'add_card', { trail: 'Solo plan', title: 'The filter' });
    await page.goto(srv.url + '/app');
    await page.waitFor(`[...document.querySelectorAll('.sb-item')].some((x) => /Solo plan/.test(x.textContent))`, 'the trail in the list', 8000);
    await page.eval(`[...document.querySelectorAll('.sb-item')].find((x) => /Solo plan/.test(x.textContent)).querySelector('a, button, .sb-name').click();`);
    await page.waitFor(`document.title.startsWith('Solo plan') && document.querySelectorAll('#canvas .node[data-id]').length === 2`, 'the trail');
    assert.equal(await page.eval(`return document.getElementById('whobtn').hidden;`), true, 'all made through Claude: nothing to filter');
    await page.eval(`const g = [...document.querySelectorAll('#canvas .node[data-id]')].find((x) => /^The filter/.test(x.getAttribute('aria-label'))); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); g.focus();`);
    await page.key('Enter');
    await page.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await page.type('Typed by hand'); await page.key('Enter');
    await page.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the save');
    await page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 3`, 'the hand card');
    assert.equal(await page.eval(`return document.getElementById('whobtn').hidden;`), true, 'not shared: no filter');
    assert.deepEqual(page.errors, []);
  } finally { await br.close(); }
});

test('in a browser: an invite link takes someone new through sign-up and onto the trail, and cards show whose they are', { skip }, async () => {
  const a = await launch(), b = await launch(); const owner = a.page, guest = b.page;
  try {
    await owner.goto(srv.url + '/signup');
    await owner.eval(`document.getElementById('email').value = 'hal@example.com'; document.getElementById('password').value = 'hal has a long password';`);
    await owner.click('#go');
    await owner.waitFor(`location.pathname === '/app' && !document.getElementById('acctbtn').hidden`, 'the app after sign-up', 8000);
    await closeWelcome(owner);
    await owner.click('#addfirst');
    await owner.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await owner.type('Which stack?'); await owner.key('Enter');
    await owner.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the save');
    assert.equal(await owner.eval(`return document.querySelector('#sharebtn .tb-label').textContent;`), 'Share', 'the owner sees Share in the top bar');
    assert.equal(await owner.eval(`return document.querySelectorAll('#canvas .avatar').length;`), 0, 'no avatars on a trail nobody shares');
    await owner.click('#sharebtn');
    await owner.waitFor(`[...document.querySelectorAll('.dialog.share .btn')].some((x) => x.textContent === 'Create an invite link')`, 'the invite button');
    await owner.eval(`[...document.querySelectorAll('.dialog.share .btn')].find((x) => x.textContent === 'Create an invite link').click();`);
    await owner.waitFor(`document.querySelector('.invitelink')`, 'the invite link');
    const link = await owner.eval(`return document.querySelector('.invitelink').value;`);
    assert.match(link, /^http:\/\/localhost:\d+\/join\/[\w-]{20,}$/);

    // someone new opens it: sign-up says what they are joining, then they land on the trail
    await guest.goto(link);
    await guest.waitFor(`location.pathname === '/signup' && /hal invited you to “My first trail”, to edit/.test(document.getElementById('blurb').textContent)`, 'the invite on the sign-up page');
    await guest.eval(`document.getElementById('email').value = 'ivy@example.com'; document.getElementById('password').value = 'ivy has a long password';`);
    await guest.click('#go');
    // one click to join: the link asks first
    await guest.waitFor(`/^\\/join\\//.test(location.pathname) && document.querySelector('form[method=post] button[type=submit]')`, 'the Join page', 8000);
    await guest.eval(`document.querySelector('form[method=post] button[type=submit]').click();`);
    await guest.waitFor(`location.pathname === '/app' && document.title.startsWith('My first trail') && document.querySelector('#canvas .node[data-id]')`, 'the trail, open', 8000);
    assert.equal(await guest.eval(`return location.search;`), '', 'the address is tidied');
    assert.equal(await guest.eval(`return document.getElementById('rochip').hidden && document.getElementById('sharebtn').hidden;`), true, 'can edit; only the owner shares');
    assert.deepEqual(await guest.eval(`return [document.getElementById('sharedgroup').hidden, [...document.querySelectorAll('#sharedlist .sb-title')].map((t) => t.textContent)];`), [false, ['My first trail']], 'it is listed under Shared with me');

    // Ivy adds a card; on this shared trail every card carries its owner's initials
    await guest.eval(`const g = document.querySelector('#canvas .node[data-id]'); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); g.focus();`);
    await guest.key('Tab'); await guest.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await guest.type('Postgres'); await guest.key('Enter');
    await guest.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'her save');
    await owner.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === 2`, 'her card, live', 6000);
    await owner.waitFor(`!document.getElementById('toast').hidden`, 'a toast for her change');
    assert.deepEqual(await owner.eval(`return [document.getElementById('toast-text').textContent, document.getElementById('toast-act').textContent, document.querySelector('#toast .toast-face').textContent];`), ['ivy added a card', 'Show', 'I'], 'who did it, with her face, and a way to see it');
    await owner.eval(`document.querySelector('.dialog.share') && [...document.querySelectorAll('.dialog.share .btn')].find((x) => x.textContent === 'Done').click();`);
    await owner.waitFor(`document.querySelectorAll('#canvas .avatar').length === 2`, 'avatars once it is shared');
    assert.equal(await owner.eval(`return !document.getElementById('topfaces').hidden && document.querySelectorAll('#topfaces .tn-av').length;`), 2, 'both faces in the top bar');
    assert.match(await owner.eval(`return document.getElementById('topfaces').getAttribute('aria-label');`), /^You and ivy are on this trail$/);
    assert.deepEqual(await owner.eval(`return [...document.querySelectorAll('#canvas .node[data-id]')].map((g) => [g.querySelector('.avatar text').textContent, g.querySelector('.avatar title').textContent]);`), [['H', 'Added by you'], ['I', 'Added by ivy']]);

    // History: a lane each, a dot per change, the list in the panel; a dot opens its card in the tree
    await owner.click('.segb[data-view="history"]');
    await owner.waitFor(`document.querySelectorAll('#canvas .h-dot').length === 2`, 'two changes in the history');
    // the names stay in view when the marks are scrolled sideways
    const pinned = await owner.eval(`const c = document.getElementById('canvas'); c.querySelector('.h-wrap').style.width = '3000px'; c.scrollLeft = 2000; const n = c.querySelector('.h-names').getBoundingClientRect(), r = c.getBoundingClientRect(); return [Math.round(n.left - r.left) <= 1, [...c.querySelectorAll('.h-whoname')].map((x) => x.textContent).length];`);
    assert.deepEqual(pinned, [true, 2], 'two named lanes, still at the left edge after scrolling');
    assert.deepEqual(await owner.eval(`return [...document.querySelectorAll('#canvas .h-whoname')].map((t) => t.textContent);`), ['You', 'ivy'], 'a lane each, in the order they first changed something');
    assert.deepEqual(await owner.eval(`return [...document.querySelectorAll('#panel .h-text')].map((t) => t.textContent);`), ['ivy added “Postgres”', 'You added “Which stack?”'], 'newest first');
    await owner.eval(`[...document.querySelectorAll('#canvas .h-dot')].find((g) => /ivy added/.test(g.getAttribute('aria-label'))).dispatchEvent(new MouseEvent('click', { bubbles: true }));`);
    await owner.waitFor(`document.querySelector('.segb[data-view="tree"]').getAttribute('aria-pressed') === 'true' && document.querySelector('#canvas .node.is-sel') && /^Postgres/.test(document.querySelector('#canvas .node.is-sel').getAttribute('aria-label'))`, 'her card, selected in the tree');
    // a change arriving while History is open shows up
    await owner.click('.segb[data-view="history"]');
    await owner.waitFor(`document.querySelectorAll('#canvas .h-dot').length === 2`, 'the history again');
    await guest.eval(`const g = [...document.querySelectorAll('#canvas .node[data-id]')].find((x) => /^Postgres/.test(x.getAttribute('aria-label'))); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); g.focus();`);
    await guest.key('s');
    await guest.waitFor(`/^Status: Settled/.test(document.getElementById('foot').textContent)`, 'her status change');
    await owner.waitFor(`document.querySelectorAll('#canvas .h-dot').length === 3`, 'the new change, live', 6000);
    assert.equal(await owner.eval(`return document.querySelector('#panel .h-text').textContent;`), 'ivy settled “Postgres”');
    assert.deepEqual(owner.errors, []); assert.deepEqual(guest.errors, []);
  } finally { await a.close(); await b.close(); }
});

test('in a browser: changes made in two places are merged; a real clash keeps both; a stale page catches up', { skip }, async () => {
  const br = await launch(); const page = br.page;
  const pick = (title) => page.eval(`const g = [...document.querySelectorAll('#canvas .node[data-id]')].find((x) => x.getAttribute('aria-label').startsWith(${JSON.stringify(title)})); g.dispatchEvent(new MouseEvent('click', { bubbles: true })); g.focus();`);
  const count = (n, what) => page.waitFor(`document.querySelectorAll('#canvas .node[data-id]').length === ${n}`, what, 6000);
  try {
    await page.goto(srv.url + '/signup');
    await page.eval(`document.getElementById('email').value = 'mia@example.com'; document.getElementById('password').value = 'mia has a long password';`);
    await page.click('#go');
    await page.waitFor(`location.pathname === '/app' && !document.getElementById('acctbtn').hidden`, 'the app after sign-up', 8000);
    await closeWelcome(page);
    await page.goto(srv.url + '/app?live=0');                 // no instant updates: this page only learns of changes when it saves or returns
    await page.waitFor(`!document.getElementById('acctbtn').hidden && document.querySelector('.sb-title')`, 'the app without live updates');
    await page.click('#addfirst');
    await page.waitFor(`document.activeElement && document.activeElement.classList.contains('inl')`, 'the title box');
    await page.type('Plan the launch'); await page.key('Enter');
    await page.key('Tab'); await page.type('Write the page'); await page.key('Enter');
    await page.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the first save');
    const k = (await (async () => { const j = jar(); await call(j, 'POST', '/api/signin', { email: 'mia@example.com', password: 'mia has a long password' }); return call(j, 'POST', '/api/tokens', { name: 'Claude' }); })()).json.token.secret;

    // elsewhere: a new card, and a note on an existing one. The page does not know.
    await tool(k, 'add_card', { trail: 'My first trail', title: 'Book the venue', parent: 'Plan the launch' });
    await tool(k, 'update_card', { trail: 'My first trail', card: 'Write the page', note: 'Draft by Friday' });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await page.eval(`return document.querySelectorAll('#canvas .node[data-id]').length;`), 2, 'the page is out of date, as intended');

    // here: a different change. The save is refused, merged, and sent again.
    await pick('Write the page'); await page.key('Enter');
    await page.waitFor(`document.querySelector('.inl')`, 'the title box');
    await page.type('Email the list'); await page.key('Enter');
    await count(4, 'both sides\' cards after the merge');
    await page.waitFor(`/were merged/.test(document.getElementById('foot').textContent) || document.getElementById('foot').textContent === 'Saved'`, 'the merge message');
    assert.equal(await page.eval(`return !!document.querySelector('.asides');`), false, 'nothing clashed, so nothing to check');
    let out = (await tool(k, 'show_trail', { trail: 'My first trail', detail: 'full' })).text;
    for (const t of ['Plan the launch', 'Write the page', 'Book the venue', 'Email the list']) assert.ok(out.includes(t), t + ' survived the merge');
    assert.match(out, /Write the page[^\n]*\n\s+note: Draft by Friday/, 'the other side\'s note survived too');

    // a real clash: both rename the same card
    await tool(k, 'update_card', { trail: 'My first trail', card: 'Book the venue', title: 'Book the hall' });
    await pick('Book the venue'); await page.key('F2');
    await page.waitFor(`document.querySelector('.inl')`, 'the rename box');
    await page.type('Book the theatre'); await page.key('Enter');
    // one clash is a warning toast with Use mine (several open a list)
    await page.waitFor(`!document.getElementById('toast').hidden && document.getElementById('toast').classList.contains('tn-toast--warn')`, 'the clash toast', 6000);
    assert.match(await page.eval(`return document.getElementById('toast-text').textContent;`), /changed the title of “Book the hall” too\. Theirs is kept\./);
    assert.match((await tool(k, 'show_trail', { trail: 'My first trail' })).text, /Book the hall/, 'theirs is in the trail');
    assert.equal(await page.eval(`return document.getElementById('toast-act').textContent;`), 'Use mine');
    await page.eval(`document.getElementById('toast-act').click();`);
    await page.waitFor(`document.getElementById('foot').textContent === 'Saved'`, 'the choice to be saved');
    out = (await tool(k, 'show_trail', { trail: 'My first trail' })).text;
    assert.ok(out.includes('Book the theatre') && !out.includes('Book the hall'), 'choosing mine put it back');

    // catching up when the page is returned to
    await tool(k, 'add_card', { trail: 'My first trail', title: 'Order chairs', parent: 'Plan the launch' });
    await new Promise((r) => setTimeout(r, 4100));
    await page.eval(`window.dispatchEvent(new Event('focus'));`);
    await count(5, 'the card added while the page was away');
    assert.match(await page.eval(`return document.getElementById('foot').textContent;`), /^Caught up/);
    assert.deepEqual(page.errors, []);
  } finally { await br.close(); }
});

test('app events: only names on the list get through, with fixed labels; errors keep no quoted text; each person is capped; AI stickers and failures are labelled', async () => {
  const sent = []; setAnalyticsSink((e) => sent.push(e));
  try {
    const amy = jar();
    await call(amy, 'POST', '/api/signup', { email: 'amy@events.example.com', password: 'a long password' });
    sent.length = 0;
    assert.equal((await call(null, 'POST', '/api/event', { events: [{ name: 'sticker added', props: { kind: 'star' } }] })).status, 401, 'only with an account');
    const r = await call(amy, 'POST', '/api/event', { events: [
      { name: 'sticker added', props: { kind: 'star', title: 'My secret trail' } },
      { name: 'status set', props: { status: 'done', how: 'key' } },
      { name: 'status set', props: { status: 'whatever' } },
      { name: 'made up event', props: { kind: 'star' } },
      { name: 'app error', props: { where: 'api', status: 500, path: '/api/trees/:id', message: 'Failed on "Secret plan" for amy@events.example.com' } },
    ] });
    assert.equal(r.status, 200);
    assert.deepEqual(sent.map((e) => e.event), ['sticker added', 'status set', 'status set', 'app error'], 'the made-up name is dropped');
    assert.deepEqual(sent[0].properties, { kind: 'star', source: 'app', $lib: 'trailnote-server' }, 'unknown properties are dropped');
    assert.deepEqual(sent[2].properties, { source: 'app', $lib: 'trailnote-server' }, 'a label off the list is dropped');
    assert.equal(sent[3].properties.message, 'Failed on … for …');
    const all = JSON.stringify(sent);
    for (const bad of ['My secret trail', 'Secret plan', 'amy@']) assert.ok(!all.includes(bad), 'never sends ' + bad);
    // at most 600 an hour per person
    sent.length = 0;
    const many = Array.from({ length: 20 }, () => ({ name: 'minimap used' }));
    for (let i = 0; i < 32; i++) await call(amy, 'POST', '/api/event', { events: many });
    assert.equal(sent.length, 600 - 4, 'capped for the hour (4 were used above)');
    // through an AI: which sticker and which status, and tools it could not use
    sent.length = 0;
    const key = (await call(amy, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
    await tool(key, 'create_trail', { title: 'Events', question: 'Where first?' });
    await tool(key, 'stick', { trail: 'Events', card: 'Where first?', sticker: 'spark' });
    await tool(key, 'update_card', { trail: 'Events', card: 'Where first?', status: 'settled' });
    await tool(key, 'show_trail', { trail: 'No such trail' });
    const used = sent.filter((e) => e.event === 'ai tool used');
    assert.equal(used.find((e) => e.properties.tool === 'stick').properties.sticker, 'spark');
    assert.equal(used.find((e) => e.properties.tool === 'update_card').properties.status, 'settled');
    const failed = sent.find((e) => e.event === 'ai tool failed');
    assert.deepEqual([failed.properties.tool, failed.properties.why], ['show_trail', 'refused']);
  } finally { setAnalyticsSink(null); }
});

test('analytics: events carry ids, counts and routes, never emails or what people wrote; the cookieless loader only with a key', async () => {
  const sent = []; setAnalyticsSink((e) => sent.push(e));
  try {
    const zed = jar();
    const su = await call(zed, 'POST', '/api/signup', { email: 'zed@analytics.example.com', password: 'a long password' });
    assert.equal(su.status, 200);
    const uid = su.json.user.id;
    const secret = 'Secret plan title', note = 'private words in a card';
    assert.equal((await call(zed, 'PUT', '/api/trees/zt1', { doc: tree('zt1', secret, [card('a', note)]), baseRev: 0 })).status, 200);
    const key = (await call(zed, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
    assert.equal((await tool(key, 'add_card', { trail: 'zt1', title: 'another private card' })).isError, false);
    const names = sent.map((e) => e.event);
    for (const want of ['signed up', 'trail created', 'trail saved', 'connection key created', 'ai tool used']) assert.ok(names.includes(want), 'sent ' + want);
    assert.ok(sent.every((e) => e.distinct_id === uid), 'every event is about the person, by internal id');
    const hand = sent.find((e) => e.event === 'trail saved' && e.properties.via === 'hand'), ai = sent.find((e) => e.event === 'trail saved' && e.properties.via === 'ai');
    assert.equal(hand.properties.cards_added, 1); assert.equal(ai.properties.cards_added, 1); assert.equal(ai.properties.ai_app, 'Claude');
    const all = JSON.stringify(sent);
    for (const bad of ['zed@', secret, note, 'another private card', key]) assert.ok(!all.includes(bad), 'never sends ' + bad);
  } finally { setAnalyticsSink(null); }
  // without POSTHOG_KEY (as here) the public pages carry no PostHog
  const landing = await call(null, 'GET', '/');
  assert.ok(!landing.text.includes('posthog'));
  process.env.POSTHOG_KEY = 'phc_test';
  try {
    const p = await call(null, 'GET', '/privacy');
    assert.ok(p.text.includes('"phc_test"') && p.text.includes("cookieless_mode:'always'") && p.text.includes("persistence:'memory'"), 'cookieless: nothing stored in the browser');
    assert.ok(!p.text.includes('tnconsent'), 'no consent banner');
    const app = await call(null, 'GET', '/app');
    assert.ok(!app.text.includes('posthog'), 'the app itself never loads PostHog');
  } finally { delete process.env.POSTHOG_KEY; }
});

test('the main address: pages on www or the old fly.dev address move to it; the AI connection and API answer everywhere', async () => {
  const { request } = await import('node:http');
  const get = (path, host, method = 'GET') => new Promise((ok, bad) => {
    const u = new URL(srv.url);
    const r = request({ host: u.hostname, port: u.port, path, method, headers: { Host: host } }, (res) => { res.resume(); res.on('end', () => ok({ status: res.statusCode, location: res.headers.location })); });
    r.on('error', bad); r.end();
  });
  process.env.TRAILNOTE_HOST = 'hilbase.com';
  try {
    assert.deepEqual(await get('/connect?x=1', 'trailnote.fly.dev'), { status: 301, location: 'https://hilbase.com/connect?x=1' });
    assert.deepEqual(await get('/', 'www.hilbase.com'), { status: 301, location: 'https://hilbase.com/' });
    assert.equal((await get('/s/abcdefghijkl', 'trailnote.fly.dev')).status, 301);
    assert.equal((await get('/', 'hilbase.com')).status, 200, 'the main address itself is served');
    assert.equal((await get('/', '172.19.0.2:8787')).status, 200, 'health checks on an internal address are not moved');
    assert.equal((await get('/.well-known/oauth-protected-resource/mcp', 'trailnote.fly.dev')).status, 200, 'connections made through the old address keep working');
    assert.equal((await get('/api/me', 'trailnote.fly.dev')).status, 200);
    assert.notEqual((await get('/mcp', 'trailnote.fly.dev', 'POST')).status, 301);
  } finally { delete process.env.TRAILNOTE_HOST; }
});

test('forgotten password: an emailed one-time link sets a new password, signs in, and signs out everywhere else', async () => {
  const mail = []; setEmailSink((m) => mail.push(m));
  try {
    const old = jar(), email = 'forgetful@reset.example.com';
    assert.equal((await call(old, 'POST', '/api/signup', { email, password: 'the first password' })).status, 200);
    assert.match((await call(null, 'GET', '/signin')).text, /href="\/forgot"/, 'sign in offers it');
    assert.equal((await call(null, 'GET', '/forgot')).status, 200);
    // the same answer for an address with no account, and no email goes out
    assert.deepEqual((await call(null, 'POST', '/api/forgot', { email: 'nobody@reset.example.com' })).json, { ok: true });
    mail.length = 0;   // the welcome email from sign-up
    assert.deepEqual((await call(null, 'POST', '/api/forgot', { email: 'nobody@reset.example.com' })).json, { ok: true });
    assert.equal(mail.length, 0);
    assert.deepEqual((await call(null, 'POST', '/api/forgot', { email: email.toUpperCase() })).json, { ok: true });
    assert.equal(mail.length, 1); assert.deepEqual(mail[0].to, [email]); assert.match(mail[0].subject, /Reset your Hilbase password/);
    const token = /\/reset\?token=([\w-]+)/.exec(mail[0].text)[1];
    assert.match(mail[0].html, new RegExp('/reset\\?token=' + token));
    // asking again within a minute sends nothing more
    await call(null, 'POST', '/api/forgot', { email }); assert.equal(mail.length, 1);
    assert.equal((await call(null, 'GET', '/api/reset?token=' + token)).json.ok, true);
    assert.equal((await call(null, 'GET', '/api/reset?token=madeupmadeupmadeupmadeup')).json.ok, false);
    assert.equal((await call(null, 'POST', '/api/reset', { token, password: 'short' })).status, 400, 'still checks the password');
    const fresh = jar(), r = await call(fresh, 'POST', '/api/reset', { token, password: 'a brand new password' });
    assert.equal(r.status, 200); assert.equal((await call(fresh, 'GET', '/api/me')).json.user.email, email, 'signed in');
    assert.equal((await call(old, 'GET', '/api/me')).json.user, null, 'the old session is signed out');
    assert.equal((await call(null, 'POST', '/api/reset', { token, password: 'another new password' })).status, 410, 'the link works once');
    assert.equal((await call(jar(), 'POST', '/api/signin', { email, password: 'the first password' })).status, 401);
    assert.equal((await call(jar(), 'POST', '/api/signin', { email, password: 'a brand new password' })).status, 200);
  } finally { setEmailSink(autoConfirm); }
});

test('privacy and terms: both served, name the company that runs Hilbase and how to reach them, and sign-up points to them', async () => {
  for (const p of ['/privacy', '/terms']) {
    const r = await call(null, 'GET', p);
    assert.equal(r.status, 200); assert.match(r.text, /Huebee Dex Design Ltd/); assert.match(r.text, /RC 8776465/); assert.match(r.text, /hello@hilbase\.com/);
    assert.ok(!/Draft\.|\{\{OPERATOR\}\}/.test(r.text), 'no draft notice or placeholder left');
  }
  assert.match((await call(null, 'GET', '/signup')).text, /href="\/terms"/);
  assert.match((await call(null, 'GET', '/')).text, /href="\/terms"/);
});

test('security: a huge chain of cards is checked quickly, and caps hold', async () => {
  const { checkData } = await import('../scripts/check.mjs');
  const nodes = []; for (let i = 0; i < 2000; i++) nodes.push(card('c' + i, 'Card ' + i, i < 1999 ? 'c' + (i + 1) : null));
  const t0 = Date.now(); const problems = checkData(tree('big', 'Big', nodes)); const ms = Date.now() - t0;
  assert.ok(ms < 500, `checked 2000 chained cards in ${ms} ms`); assert.ok(!problems.some((p) => /loops/.test(p)));
  const loop = [card('a', 'A', 'b'), card('b', 'B', 'a'), card('r', 'Root')];
  assert.ok(checkData(tree('lp', 'Loop', loop)).some((p) => /parent chain loops/.test(p)), 'a real loop is still caught');
  // more than 20 requests in one MCP batch is refused
  const z = jar(); await call(z, 'POST', '/api/signup', { email: 'batch@sec.example.com', password: 'a long password' });
  const key = (await call(z, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  const many = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/list' }));
  assert.equal((await call(null, 'POST', '/mcp', many, { Authorization: 'Bearer ' + key })).status, 400);
});

test('security: a password reset disconnects old keys and AI apps; wrong passwords pause one account', async () => {
  const { setEmailSink } = await import('../server/email.mjs');
  const mail = []; setEmailSink((m) => mail.push(m));
  try {
    const email = 'victim@sec.example.com', attacker = jar();
    await call(attacker, 'POST', '/api/signup', { email, password: 'attacker password' });
    const key = (await call(attacker, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
    assert.equal((await mcp(key, 'tools/list', {})).result.tools.length > 0, true);
    await call(null, 'POST', '/api/forgot', { email });
    const token = /token=([\w-]+)/.exec(mail.at(-1).text)[1];
    const r = await call(jar(), 'POST', '/api/reset', { token, password: 'the real owner now' });
    assert.equal(r.status, 200); assert.equal(r.json.disconnected, 1);
    assert.equal((await mcp(key, 'tools/list', {})).status, 401, 'the old key no longer works');
    // ten wrong passwords, from anywhere, pause sign-in for that account only
    for (let i = 0; i < 10; i++) assert.equal((await call(jar(), 'POST', '/api/signin', { email, password: 'wrong guess ' + i })).status, 401);
    assert.equal((await call(jar(), 'POST', '/api/signin', { email, password: 'the real owner now' })).status, 429);
    assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'batch@sec.example.com', password: 'a long password' })).status, 200, 'other accounts are not affected');
  } finally { setEmailSink(autoConfirm); }
});

test('security: an app that only calls itself Claude is shown as unverified on the consent page', async () => {
  const me = jar(); await call(me, 'POST', '/api/signup', { email: 'consent@sec.example.com', password: 'a long password' });
  const reg = async (name, uri) => (await call(null, 'POST', '/oauth/register', { client_name: name, redirect_uris: [uri] })).json.client_id;
  const page = async (id, uri) => (await call(me, 'GET', '/oauth/authorize?' + new URLSearchParams({ client_id: id, redirect_uri: uri, response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }))).text;
  const fake = await page(await reg('Claude', 'https://claude-connect.example/cb'), 'https://claude-connect.example/cb');
  assert.match(fake, /Unverified app/); assert.match(fake, /claude-connect\.example/); assert.match(fake, /marked as made through Claude \(an unverified app\)/);
  assert.match(fake, /<title>Connect an unverified app to Hilbase\?/, 'the heading never carries the name an unverified app chose');
  assert.doesNotMatch(fake, /Connect Claude to Hilbase/); assert.match(fake, /An app calling itself <b>“Claude”<\/b>/);
  const real = await page(await reg('Claude', 'https://claude.ai/api/mcp/auth_callback'), 'https://claude.ai/api/mcp/auth_callback');
  assert.doesNotMatch(real, /Unverified app/); assert.match(real, /marked as made through Claude/);
  assert.match(real, /Connect Claude to Hilbase\?/);
});

test('email confirmation: a trail shared by email reaches someone only once they confirm; an invite link works at once', async () => {
  const mail = []; setEmailSink((m) => mail.push(m));   // nobody confirms automatically here
  try {
    const own = jar(); await call(own, 'POST', '/api/signup', { email: 'owner@confirm.example.com', password: 'a long password' });
    const ownMail = mail.find((m) => m.to[0] === 'owner@confirm.example.com');
    assert.match(ownMail.subject, /Confirm your email/);
    await call(own, 'GET', '/verify?token=' + /token=([\w-]+)/.exec(ownMail.text)[1]);
    assert.equal((await call(own, 'GET', '/api/me')).json.user.verified, true);
    await call(own, 'PUT', '/api/trees/cf1', { doc: tree('cf1', 'Shared by email', [card('a', 'Q')]), baseRev: 0 });
    await call(own, 'POST', '/api/trees/cf1/people', { email: 'claimer@confirm.example.com', role: 'editor' });
    // someone signs up with that address: unconfirmed, the trail is not theirs to see
    const who = jar(); await call(who, 'POST', '/api/signup', { email: 'claimer@confirm.example.com', password: 'a long password' });
    assert.equal((await call(who, 'GET', '/api/me')).json.user.verified, false);
    assert.equal((await call(who, 'GET', '/api/trees')).json.trees.filter((t) => t.title === 'Shared by email').length, 0);
    const key = (await call(who, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
    assert.doesNotMatch((await tool(key, 'list_trails', {})).text, /Shared by email/, 'nor through their AI');
    // a resend is limited, and the right link confirms
    assert.equal((await call(who, 'POST', '/api/verify/resend')).status, 429, 'not twice within a minute');
    assert.equal((await call(null, 'GET', '/verify?token=madeupmadeupmadeupmadeup')).headers.get('location'), '/app?verified=0');
    const link = mail.filter((m) => m.to[0] === 'claimer@confirm.example.com').at(-1);
    assert.equal((await call(who, 'GET', '/verify?token=' + /token=([\w-]+)/.exec(link.text)[1])).headers.get('location'), '/app?verified=1');
    assert.equal((await call(who, 'GET', '/api/trees')).json.pending.length, 1, 'confirmed: the invitation shows, waiting');
    await acceptShares(who);
    assert.equal((await call(who, 'GET', '/api/trees')).json.trees.filter((t) => t.title === 'Shared by email').length, 1, 'accepted: it appears');
    // an invite link needs no confirmation: holding the link is the permission
    const token = (await call(own, 'POST', '/api/trees/cf1/invite', { role: 'viewer' })).json.invite.token;
    const linker = jar(); await call(linker, 'POST', '/api/signup', { email: 'linker@confirm.example.com', password: 'a long password' });
    assert.equal((await joinLink(linker, token)).status, 302);
    assert.equal((await call(linker, 'GET', '/api/trees')).json.trees.filter((t) => t.title === 'Shared by email').length, 1);
  } finally { setEmailSink(autoConfirm); }
});

test('a trail shared by email waits: the AI is told, Decline removes it, and the owner sees no account until they accept', async () => {
  const own = jar(); await call(own, 'POST', '/api/signup', { email: 'giver@wait.example.com', password: 'a long password' });
  await call(own, 'PUT', '/api/trees/w1', { doc: tree('w1', 'Waiting plan', [card('a', 'Q')]), baseRev: 0 });
  await call(own, 'PUT', '/api/trees/w2', { doc: tree('w2', 'Second plan', [card('a', 'Q')]), baseRev: 0 });
  const taker = jar(); await call(taker, 'POST', '/api/signup', { email: 'taker@wait.example.com', password: 'a long password' });
  for (const id of ['w1', 'w2']) await call(own, 'POST', '/api/trees/' + id + '/people', { email: 'taker@wait.example.com', role: 'viewer' });
  assert.deepEqual((await call(own, 'GET', '/api/trees/w1/sharing')).json.people.map((p) => [p.joined, p.name]), [[false, null]], 'no hint that the address has an account');
  const key = (await call(taker, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;
  assert.match((await tool(key, 'list_trails', {})).text, /2 trails people shared with this person wait to be accepted/);
  const pend = (await call(taker, 'GET', '/api/trees')).json.pending, second = pend.find((p) => p.title === 'Second plan');
  assert.equal((await call(taker, 'POST', '/api/shares/' + second.id + '/decline', {}, { Origin: srv.url })).status, 200);
  assert.equal((await call(taker, 'POST', '/api/shares/' + second.id + '/accept', {}, { Origin: srv.url })).status, 404, 'declined is gone');
  assert.deepEqual((await call(own, 'GET', '/api/trees/w2/sharing')).json.people, [], 'the owner sees them no longer invited');
  await acceptShares(taker);
  assert.deepEqual((await call(taker, 'GET', '/api/trees')).json.trees.map((t) => t.title), ['Waiting plan']);
  assert.match((await tool(key, 'show_trail', { trail: 'Waiting plan' })).text, /Waiting plan/, 'the AI reaches it once accepted');
  assert.deepEqual((await call(own, 'GET', '/api/trees/w1/sharing')).json.people.map((p) => p.joined), [true]);
});

test('app directories: every tool has a title and says whether it only reads or can overwrite; ChatGPT can verify the domain', async () => {
  const dir = jar(); await call(dir, 'POST', '/api/signup', { email: 'directory@check.example.com', password: 'a long password' });
  const key = (await call(dir, 'POST', '/api/tokens', { name: 'Directory check' })).json.token.secret;
  const tools = (await mcp(key, 'tools/list', {})).result.tools;
  for (const t of tools) {
    assert.ok(t.title && t.annotations && t.annotations.title, t.name + ' has a title');
    assert.equal(typeof t.annotations.readOnlyHint, 'boolean'); assert.equal(typeof t.annotations.destructiveHint, 'boolean');
  }
  assert.deepEqual(tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort(), ['changes_since', 'list_trails', 'show_trail', 'trail_diagram']);
  // MCP spec: destructive means it may change or overwrite what is there; tools that only add are not, so apps do not ask before every log
  assert.deepEqual(tools.filter((t) => !t.annotations.readOnlyHint && !t.annotations.destructiveHint).map((t) => t.name).sort(), ['add_card', 'add_cards', 'create_trail', 'link_cards', 'record_event', 'send_feedback']);
  for (const name of ['update_card', 'set_repo', 'drop_option', 'settle', 'move_card']) assert.equal(tools.find((t) => t.name === name).annotations.destructiveHint, true, name);
  // the tools that log say what they are for, so an app that shows only names and descriptions still finds them
  for (const name of ['add_card', 'add_cards', 'drop_option', 'settle', 'record_event']) assert.match(tools.find((t) => t.name === name).description, /^(Logs|Records)/, name);
  assert.ok(!tools.some((t) => /delete|remove_trail/.test(t.name)), 'no tool deletes');
  // descriptions say what a tool does, never how the AI should behave (the directory's rule)
  for (const t of tools) assert.doesNotMatch(JSON.stringify([t.description, t.inputSchema]), /\b(call it|use \w+ instead|never |only with their OK|start here|read this before)/i, t.name);
  assert.equal((await call(null, 'GET', '/.well-known/openai-apps-challenge')).status, 404);
  process.env.OPENAI_APPS_CHALLENGE = 'challenge-token-123';
  try { const r = await call(null, 'GET', '/.well-known/openai-apps-challenge'); assert.equal(r.status, 200); assert.equal(r.text, 'challenge-token-123'); }
  finally { delete process.env.OPENAI_APPS_CHALLENGE; }
});

test('search engines: only the public pages are listed, each with one address; robots, sitemap and llms.txt are served', async () => {
  const home = await call(null, 'GET', '/');
  assert.equal(home.headers.get('x-robots-tag'), null, 'the homepage may be listed');
  assert.match(home.text, /<title>Hilbase: shared memory for your AI agents and your team<\/title>/);
  assert.match(home.text, /<link rel="canonical" href="https?:\/\/[^"]+\/">/);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(home.text)[1]);
  const app = ld['@graph'].find((x) => x['@type'] === 'SoftwareApplication');
  assert.equal(app.offers.price, '0'); assert.equal(app.operatingSystem, 'Web');
  assert.equal(ld['@graph'].find((x) => x['@type'] === 'Organization').legalName, 'Huebee Dex Design Ltd');
  assert.match(home.text, /<meta property="og:title" content="Hilbase: shared memory for your AI agents and your team">/, 'a shared link uses the same words');
  assert.match(home.text, /class="stage vid" data-nosnippet/, 'the demo stays out of search snippets');
  const connect = await call(null, 'GET', '/connect?utm=x');
  assert.match(connect.text, /<link rel="canonical" href="https?:\/\/[^"]+\/connect">/, 'a copy with a query string points to the page itself');
  assert.ok(!connect.text.includes('application/ld+json'), 'structured data is on the homepage only');
  for (const p of ['/signin', '/signup', '/forgot', '/request', '/app', '/api/me', '/s/abcdefghijkl', '/join/abcdefghijkl']) {
    const r = await call(null, 'GET', p);
    assert.equal(r.headers.get('x-robots-tag'), 'noindex', p);
    assert.ok(!r.text.includes('rel="canonical"'), p + ' has no canonical address');
  }
  const robots = await call(null, 'GET', '/robots.txt');
  assert.equal(robots.status, 200); assert.match(robots.headers.get('content-type'), /^text\/plain/);
  assert.match(robots.text, /^User-agent: \*$/m); assert.match(robots.text, /^Disallow: \/app$/m); assert.match(robots.text, /^Disallow: \/api\/$/m);
  assert.doesNotMatch(robots.text, /^Disallow: \/$/m, 'the site itself is never blocked');
  assert.match(robots.text, /^Sitemap: https?:\/\/\S+\/sitemap\.xml$/m);
  const map = await call(null, 'GET', '/sitemap.xml');
  assert.equal(map.status, 200); assert.match(map.headers.get('content-type'), /^application\/xml/);
  const locs = [...map.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  assert.deepEqual(locs, ['/', '/connect', '/shared-memory', '/claude-md', '/rejected-approaches', '/privacy', '/terms']);
  const ra = await call(null, 'GET', '/rejected-approaches');
  assert.equal(ra.status, 200); assert.match(ra.text, /<link rel="canonical" href="https?:\/\/[^"]+\/rejected-approaches">/);
  assert.match(home.text, /href="\/rejected-approaches"/, 'the homepage links to it');
  const sm = await call(null, 'GET', '/shared-memory');
  assert.equal(sm.status, 200); assert.match(sm.text, /<link rel="canonical" href="https?:\/\/[^"]+\/shared-memory">/);
  assert.match(home.text, /href="\/shared-memory"/, 'the homepage links to it');
  const cmp = await call(null, 'GET', '/claude-md');
  assert.equal(cmp.status, 200); assert.equal(cmp.headers.get('x-robots-tag'), null);
  assert.match(cmp.text, /<link rel="canonical" href="https?:\/\/[^"]+\/claude-md">/);
  assert.match(home.text, /href="\/claude-md"/, 'the homepage links to it');
  assert.match(map.text, /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
  const llms = await call(null, 'GET', '/llms.txt');
  assert.equal(llms.status, 200); assert.match(llms.text, /^# Hilbase/); assert.match(llms.text, /\/mcp/);
});

// ---- security fixes from the review of 2026-12-04, one test each
const newPerson = async (email) => { const j = jar(); assert.equal((await call(j, 'POST', '/api/signup', { email, password: 'a long enough password' })).status, 200, 'sign up ' + email); return j; };
const keyFor = async (j) => (await call(j, 'POST', '/api/tokens', { name: 'Claude' })).json.token.secret;

test('ten wrong passwords lock that account only from the address they came from', async () => {
  const before = process.env.TRAILNOTE_TRUST_PROXY; process.env.TRAILNOTE_TRUST_PROXY = '1';
  try {
    await newPerson('locked@sec.example.com');
    const from = (ip) => ({ 'X-Forwarded-For': ip });
    for (let i = 0; i < 10; i++) assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'locked@sec.example.com', password: 'wrong guess ' + i }, from('10.9.9.1'))).status, 401);
    assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'locked@sec.example.com', password: 'a long enough password' }, from('10.9.9.1'))).status, 429, 'the guessing address is paused');
    assert.equal((await call(jar(), 'POST', '/api/signin', { email: 'locked@sec.example.com', password: 'a long enough password' }, from('10.9.9.2'))).status, 200, 'the owner elsewhere still gets in');
  } finally { if (before === undefined) delete process.env.TRAILNOTE_TRUST_PROXY; else process.env.TRAILNOTE_TRUST_PROXY = before; }
});

test('changing the password disconnects every key and AI app', async () => {
  const p = await newPerson('rekey@sec.example.com'), key = await keyFor(p);
  assert.equal((await mcp(key, 'tools/list', {})).status, 200);
  const r = await call(p, 'POST', '/api/password', { current: 'a long enough password', next: 'another long password' });
  assert.equal(r.status, 200); assert.equal(r.json.disconnected, 1);
  assert.equal((await mcp(key, 'tools/list', {})).status, 401, 'the old key no longer works');
  assert.equal((await call(p, 'GET', '/api/tokens')).json.tokens.length, 0);
});

test('someone removed from a trail cannot join again with the invite link they had', async () => {
  const own = await newPerson('owner@rejoin.example.com'), mal = await newPerson('mal@rejoin.example.com');
  assert.equal((await call(own, 'PUT', '/api/trees/rj1', { doc: tree('rj1', 'Rejoin plan', [card('r1', 'Q')]), baseRev: 0 })).status, 200);
  const token = (await call(own, 'POST', '/api/trees/rj1/invite', { role: 'editor' })).json.invite.token;
  await joinLink(mal, token);
  let st = (await call(own, 'POST', '/api/trees/rj1/invite', { role: 'editor' })).json;
  assert.equal(st.people.length, 1, 'joined');
  st = (await call(own, 'DELETE', '/api/trees/rj1/people/' + st.people[0].id)).json;
  assert.notEqual(st.invite.token, token, 'the link changed');
  await joinLink(mal, token);
  assert.equal((await call(own, 'POST', '/api/trees/rj1/invite', { role: 'editor' })).json.people.length, 0, 'the old link no longer lets them in');
  assert.ok(!JSON.stringify((await call(mal, 'GET', '/api/trees')).json).includes('Rejoin plan'));
});

test('a deleted account leaves no access behind for a new account on the same email', async () => {
  const own = await newPerson('owner@gone.example.com');
  assert.equal((await call(own, 'PUT', '/api/trees/gn1', { doc: tree('gn1', 'Gone plan', [card('g1', 'Q')]), baseRev: 0 })).status, 200);
  const token = (await call(own, 'POST', '/api/trees/gn1/invite', { role: 'editor' })).json.invite.token;
  const al = await newPerson('al@gone.example.com'); await joinLink(al, token);
  assert.ok(JSON.stringify((await call(al, 'GET', '/api/trees')).json).includes('Gone plan'));
  assert.equal((await call(al, 'DELETE', '/api/account', { password: 'a long enough password' })).status, 200);
  const next = await newPerson('al@gone.example.com');
  assert.ok(!JSON.stringify((await call(next, 'GET', '/api/trees')).json).includes('Gone plan'), 'the new account inherits nothing');
});

test('the example trail cannot carry stamps naming someone else', async () => {
  const p = await newPerson('forger@sec.example.com');
  const forged = { ...card('x1', 'A card the forger wrote'), meta: { added: { by: 'Bola', uid: 'u_bola', via: 'hand', at: '2026-12-01T00:00:00Z' } } };
  const r = await call(p, 'PUT', '/api/trees/example', { doc: { ...tree('example', 'Example'), nodes: [forged], removed: [{ id: 'zz', title: 'Fake', by: 'Bola', at: 1764547200000 }] }, baseRev: 0 });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const t = (await call(p, 'GET', '/api/trees/example')).json.tree;
  assert.ok(!JSON.stringify(t).includes('Bola'), 'no forged name survives');
});

test('an AI cannot grow one trail past 1 MB, and the AI route is rate limited', async () => {
  const p = await newPerson('bulk@sec.example.com'), key = await keyFor(p);
  const was = LIMITS.trailBytes; LIMITS.trailBytes = 20000;
  try {
    await tool(key, 'create_trail', { title: 'Bulk', question: 'Q?' });
    let full = null;
    for (let i = 0; i < 30 && !full; i++) { const r = await tool(key, 'add_card', { trail: 'Bulk', title: 'Card ' + i, note: 'x'.repeat(1900) }); if (r.isError) full = r.text; }
    assert.match(full || '', /trail is full/);
  } finally { LIMITS.trailBytes = was; }
  const q = await newPerson('busy@sec.example.com'), qk = await keyFor(q), calls = LIMITS.mcpCalls; LIMITS.mcpCalls = 3;
  try {
    for (let i = 0; i < 3; i++) assert.equal((await mcp(qk, 'tools/list', {})).status, 200);
    const r = await mcp(qk, 'tools/list', {});
    assert.equal(r.status, 429); assert.match(r.error.message, /Too many requests/);
  } finally { LIMITS.mcpCalls = calls; }
});

test('the sign-in page survives a malformed address, and analytics never sends tokens or emails', async () => {
  const page = (await call(null, 'GET', '/signin?next=%E0')).text;
  assert.match(page, /<form[^>]*id="f"[^>]*method="post"[^>]*onsubmit="return false"/, 'the form can never send the password in the address');
  assert.match(page, /try \{ next = nm \? decodeURIComponent/);
  const before = process.env.POSTHOG_KEY; process.env.POSTHOG_KEY = 'phc_test';
  try {
    const src = analyticsSnippet(), fns = src.split('\n').filter((l) => /^function (scrub|clean)\(/.test(l)).join('\n');
    const clean = new Function(fns + '\nreturn clean;')();
    const e = clean({ properties: { $current_url: 'https://hilbase.com/signup?join=SECRET123&utm_source=hn', $referrer: 'https://hilbase.com/request?email=a%40b.com', title: 'keep ?join=me' } });
    assert.equal(e.properties.$current_url, 'https://hilbase.com/signup?join=x&utm_source=hn');
    assert.equal(e.properties.$referrer, 'https://hilbase.com/request?email=x');
    assert.equal(e.properties.title, 'keep ?join=me', 'only addresses are touched');
  } finally { if (before === undefined) delete process.env.POSTHOG_KEY; else process.env.POSTHOG_KEY = before; }
});
