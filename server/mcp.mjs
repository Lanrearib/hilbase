// The Claude connection: a Model Context Protocol server over plain HTTP (JSON-RPC),
// so "update this on Hilbase" works from Claude. Authenticated by a connection key.
import { checkData } from '../scripts/check.mjs';
import { LIMITS } from './db.mjs';
import { track, trackSave } from './analytics.mjs';
import * as T from './trail.mjs';
import { TOOLS, TOOLS_VERSION, INSTRUCTIONS, FIRST_STEPS, PROMPTS, getPrompt, STICKERS_ONCE } from './tools.mjs';
export { TOOLS, TOOLS_VERSION };

export const STALE_TOOLS = 'This session has an older Hilbase tool list. Restart it to get the newest tools.';

function findTrail(db, user, ref) {
  // matched on a light index (titles and ids only); only the one trail found is loaded
  const all = db.trailIndex(user), r = String(ref || '').trim(), low = r.toLowerCase();
  if (!r) throw new T.TrailError('Say which trail you mean.');
  let hits = all.filter((t) => t.id === r);
  if (!hits.length) { const mine = db.sameTree(user, r); if (mine) hits = all.filter((t) => t.id === mine); }   // someone else's id for a trail shared with me
  if (!hits.length) hits = all.filter((t) => t.title.toLowerCase() === low);
  if (!hits.length) hits = all.filter((t) => t.title.toLowerCase().includes(low));
  if (!hits.length) throw new T.TrailError(`No trail matches "${r}". Trails: ${all.map((t) => `"${t.title}" (${t.id})`).join(', ') || 'none yet; use create_trail'}.`);
  if (hits.length > 1) throw new T.TrailError(`"${r}" matches ${hits.length} trails: ${hits.map((t) => `"${t.title}" (${t.id})`).join(', ')}. Use the id.`);
  const acc = db.resolve(user, hits[0].id), doc = acc && db.treeAs(user, acc);
  if (!doc) throw new T.TrailError(`"${hits[0].title}" could not be opened. Try list_trails again.`);
  return doc;
}

/**
 * On a shared trail Claude does not settle or drop a card someone else added: that would overturn their
 * decision for everyone. It records the person's own view instead (set_position). Hand edits are not limited.
 */
function ownCardOnly(doc, a, user, what) {
  if (!(doc.shared || (doc.sharing && doc.sharing.people))) return;
  const n = T.findCard(doc, a.card), m = n.meta && n.meta.added;
  const owner = (m && m.uid) || (doc.shared ? doc.shared.ownerId : user.id);
  if (owner === user.id) return;
  throw new T.TrailError(`"${n.title}" was added by ${(m && m.by) || 'someone else'}, and this trail is shared, so Claude does not ${what} it for everyone. ` +
    `Record this person's own view with set_position instead (status settled or dropped, with their reason). They can still change the card by hand if they agree.`);
}

/** Who is acting: the person, through Claude, with the key's name and, once introduced, the session's name. */
// via stays 'claude' for every AI connection (the app draws them alike); app names one that is not Claude, such as Codex
const actorOf = (user, ctx) => ({ who: user.name, uid: user.id, via: 'claude', key: user.keyName, ...(user.app ? { app: user.app } : {}), ...(ctx && ctx.session && ctx.session.agent ? { agent: ctx.session.agent } : {}) });

/** Applies a change to a trail and saves it where it really lives, retrying once if someone saved in between. */
function change(db, user, ctx, ref, notify, fn) {
  for (let attempt = 0; ; attempt++) {
    const doc = findTrail(db, user, ref), baseRev = doc.rev, before = structuredClone(doc), acc = db.resolve(user, doc.id);
    if (!acc || acc.role === 'viewer') throw new T.TrailError(`"${doc.title}" is shared with you to read only, so it cannot be changed from here.`);
    const actor = actorOf(user, ctx), result = fn(doc, actor);
    T.keepPositions(before, doc, actor);   // a session can only change its own position
    T.keepStickers(before, doc, actor);    // and only its person's own stickers
    T.stampChanges(before, doc, actor);
    const events = T.changeEvents(before, doc, actor);
    if (doc.nodes.length > LIMITS.nodes) throw new T.TrailError(`A trail can hold up to ${LIMITS.nodes} cards.`);
    const problems = checkData(doc);
    if (problems.length) throw new T.TrailError('That would leave the trail in a bad state: ' + problems[0]);
    const toStore = T.hereStore(db.getTree(acc.owner, acc.id), { ...doc, id: acc.id }, user.id, acc.role === 'owner');   // only this person's "You are here" moves
    const stored = db.getTree(acc.owner, acc.id), size = JSON.stringify(toStore).length;
    // one trail stays within what a save by hand can send, so it can always still be edited in the app; shrinking is always allowed
    if (size > LIMITS.trailBytes && size > (stored ? JSON.stringify(stored).length : 0))
      throw new T.TrailError('This trail is full: a trail can hold up to 1 MB. Shorten some notes, or start a new trail for the next part.');
    if (db.accountBytes(acc.owner) - (stored ? JSON.stringify(stored).length : 0) + JSON.stringify(toStore).length > LIMITS.accountBytes)
      throw new T.TrailError('This account is full: its trails can hold up to 20 MB in all. Ask the person to delete or shorten some trails.');
    const saved = db.putTree(acc.owner, toStore, baseRev);
    if (saved.conflict) { if (attempt) throw new T.TrailError('The trail is being edited right now. Try again.'); continue; }
    db.logEvents(acc.owner, acc.id, saved.rev, events);
    trackSave(user.id, events, { shared: acc.owner !== user.id });
    notify(acc.owner, acc.id, { type: 'tree', rev: saved.rev, by: 'claude', who: user.name, ...(actor.agent ? { agent: actor.agent } : {}) });
    // a direct link to the card this touched, under the person's own id for the trail, for the one-line "Logged on Hilbase"
    const card = result.card && result.card.id;
    // the person's first log since stickers arrived: one pass over this trail. Skipped for a chat that started
    // before stickers (its tool list has no stick), so the person gets it in their next new chat instead.
    const canStick = !(ctx && ctx.session && ctx.session.tools && ctx.session.tools !== TOOLS_VERSION);
    const once = canStick && db.tellStickersOnce(user.id) ? '\n' + STICKERS_ONCE : '';
    return result.said + once + `\nTrail: "${doc.title}" (${doc.id}).` + (ctx && ctx.base ? `\nLink: ${openLink(ctx.base, doc.id, card)}` : '');   // the link stays last
  }
}
/** /app?open=<trail>&card=<card>: the app opens that trail with the card selected. */
const openLink = (base, trailId, cardId) => `${base}/app?open=${encodeURIComponent(trailId)}${cardId ? `&card=${encodeURIComponent(cardId)}` : ''}`;

/**
 * changes_since: `since` is a time (ISO) or a revision number. Revisions have no stored copies, so a
 * revision is turned into the time it was saved (the `revs` table keeps the last 500 per trail) and
 * changes are read from the card stamps and tombstones after that time. If that revision's time is
 * not kept, the newest kept revision before it is used (which can only show more, never miss any);
 * if none is kept, Claude is asked for a time instead.
 */
function changesSince(db, user, a) {
  const doc = findTrail(db, user, a.trail), s = String(a.since == null ? '' : a.since).trim();
  const ctx = { rev: doc.rev, updated: doc.updated };
  if (!s) throw new T.TrailError(`Say since when: a time such as 2026-11-25T10:00:00Z, or a revision number. "${doc.title}" is now at revision ${doc.rev}.`);
  if (/^\d+$/.test(s)) {
    const r = Number(s);
    if (r > doc.rev) throw new T.TrailError(`"${doc.title}" is only at revision ${doc.rev}.`);
    if (r === doc.rev) return T.changesSince(doc, Infinity, { ...ctx, label: `revision ${r}` });
    const acc = db.resolve(user, doc.id), kept = acc && db.revTime(acc.owner, acc.id, r);
    if (!kept) throw new T.TrailError(`The time of revision ${r} of "${doc.title}" is not kept. Pass a time instead, or read the trail with show_trail. It is now at revision ${doc.rev}.`);
    return T.changesSince(doc, kept.at, { ...ctx, label: kept.rev === r ? `revision ${r}` : `revision ${kept.rev} (the nearest kept before ${r})` });
  }
  const t = Date.parse(s);
  if (Number.isNaN(t)) throw new T.TrailError(`"${s}" is not a time or a revision number. Use a time such as 2026-11-25T10:00:00Z, or a revision number.`);
  return T.changesSince(doc, t, { ...ctx, label: new Date(t).toISOString() });
}

/** True when none of the trails this person can open has a card: they have not started yet. */
const isNew = (trails) => !trails.some((t) => (t.cards != null ? t.cards : t.nodes && t.nodes.length));

function call(db, user, ctx, notify, name, a) {
  const change_ = (ref, fn) => change(db, user, ctx, ref, notify, fn);
  switch (name) {
    case 'list_trails': {
      const all = db.trailIndex(user), waiting = db.pendingShares(user).length;
      return (all.length ? all.map((t) => `- "${t.title}" (${t.id}): ${t.cards} cards, last changed ${new Date(t.updated).toISOString().slice(0, 10)}` + (t.repo ? `, code at ${t.repo}` : '') +
        (t.shared ? `, shared by ${t.shared.owner} (${t.shared.role === 'viewer' ? 'read only' : 'you can edit'})` : t.sharing && t.sharing.people ? `, shared with ${t.sharing.people} ${t.sharing.people === 1 ? 'person' : 'people'}` : '')).join('\n') +
        (isNew(all) ? '\nNone of these has a card yet: this person is just starting. When they talk about a decision, offer to start a trail for it with create_trail.' : '')
        : 'No trails yet: this person is just starting. When they talk about a decision, offer to start a trail for it with create_trail, using their question in their own words.') +
        (waiting ? `\n${waiting} ${waiting === 1 ? 'trail someone shared with this person waits' : 'trails people shared with this person wait'} to be accepted in the Hilbase app, under Shared with me. Mention it once if it helps.` : '');
    }
    case 'show_trail': { const doc = findTrail(db, user, a.trail); return a.detail === 'full' ? T.outline(doc) : T.summary(doc, a.by === 'me' ? { onlyUid: user.id, ownerUid: doc.shared ? doc.shared.ownerId : user.id } : {}); }
    case 'changes_since': return changesSince(db, user, a);
    case 'trail_diagram': return '```mermaid\n' + T.diagram(findTrail(db, user, a.trail)) + '\n```\nRender this as a diagram for the person.';
    case 'create_trail': {
      if (db.countTrees(user.id) >= LIMITS.trees) throw new T.TrailError(`An account can hold up to ${LIMITS.trees} trails.`);
      const doc = T.blankTrail(a.title);
      const first = a.question ? T.addCard(doc, { title: a.question, kind: 'question' }) : null;
      const actor = actorOf(user, ctx);
      T.stampChanges(null, doc, actor);
      const saved = db.putTree(user.id, doc, 0);
      db.logEvents(user.id, doc.id, saved.rev, T.changeEvents(null, doc, actor));
      track(user.id, 'trail created', { via: 'ai', ai_app: user.app || 'Claude' });
      notify(user.id, doc.id, { type: 'tree', rev: saved.rev, by: 'claude', who: user.name, ...(actor.agent ? { agent: actor.agent } : {}) });
      return `Started the trail "${doc.title}" (${doc.id})` + (first ? ` with the question as its first card, "${first.card.title}" (${first.card.id}). New cards go under it unless you name another parent.` : '. Add the question or decision itself as the first card.') +
        (ctx.base ? `\nLink: ${openLink(ctx.base, doc.id)}` : '');
    }
    case 'add_card': return change_(a.trail, (d) => T.addCard(d, a));
    case 'add_cards': {
      if (!Array.isArray(a.cards) || !a.cards.length) throw new T.TrailError('Give at least one card.');
      if (a.cards.length > 50) throw new T.TrailError('Add at most 50 cards in one call.');
      // the link goes to the first card added, or to the card they all went under when they share one
      return change_(a.trail, (d) => {
        const made = a.cards.map((c, i) => { try { return T.addCard(d, c || {}); } catch (e) { if (e instanceof T.TrailError) throw new T.TrailError(`Card ${i + 1} ("${(c && c.title) || ''}"): ${e.message} Nothing was added.`); throw e; } });
        const parents = new Set(made.map((r) => r.card.parent)), shared = parents.size === 1 && made[0].card.parent && made.length > 1 ? d.nodes.find((n) => n.id === made[0].card.parent) : null;
        return { said: made.map((r) => r.said).join('\n'), card: shared || made[0].card };
      });
    }
    case 'move_card': return change_(a.trail, (d) => T.moveCard(d, a));
    case 'update_card': return change_(a.trail, (d) => { if (a.status != null) ownCardOnly(d, a, user, 'change the status of'); return T.updateCard(d, a); });
    case 'drop_option': return change_(a.trail, (d) => { ownCardOnly(d, a, user, 'drop'); return T.dropCard(d, a); });
    case 'settle': return change_(a.trail, (d) => { ownCardOnly(d, a, user, 'settle'); return T.settleCard(d, a); });
    case 'record_event': return change_(a.trail, (d) => T.recordEvent(d, a));
    case 'set_position': return change_(a.trail, (d, actor) => T.setPosition(d, a, actor));
    case 'link_cards': return change_(a.trail, (d) => T.linkCards(d, a));
    case 'set_here': return change_(a.trail, (d) => T.setHere(d, a));
    case 'set_repo': return change_(a.trail, (d) => T.setRepo(d, a));
    case 'stick': return change_(a.trail, (d, actor) => T.stick(d, a, actor));   // a personal opinion, so allowed on anyone's card, like set_position
    case 'send_feedback': {
      const text = String(a.text || '').trim().slice(0, 4000);
      if (!text) throw new T.TrailError('Say what the feedback is.');
      if (!db.addFeedback(user.id, { text, via: 'claude', agent: ctx.session && ctx.session.agent, trail: a.trail ? String(a.trail).slice(0, 120) : null })) throw new T.TrailError('That is a lot of feedback for one day. Try again tomorrow.');
      track(user.id, 'feedback sent', { via: 'ai', ai_app: user.app || 'Claude' });
      return 'Sent to the Hilbase team. Thank the person; nothing else is needed.';
    }
    case 'introduce': {
      const agent = T.agentName(a.name);
      if (!agent) throw new T.TrailError('Give this session a name, for example "Copy session".');
      if (!T.agentSlug(agent)) throw new T.TrailError('Use a name with at least one letter or digit.');
      if (!ctx.session) throw new T.TrailError(ctx.sessionSent
        ? 'Hilbase no longer knows this session (it was unused for 14 days or the server forgot it). Restart the session to get a new one, then introduce it again.'
        : 'This connection did not send a session id, so Hilbase cannot keep a name for it. Changes are still recorded as made through Claude, without a session name.');
      const was = ctx.session.agent;
      db.nameAgentSession(ctx.session.hash, agent); ctx.session.agent = agent;
      return `${was && was !== agent ? `Renamed this session from "${was}" to "${agent}". ` : ''}This session is now recorded as "${agent}": cards it adds or changes are stamped "${user.name}, ${agent} through Claude", and its positions are kept apart from other sessions' on this account.`;
    }
    default: throw new T.TrailError(`Unknown tool "${name}".`);
  }
}

/**
 * Handles one JSON-RPC message. Returns the response object, or null for notifications.
 * ctx describes the Claude session: { session, sessionSent, clientTools }. On "initialize" a new
 * session is made and its id put in ctx.newSessionId for the caller to send as Mcp-Session-Id.
 */
export function handleMcp(db, user, notify, msg, ctx = {}) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
  if (msg.id === undefined) return null;   // notifications need no reply
  switch (msg.method) {
    case 'initialize':
      if (user.keyId) ctx.newSessionId = db.createAgentSession(user.id, user.keyId, ctx.clientTools || TOOLS_VERSION);
      // someone with no cards anywhere gets one more paragraph: offer to start a trail for what they are discussing
      return reply({ protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-03-26', capabilities: { tools: {}, prompts: {} }, serverInfo: { name: 'hilbase', version: '1.0.0' }, instructions: INSTRUCTIONS + (isNew(db.trailIndex(user)) ? ' ' + FIRST_STEPS : '') });
    case 'ping': return reply({});
    case 'prompts/list': return reply({ prompts: PROMPTS });
    case 'prompts/get': {
      const p = msg.params || {}, got = getPrompt(p.name, p.arguments || {});
      return got ? reply(got) : fail(-32602, 'No prompt named ' + String(p.name || '').slice(0, 60) + '.');
    }
    case 'tools/list':
      // a session that fetches the list again now has the newest tools
      if (ctx.session && ctx.session.tools !== TOOLS_VERSION) { db.setAgentSessionTools(ctx.session.hash, TOOLS_VERSION); ctx.session.tools = TOOLS_VERSION; }
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const p = msg.params || {};
      // a session started with an older tool list is told on every result, so it knows to restart
      const stale = ctx.session && ctx.session.tools !== TOOLS_VERSION ? '\n' + STALE_TOOLS : '';
      // which tools people's AIs actually use, and from which app: the tool's name only, never its arguments
      // plus, for a few tools, one fixed label from a closed list: which sticker, which status
      const tool = TOOLS.some((t) => t.name === p.name) ? p.name : 'unknown', args = p.arguments || {}, one = (v, list) => (list.includes(v) ? v : undefined);
      const label = tool === 'stick' ? { sticker: one(args.sticker, ['star', 'trophy', 'spark', 'flag']), removed: !!args.remove }
        : tool === 'update_card' || tool === 'set_position' ? { status: one(args.status, ['open', 'settled', 'turning point', 'dropped']) } : {};
      track(user.id, 'ai tool used', { tool, ai_app: user.app || 'Claude', ...Object.fromEntries(Object.entries(label).filter(([, v]) => v !== undefined)) });
      try { return reply({ content: [{ type: 'text', text: call(db, user, ctx, notify, p.name, p.arguments || {}) + stale }] }); }
      catch (e) {
        if (!(e instanceof T.TrailError)) console.error('MCP tool failed:', e);
        // a tool the AI could not use: refused (a TrailError, such as an unknown card) or broken on our side
        track(user.id, 'ai tool failed', { tool, ai_app: user.app || 'Claude', why: e instanceof T.TrailError ? 'refused' : 'error' });
        return reply({ content: [{ type: 'text', text: (e instanceof T.TrailError ? e.message : 'Something went wrong on the Hilbase side.') + stale }], isError: true });
      }
    }
    default: return fail(-32601, 'Method not found: ' + msg.method);
  }
}
