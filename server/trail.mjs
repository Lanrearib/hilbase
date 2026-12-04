// Pure operations on a tree document, used by the Claude connection (MCP tools).
// A "trail" is a tree; a "card" is a node. Each function mutates the doc it is
// given and returns a short sentence saying what it did. Errors are thrown as
// TrailError with wording meant to be read by the person or by Claude.
import { randomBytes } from 'node:crypto';

export class TrailError extends Error {}
export const KINDS = ['idea', 'decision', 'question', 'finding', 'event', 'task'];
export const STATUSES = { open: 'Open', done: 'Settled', turning: 'Turning point', ended: 'Dropped' };
const STATUS_WORDS = { open: 'open', settled: 'done', done: 'done', 'turning point': 'turning', turning: 'turning', dropped: 'ended', ended: 'ended' };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const newId = (p) => p + randomBytes(5).toString('base64url').replace(/[-_]/g, 'x').toLowerCase();
export const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

export function blankTrail(title) {
  return { id: newId('t'), title: text(title, 120) || 'Untitled trail', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], nodes: [], links: [] };
}

/** Finds a card by id, exact title, or a title fragment that matches only one card. */
export function findCard(doc, ref) {
  const r = text(ref, 200); if (!r) throw new TrailError('Say which card you mean.');
  const low = r.toLowerCase();
  let hits = doc.nodes.filter((n) => n.id === r);
  if (!hits.length) hits = doc.nodes.filter((n) => n.title.toLowerCase() === low);
  if (!hits.length) hits = doc.nodes.filter((n) => n.title.toLowerCase().includes(low));
  if (!hits.length) throw new TrailError(`No card matches "${r}". Cards here: ${doc.nodes.map((n) => `"${n.title}" (${n.id})`).join(', ') || 'none yet'}.`);
  if (hits.length > 1) throw new TrailError(`"${r}" matches ${hits.length} cards: ${hits.map((n) => `"${n.title}" (${n.id})`).join(', ')}. Use the id.`);
  return hits[0];
}
function kindOf(v, fallback) { if (v == null || v === '') return fallback; const k = String(v).toLowerCase(); if (!KINDS.includes(k)) throw new TrailError(`Kind must be one of: ${KINDS.join(', ')}.`); return k; }
function statusOf(v, fallback) { if (v == null || v === '') return fallback; const s = STATUS_WORDS[String(v).toLowerCase()]; if (!s) throw new TrailError('Status must be open, settled, turning point or dropped.'); return s; }
function dateOf(v) { if (v == null || v === '') return null; if (!DATE.test(v)) throw new TrailError('Dates are written YYYY-MM-DD.'); return v; }
const stamp = (s) => `${today()}: ${s}`;
/** A card title holds 80 characters. A longer one is shortened at a word, and the full text is kept in the note. */
export function fitTitle(title, note) {
  const full = String(title == null ? '' : title).trim().replace(/\s+/g, ' ');
  if (full.length <= 80) return { title: full, note: text(note, 2000), shortened: false };
  let cut = full.slice(0, 79); const sp = cut.lastIndexOf(' '); if (sp > 40) cut = cut.slice(0, sp);
  return { title: cut.replace(/[\s,;:.\-]+$/, '') + '…', note: text(full + (note ? ' / ' + String(note).trim() : ''), 2000), shortened: true };
}
/** The card new cards go under when none is named: the trail's first top-level card, usually its question. */
export const firstCard = (doc) => doc.nodes.find((n) => !n.parent) || null;
function placeUnder(doc, n, parent) {
  const i = doc.nodes.indexOf(n); if (i >= 0) doc.nodes.splice(i, 1);
  n.parent = parent ? parent.id : null;
  let at = doc.nodes.length;
  if (parent) { const kids = doc.nodes.filter((x) => x.parent === parent.id); at = doc.nodes.indexOf(kids.length ? kids[kids.length - 1] : parent) + 1; }
  doc.nodes.splice(at, 0, n);   // siblings stay together in document order, which is the order the tree draws them
}
const append = (old, add) => (old ? old + ' / ' : '') + add;
/* ---- code: what a card is about in a code project. Plain strings: a commit hash, #42 for a pull request or
   issue, a file path (src/app.js:120), or a web address. With the trail's repository address set they open
   as links in the app. At most 20 per card. */
export const REFS_MAX = 20;
export function refsOf(v) {
  const list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\n,]+/);
  const out = [];
  for (const x of list) { const r = String(x == null ? '' : x).trim().replace(/\s+/g, ' ').slice(0, 300); if (r && !out.includes(r)) out.push(r); }
  return out.slice(0, REFS_MAX);
}
export function repoOf(v) {
  const r = String(v == null ? '' : v).trim().replace(/\.git$/, '').replace(/\/+$/, '');
  if (!r) return null;
  if (!/^https?:\/\/[^\s/]+\/\S+$/.test(r) || r.length > 200) throw new TrailError('Give the repository as its web address, such as https://github.com/owner/name.');
  return r;
}
export function setRepo(doc, a) {
  const r = repoOf(a.repo);
  if (r) doc.repo = r; else delete doc.repo;
  return { card: null, said: r ? `This trail is now linked to ${r}: commits, #numbers and file paths on its cards open there.` : 'This trail is no longer linked to a repository.' };
}

export function addCard(doc, a) {
  const fit = fitTitle(a.title, a.note); if (!fit.title) throw new TrailError('A card needs a title.');
  const parent = a.parent ? findCard(doc, a.parent) : a.top_level ? null : firstCard(doc);
  const n = { id: newId('n'), parent: null, kind: kindOf(a.kind, 'idea'), status: statusOf(a.status, kindOf(a.kind, 'idea') === 'event' ? 'done' : 'open'), title: fit.title,
    decision: fit.note, reason: text(a.why, 2000), outcome: text(a.outcome, 2000) };
  const date = dateOf(a.date); if (date) n.date = date;
  const refs = refsOf(a.code); if (refs.length) n.refs = refs;
  placeUnder(doc, n, parent);
  return { card: n, said: `Added ${n.kind} "${n.title}" (${n.id})${parent ? ` under "${parent.title}"` : ' at the top level'}.${fit.shortened ? ' The title was over 80 characters, so it was shortened and the full text is in the note.' : ''}` };
}

export function updateCard(doc, a) {
  const n = findCard(doc, a.card), changed = [];
  if (a.title != null) {
    const fit = fitTitle(a.title, a.note != null ? a.note : n.decision); if (!fit.title) throw new TrailError('A title cannot be empty.');
    n.title = fit.title; changed.push('title');
    if (fit.shortened) { n.decision = fit.note; a = { ...a, note: null }; changed.push('note (kept the full title)'); }
  }
  if (a.kind != null) { n.kind = kindOf(a.kind, n.kind); changed.push('kind'); }
  if (a.status != null) { n.status = statusOf(a.status, n.status); changed.push('status'); }
  if (a.note != null) { n.decision = text(a.note, 2000); changed.push('note'); }
  if (a.why != null) { n.reason = text(a.why, 2000); changed.push('why'); }
  if (a.outcome != null) { n.outcome = text(a.outcome, 2000); changed.push('outcome'); }
  if (a.date != null) { const d = dateOf(a.date); if (d) n.date = d; else delete n.date; changed.push('date'); }
  if (a.code != null || a.remove_code != null) {
    const gone = refsOf(a.remove_code), refs = refsOf([...(n.refs || []).filter((r) => !gone.includes(r)), ...refsOf(a.code)]);
    if (refs.length) n.refs = refs; else delete n.refs;
    changed.push('code');
  }
  if (!changed.length) throw new TrailError('Nothing to change. Give a title, kind, status, note, why, outcome, date or code.');
  return { card: n, said: `Updated ${changed.join(', ')} on "${n.title}" (${n.id}).` };
}

/** Marks an option dropped and keeps the reason on the card: the point of a trail. */
export function dropCard(doc, a) {
  const n = findCard(doc, a.card), reason = text(a.reason, 1000);
  if (!reason) throw new TrailError('Say why it was dropped. The reason is what makes the trail worth keeping.');
  n.status = 'ended'; n.outcome = append(n.outcome, stamp('Dropped. ' + reason));
  let extra = '';
  if (a.replaced_by) { const r = findCard(doc, a.replaced_by); if (r.id === n.id) throw new TrailError('A card cannot replace itself.'); n.replacedBy = r.id; extra = ` Replaced by "${r.title}".`; }
  return { card: n, said: `Dropped "${n.title}" (${n.id}) and kept the reason.${extra}` };
}

export function settleCard(doc, a) {
  const n = findCard(doc, a.card), outcome = text(a.outcome, 1000);
  n.status = 'done'; if (outcome) n.outcome = append(n.outcome, stamp(outcome));
  return { card: n, said: `Settled "${n.title}" (${n.id}).` };
}

/** Records something that happened, as a dated event card. */
export function recordEvent(doc, a) {
  const r = addCard(doc, { title: a.title, parent: a.under, top_level: a.top_level, kind: 'event', note: a.details, date: dateOf(a.date) || today(), status: a.turning_point ? 'turning point' : 'settled' });
  return { card: r.card, said: `Recorded event "${r.card.title}" (${r.card.id}) on ${r.card.date}${a.turning_point ? ', marked as a turning point' : ''}.` };
}

/** Moves a card, with everything below it, under another card or to the top level. */
export function moveCard(doc, a) {
  const n = findCard(doc, a.card);
  if (!a.under && !a.top_level) throw new TrailError('Say which card it should go under, or set top_level.');
  const parent = a.top_level ? null : findCard(doc, a.under);
  if (parent) {
    for (let p = parent, guard = 0; p && guard < 5000; p = doc.nodes.find((x) => x.id === p.parent), guard++)
      if (p.id === n.id) throw new TrailError(`"${n.title}" cannot go under itself or one of its own cards.`);
  }
  placeUnder(doc, n, parent);
  return { card: n, said: `Moved "${n.title}" (${n.id}) ${parent ? `under "${parent.title}"` : 'to the top level'}.` };
}

export function linkCards(doc, a) {
  const from = findCard(doc, a.from), to = findCard(doc, a.to);
  if (from.id === to.id) throw new TrailError('A card cannot link to itself.');
  if (doc.links.some((l) => l.from === from.id && l.to === to.id)) throw new TrailError('Those two cards are already linked.');
  doc.links.push({ from: from.id, to: to.id, note: text(a.note, 200) });
  return { card: from, said: `Linked "${from.title}" to "${to.title}".` };
}

/* ---- "You are here" is each person's own. The owner's is the trail's `here`, as it always was; everyone
   a trail is shared with keeps theirs in `heres`, by user id. Each person is shown the trail with their
   own marker in `here` (hereView), and a save puts back only the saver's own marker (hereStore). */
export function hereView(doc, uid, isOwner) {
  const v = { ...doc }, hs = doc.heres || {};
  if (!isOwner) v.here = Object.prototype.hasOwnProperty.call(hs, uid) ? hs[uid] : null;
  delete v.heres;
  return v;
}
export function hereStore(stored, doc, uid, isOwner) {
  const hs = { ...((stored && stored.heres) || {}) };
  if (!isOwner) { if (doc.here) hs[uid] = doc.here; else delete hs[uid]; doc.here = stored ? (stored.here == null ? null : stored.here) : null; }
  const ids = new Set(doc.nodes.map((n) => n.id));
  if (doc.here && !ids.has(doc.here)) doc.here = null;
  for (const k of Object.keys(hs)) if (!ids.has(hs[k])) delete hs[k];
  if (Object.keys(hs).length) doc.heres = hs; else delete doc.heres;
  return doc;
}
export function setHere(doc, a) { const n = findCard(doc, a.card); doc.here = n.id; return { card: n, said: `"${n.title}" is now marked "You are here".` }; }

/** A readable outline of the whole trail, with ids so later calls can point at cards. */
export function outline(doc) {
  const by = new Map(doc.nodes.map((n) => [n.id, n])), kids = new Map();
  for (const n of doc.nodes) { const p = by.has(n.parent) ? n.parent : null; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(n); }
  const out = [`Trail: ${doc.title} (${doc.id}), ${doc.nodes.length} cards`];
  if (doc.repo) out.push(`Repository: ${doc.repo}`);
  const walk = (p, depth) => {
    for (const n of kids.get(p) || []) {
      const tags = [n.kind, STATUSES[n.status] || 'Open'];
      if (n.replacedBy && by.has(n.replacedBy)) tags.push(`replaced by "${by.get(n.replacedBy).title}"`);
      if (n.date) tags.push(n.date);
      if (doc.here === n.id) tags.push('YOU ARE HERE');
      out.push(`${'  '.repeat(depth)}- ${n.title} [${tags.join(', ')}] (${n.id})`);
      for (const [label, v] of [['note', n.decision], ['why', n.reason], ['outcome', n.outcome]]) if (v) out.push(`${'  '.repeat(depth + 1)}${label}: ${v}`);
      if (n.refs && n.refs.length) out.push(`${'  '.repeat(depth + 1)}code: ${n.refs.join(', ')}`);
      if (n.meta) for (const k of ['added', 'changed']) if (n.meta[k]) out.push(`${'  '.repeat(depth + 1)}${k}: ${whoLine(n.meta[k])}`);
      const views = positionsLine(n); if (views) out.push(`${'  '.repeat(depth + 1)}positions: ${views}`);
      if (n.stickers) out.push(`${'  '.repeat(depth + 1)}stickers: ${Object.keys(STICKERS).filter((k) => n.stickers[k]).map((k) => `${STICKERS[k].mark} ${k}: ${Object.values(n.stickers[k]).map((x) => x.name).join(', ')}`).join('; ')}`);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  if (!doc.nodes.length) out.push('(empty: add a first card, usually the question or decision itself)');
  for (const l of doc.links) if (by.has(l.from) && by.has(l.to)) out.push(`link: "${by.get(l.from).title}" -> "${by.get(l.to).title}"${l.note ? ` (${l.note})` : ''}`);
  return out.join('\n');
}

/** Shortens text to a whole word, with … when anything was cut. */
function clip(s, max) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  let cut = s.slice(0, max - 1); const sp = cut.lastIndexOf(' '); if (sp > max * 0.6) cut = cut.slice(0, sp);
  return cut.replace(/[\s,;:.\-]+$/, '') + '…';
}
/** The most recent entry of a "date: text / date: text" outcome, without its date. */
function latest(outcome) {
  const parts = String(outcome || '').split(' / ').map((p) => p.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1].replace(/^\d{4}-\d{2}-\d{2}:\s*/, '').replace(/^Dropped\.\s*/, '') : '';
}

/**
 * A compact view for picking a trail back up: the tree's shape, every id, where the person is,
 * what is open and decided with short reasons, and each dropped option as one line with why.
 * Anything under a dropped option is counted, not listed. Ask for the full outline to see every note.
 */
export function summary(doc, opt = {}) {
  const by = new Map(doc.nodes.map((n) => [n.id, n])), kids = new Map();
  for (const n of doc.nodes) { const p = by.has(n.parent) ? n.parent : null; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(n); }
  const count = (s) => doc.nodes.filter((n) => n.status === s).length;
  const below = (id) => { let c = 0; const walk = (p) => { for (const k of kids.get(p) || []) { c++; walk(k.id); } }; walk(id); return c; };
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const out = [`Trail: ${doc.title} (${doc.id}), ${plural(doc.nodes.length, 'card', 'cards')}: ${count('open')} open, ${count('done')} settled, ${plural(count('turning'), 'turning point', 'turning points')}, ${count('ended')} dropped`];
  if (doc.repo) out.push(`Repository: ${doc.repo}`);
  if (doc.here && by.has(doc.here)) {
    const path = []; for (let n = by.get(doc.here), g = 0; n && g < 200; n = by.get(n.parent), g++) path.unshift(n.title);
    out.push(`You are here: ${path.map((t) => clip(t, 60)).join(' > ')}`);
  }
  // with opt.onlyUid, show that person's cards in full and other people's only as the path down to them
  const mine = (n) => !opt.onlyUid || ((n.meta && n.meta.added && n.meta.added.uid) || opt.ownerUid) === opt.onlyUid;
  const keep = new Set();
  if (opt.onlyUid) for (const n of doc.nodes) if (mine(n)) for (let x = n, g = 0; x && g < 500; x = by.get(x.parent), g++) keep.add(x.id);
  const walk = (p, depth) => {
    for (const n of kids.get(p) || []) {
      const pad = '  '.repeat(depth);
      if (opt.onlyUid && !keep.has(n.id)) continue;
      if (opt.onlyUid && !mine(n)) { out.push(`${pad}- ${n.title} (${n.id}, someone else's card)`); walk(n.id, depth + 1); continue; }
      if (n.status === 'ended') {
        const why = latest(n.outcome) || clip(n.reason, 100);
        const rep = n.replacedBy && by.has(n.replacedBy) ? `; replaced by "${clip(by.get(n.replacedBy).title, 50)}"` : '';
        const more = below(n.id);
        out.push(`${pad}- Dropped: ${n.title} (${n.id})${stickerLine(n) ? ' ' + stickerLine(n) : ''}${why ? ': ' + clip(why, 100).replace(/[.;,]+$/, '') : ''}${rep}${more ? ` (${more} more under it)` : ''}`);
        if (differs(n)) out.push(`${pad}  people differ: ${positionsLine(n, 70)}`);
        continue;
      }
      const tags = [n.kind, STATUSES[n.status] || 'Open']; if (n.date) tags.push(n.date); if (doc.here === n.id) tags.push('YOU ARE HERE');
      const agent = n.meta && n.meta.added && n.meta.added.agent; if (agent) tags.push(`by ${agent}`);   // which Claude session added it
      // a shortened title keeps its full text at the start of the note: show it once, in full
      const stem = n.title.endsWith('…') ? n.title.slice(0, -1) : null;
      const fullTitle = stem && n.decision.startsWith(stem) ? n.decision.split(' / ')[0] : null;
      const note = fullTitle ? n.decision.slice(fullTitle.length).replace(/^ \/ /, '') : n.decision;
      const st = stickerLine(n);
      out.push(`${pad}- ${fullTitle ? clip(fullTitle, 160) : n.title} [${tags.join(', ')}] (${n.id})${st ? ' ' + st : ''}`);
      // settled cards and turning points carry their reason; open ones their substance
      const settled = n.status === 'done' || n.status === 'turning';
      const line = settled ? (n.reason || note) : (note || n.reason);
      if (line) out.push(`${pad}  ${settled && n.reason ? 'why' : 'note'}: ${clip(line, settled ? 110 : 80)}`);
      if (settled && n.outcome && n.kind !== 'event') out.push(`${pad}  outcome: ${clip(latest(n.outcome), 90)}`);
      if (n.refs && n.refs.length) out.push(`${pad}  code: ${n.refs.slice(0, 3).join(', ')}${n.refs.length > 3 ? ` (+${n.refs.length - 3})` : ''}`);
      if (differs(n)) out.push(`${pad}  people differ: ${positionsLine(n, 70)}`);
      walk(n.id, depth + 1);
    }
  };
  walk(null, 0);
  if (!doc.nodes.length) out.push('(empty: add a first card, usually the question or decision itself)');
  for (const l of doc.links) if (by.has(l.from) && by.has(l.to)) out.push(`link: "${clip(by.get(l.from).title, 50)}" -> "${clip(by.get(l.to).title, 50)}"${l.note ? ` (${clip(l.note, 80)})` : ''}`);
  out.push('Short view: notes are shortened. Ask for detail "full" before rewriting a card\'s notes.');
  return out.join('\n');
}

/**
 * "ada, by hand, 2026-11-25", "ada, through Claude (Claude Code on this Mac), 2026-11-25", or with a
 * session that introduced itself "ada, Copy session through Claude (Claude Code on this Mac), 2026-11-25".
 */
export function whoLine(m) {
  const day = new Date(m.at).toISOString().slice(0, 10);
  return `${m.by ? m.by + ', ' : ''}${m.via === 'claude' ? (m.agent ? m.agent + ' ' : '') + 'through ' + (m.app || 'Claude') + (m.key && !m.app ? ` (${m.key})` : '') : 'by hand'}, ${day}`;
}
// the card fields that count as its content, with the short name changes_since uses for each
const FIELDS = [['parent', 'moved'], ['kind', 'kind'], ['status', 'status'], ['title', 'title'], ['decision', 'note'], ['reason', 'why'], ['outcome', 'outcome'], ['lane', 'lane'], ['date', 'date'], ['approx', 'date'], ['replacedBy', 'replaced by'], ['refs', 'code']];
const field = (n, k) => k === 'approx' ? !!n.approx : k === 'refs' ? (n.refs || []).join('\n') : (n[k] == null ? (k === 'decision' || k === 'reason' || k === 'outcome' ? '' : null) : n[k]);
export const REMOVED_CAP = 200;
/**
 * Records who added, changed or removed each card. Compares the tree as stored with the tree about
 * to be saved and stamps the differences with the actor: { who, uid?, via: 'hand' | 'claude', key?, agent? }.
 * Stamps always come from the stored copy, never from the client, so they cannot be forged.
 * A change stamp also says which fields changed (`what`) and, for a status change, the old status
 * (`from`), so changes_since can say "status Open → Dropped" without keeping history.
 * Cards missing from the new copy are written to doc.removed (tombstones, newest last, at most 200),
 * which is also always rebuilt from the stored copy. Returns the stamps set by this save, by card id.
 */
export function stampChanges(oldDoc, newDoc, actor) {
  const old = new Map((oldDoc ? oldDoc.nodes : []).map((n) => [n.id, n])), touched = {};
  const mark = { by: actor.who, ...(actor.uid ? { uid: actor.uid } : {}), via: actor.via, ...(actor.key ? { key: actor.key } : {}), ...(actor.via === 'claude' && actor.app ? { app: actor.app } : {}), ...(actor.via === 'claude' && actor.agent ? { agent: actor.agent } : {}), at: Math.max(Date.now(), oldDoc && oldDoc.updated ? oldDoc.updated + 1 : 0) };   // always after the save it follows
  const seen = new Set();
  for (const n of newDoc.nodes) {
    seen.add(n.id);
    const o = old.get(n.id);
    if (!o) { n.meta = { added: mark }; touched[n.id] = n.meta; continue; }
    const meta = o.meta ? { ...o.meta } : {};
    const what = [...new Set(FIELDS.filter(([k]) => field(o, k) !== field(n, k)).map(([, w]) => w))];
    if (what.length) { meta.changed = { ...mark, what, ...(what.includes('status') ? { from: o.status || 'open' } : {}) }; touched[n.id] = meta; }
    if (Object.keys(meta).length) n.meta = meta; else delete n.meta;
  }
  const removed = Array.isArray(oldDoc && oldDoc.removed) ? oldDoc.removed.slice() : [];
  for (const o of old.values()) if (!seen.has(o.id)) {
    const { uid, key, ...who } = mark;   // a tombstone keeps the name, the route and the agent, as the contract says
    removed.push({ id: o.id, title: o.title, parent: o.parent || null, ...who });
  }
  if (removed.length) newDoc.removed = removed.slice(-REMOVED_CAP); else delete newDoc.removed;
  return touched;
}

/** "ada through Claude (Copy session)" or "ada by hand": who made a change, without the date. */
const whoShort = (m) => `${m.by || 'someone'} ${m.via === 'claude' ? 'through ' + (m.app || 'Claude') + (m.agent ? ` (${m.agent})` : '') : 'by hand'}`;
const gist = (m, now) => (m.what || []).map((w) => w === 'status' && m.from ? `status ${STATUSES[m.from] || m.from} → ${now}` : w);
/**
 * What changed on a trail after a moment, for a session catching up without reading it all again:
 * cards added, changed (with which fields, and the status before and after), and removed, each with
 * who did it. Built only from the stamps and tombstones, so it is small and needs no history.
 * A card changed twice shows only its latest change; its current status is always given.
 * `since` is a time in ms; `label` says how it was read; `rev` and `updated` are the trail's now.
 */
export function changesSince(doc, since, { label, rev, updated }) {
  const by = new Map(doc.nodes.map((n) => [n.id, n])), after = (m) => m && m.at > since;
  const items = [];
  for (const n of doc.nodes) {
    const m = n.meta || {}, status = STATUSES[n.status] || 'Open';
    if (after(m.added)) {
      const p = by.get(n.parent), then = after(m.changed) && m.changed.at > m.added.at ? `; then ${gist(m.changed, status).join(', ') || 'changed'} by ${whoShort(m.changed)}` : '';
      items.push([m.added.at, `+ ${clip(n.title, 70)} (${n.id})${p ? ` under ${clip(p.title, 40)}` : ''}: ${n.kind}, ${status}; ${whoShort(m.added)}${then}`]);
    } else if (after(m.changed)) {
      const g = gist(m.changed, status);
      if (!g.some((w) => w.startsWith('status'))) g.push(`now ${status}`);
      items.push([m.changed.at, `~ ${clip(n.title, 70)} (${n.id}): ${g.join(', ')}; ${whoShort(m.changed)}`]);
    }
  }
  const gone = (doc.removed || []).filter(after), goneIds = new Set(gone.map((r) => r.id)), byGone = new Map(gone.map((r) => [r.id, r]));
  for (const r of gone) {
    if (goneIds.has(r.parent)) continue;   // listed under the removed card above it, as a count
    let more = 0; for (const x of gone) { for (let p = x.parent, g = 0; p && g < 500; p = byGone.has(p) ? byGone.get(p).parent : null, g++) if (p === r.id) { more++; break; } }
    const p = by.get(r.parent) || byGone.get(r.parent);
    items.push([r.at, `- ${clip(r.title, 70)} (${r.id})${p ? `, was under ${clip(p.title, 40)}` : ''}${more ? ` (and ${more} under it)` : ''}; ${whoShort(r)}`]);
  }
  // views: where someone stands on a card, set or changed since then (a view never changes the card itself)
  const WOULD = { open: 'keep it open', done: 'settle it', turning: 'mark it a turning point', ended: 'drop it' };
  for (const n of doc.nodes) for (const x of Object.values(n.positions || {})) {
    if (!(x && x.at > since)) continue;
    items.push([x.at, `* ${x.name || 'Someone'}${x.agent ? ` (${x.agent})` : ''} would ${WOULD[x.status] || x.status}: ${clip(n.title, 70)} (${n.id})${x.reason ? `, because ${clip(x.reason, 160)}` : ''}; the card is still ${STATUSES[n.status] || 'Open'}`]);
  }
  // stickers stuck since then (a sticker never changes the card itself either)
  let stuck = 0;
  for (const n of doc.nodes) for (const kind of Object.keys(STICKERS)) for (const x of Object.values((n.stickers || {})[kind] || {})) {
    if (!(x && x.at > since)) continue;
    stuck++;
    items.push([x.at, `${STICKERS[kind].mark} ${x.name || 'Someone'} ${STICKERS[kind].verb} ${clip(n.title, 70)} (${n.id})${x.via === 'claude' ? ' through AI' + (x.agent ? ` (${x.agent})` : '') : ''}`]);
  }
  const now = `Now at revision ${rev}, ${new Date(updated).toISOString()}. Next time call changes_since with since "${rev}".`;
  if (!items.length) return `Nothing changed on "${doc.title}" since ${label}. ${now}`;
  const counts = [['+', 'added'], ['~', 'changed'], ['-', 'removed'], ['*', 'new view']].map(([s, w]) => [items.filter((i) => i[1][0] === s).length, w]).filter(([c]) => c).map(([c, w]) => `${c} ${w}${c > 1 && w === 'new view' ? 's' : ''}`);
  if (stuck) counts.push(`${stuck} ${stuck === 1 ? 'sticker' : 'stickers'}`);
  return [`"${doc.title}" (${doc.id}) since ${label}: ${counts.join(', ')}.`, ...items.sort((a, b) => a[0] - b[0]).map((i) => i[1]), now].join('\n');
}

/** The trail as a Mermaid flowchart, for showing the picture inside a conversation. */
export function diagram(doc) {
  const by = new Map(doc.nodes.map((n) => [n.id, n])), ref = new Map(doc.nodes.map((n, i) => [n.id, 'c' + i]));
  const label = (s) => clip(s, 60).replace(/"/g, "'").replace(/[\[\]{}<>|`]/g, ' ');
  const out = ['flowchart LR'];
  for (const n of doc.nodes) {
    const cls = doc.here === n.id ? 'here' : n.status === 'ended' ? 'dropped' : n.status === 'done' ? 'settled' : n.status === 'turning' ? 'turning' : 'open';
    const tag = n.status === 'ended' ? 'Dropped' : n.status === 'turning' ? 'Turning point' : n.status === 'done' ? 'Settled' : n.kind === 'question' ? 'Question' : '';
    out.push(`  ${ref.get(n.id)}["${label(n.title)}${tag ? '<br/><i>' + tag + '</i>' : ''}${doc.here === n.id ? '<br/><b>You are here</b>' : ''}"]:::${cls}`);
  }
  for (const n of doc.nodes) if (by.has(n.parent)) out.push(`  ${ref.get(n.parent)} --> ${ref.get(n.id)}`);
  for (const n of doc.nodes) if (n.replacedBy && by.has(n.replacedBy)) out.push(`  ${ref.get(n.id)} -. replaced by .-> ${ref.get(n.replacedBy)}`);
  for (const l of doc.links) if (by.has(l.from) && by.has(l.to)) out.push(`  ${ref.get(l.from)} -.-> ${ref.get(l.to)}`);
  out.push('  classDef open fill:#fff,stroke:#C6CBD3,color:#292D34', '  classDef settled fill:#E3F4EA,stroke:#008844,color:#292D34', '  classDef turning fill:#EEEBFD,stroke:#7B68EE,color:#292D34',
    '  classDef dropped fill:#FCEAEB,stroke:#D9363E,color:#8A94A6,stroke-dasharray:4 3', '  classDef here fill:#7B68EE,stroke:#5B47D6,color:#fff,stroke-width:2px');
  return out.join('\n');
}

/* ---- positions: on a shared trail each person can hold their own view of a card, with a reason.
   The card keeps one status; positions show where people differ instead of one overwriting another. */
const POSITION_WORDS = { open: 'keep open', done: 'settle', ended: 'drop', turning: 'turning point' };
export function positionsLine(n, max = 200) {
  const p = n.positions ? Object.values(n.positions) : []; if (!p.length) return '';
  return p.map((x) => `${x.name}${x.agent ? ` (${x.agent})` : ''}: ${STATUSES[x.status] || x.status}${x.reason ? ` (${clip(x.reason, max)})` : ''}`).join('; ');
}

/* ---- Claude sessions. Several sessions can work under one account; a session that has introduced
   itself has a name (the "agent"), which goes on its stamps, and its own position on each card. */
/** A session's name as kept: spaces collapsed, at most 40 characters. Empty means none was given. */
export const agentName = (v) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
/** "Copy session" -> "copy-session": the part of a position key that says which session holds it. */
export const agentSlug = (name) => String(name || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
/**
 * The one position key an actor may write: the person's id for a hand save, `${uid}~${slug}` for a
 * Claude session with a name, and none for a Claude session without one.
 */
export function positionKey(actor) {
  if (actor.via !== 'claude') return actor.uid;
  const slug = agentSlug(actor.agent);
  return slug ? `${actor.uid}~${slug}` : null;
}
/** True when at least one person's position is not the card's own status. */
export const differs = (n) => !!n.positions && Object.values(n.positions).some((x) => x.status !== n.status);
/** Sets or clears the acting person's own position on a card. */
export function setPosition(doc, a, actor) {
  const k = positionKey(actor);
  if (!k) throw new TrailError('This session has no name yet, so its position could not be told apart from other sessions\' on this account. Call introduce first with a short name for it, such as "Copy session", then set the position.');
  const n = findCard(doc, a.card), as = actor.agent ? ` as "${actor.agent}"` : '';
  if (a.clear) { if (n.positions) { delete n.positions[k]; if (!Object.keys(n.positions).length) delete n.positions; } return { card: n, said: `Cleared your position${as} on "${n.title}".` }; }
  const status = statusOf(a.status, null); if (!status) throw new TrailError('Give a position: open, settled or dropped.');
  const reason = text(a.reason, 500); if (!reason) throw new TrailError('Say why. A position without a reason does not help the others.');
  n.positions = { ...(n.positions || {}), [k]: { name: actor.who, status, reason, at: Date.now(), ...(actor.via === 'claude' && actor.agent ? { agent: actor.agent } : {}) } };
  return { card: n, said: `Recorded your position${as} on "${n.title}": ${POSITION_WORDS[status]}. The card itself is still ${STATUSES[n.status] || 'Open'}.` };
}
/**
 * Makes sure a save can only change the saver's own position: key `uid` for a hand save, key
 * `uid~slug` for a named Claude session, and none for an unnamed one (see positionKey). Every other
 * position always comes from the stored copy; the saver's own is taken from what they sent, cleaned up.
 */
/* ---- History: what one save changed, as a list of events, for the history log. Runs after
   keepPositions and stampChanges, on the copy about to be stored, so it sees exactly what is kept.
   Each event: { at, by, uid, via, agent?, type: added | changed | removed | view, card, title, ... }. */
export function changeEvents(oldDoc, newDoc, actor) {
  const old = new Map((oldDoc ? oldDoc.nodes : []).map((n) => [n.id, n])), out = [], mine = positionKey(actor);
  const who = { by: actor.who, ...(actor.uid ? { uid: actor.uid } : {}), via: actor.via, ...(actor.via === 'claude' && actor.app ? { app: actor.app } : {}), ...(actor.via === 'claude' && actor.agent ? { agent: actor.agent } : {}) };
  // times come from the stamps this save just wrote, so the log and the stamps always agree
  const now = Math.max(Date.now(), oldDoc && oldDoc.updated ? oldDoc.updated + 1 : 0), tomb = new Map((newDoc.removed || []).map((r) => [r.id, r.at]));
  const seen = new Set();
  for (const n of newDoc.nodes) {
    seen.add(n.id);
    const o = old.get(n.id), m = n.meta || {}, base = { ...who, card: n.id, title: n.title };
    if (!o) { out.push({ at: (m.added && m.added.at) || now, ...base, type: 'added', kind: n.kind, status: n.status || 'open', parent: n.parent || null }); continue; }
    const what = [...new Set(FIELDS.filter(([k]) => field(o, k) !== field(n, k)).map(([, w]) => w))];
    if (what.length) out.push({ at: (m.changed && m.changed.at) || now, ...base, type: 'changed', what, ...(what.includes('status') ? { from: o.status || 'open', to: n.status || 'open' } : {}), ...(what.includes('title') ? { was: o.title } : {}) });
    const pa = mine && o.positions && o.positions[mine], pb = mine && n.positions && n.positions[mine];
    if (pb && (!pa || pa.status !== pb.status || pa.reason !== pb.reason)) out.push({ at: pb.at || now, ...base, type: 'view', status: pb.status, reason: pb.reason });
    else if (pa && !pb) out.push({ at: now, ...base, type: 'view', status: null });
  }
  for (const o of old.values()) if (!seen.has(o.id)) out.push({ at: tomb.get(o.id) || now, ...who, type: 'removed', card: o.id, title: o.title, parent: o.parent || null });
  return out.sort((a, b) => a.at - b.at);
}
/* For a trail saved before the log existed: what its stamps, tombstones and views still say, oldest first. */
export function derivedEvents(doc) {
  const out = [], who = (m) => ({ by: m.by, ...(m.uid ? { uid: m.uid } : {}), via: m.via, ...(m.agent ? { agent: m.agent } : {}) });
  for (const n of doc.nodes) {
    const m = n.meta || {};
    if (m.added) out.push({ at: m.added.at, ...who(m.added), type: 'added', card: n.id, title: n.title, kind: n.kind, parent: n.parent || null });
    if (m.changed) out.push({ at: m.changed.at, ...who(m.changed), type: 'changed', card: n.id, title: n.title, what: m.changed.what || [], ...(m.changed.from ? { from: m.changed.from, to: n.status || 'open' } : {}) });
    for (const [k, p] of Object.entries(n.positions || {})) if (p && p.at) out.push({ at: p.at, by: p.name, uid: k.split('~')[0], via: k.includes('~') ? 'claude' : 'hand', ...(p.agent ? { agent: p.agent } : {}), type: 'view', card: n.id, title: n.title, status: p.status, reason: p.reason });
  }
  for (const r of doc.removed || []) out.push({ at: r.at, by: r.by, via: r.via, ...(r.agent ? { agent: r.agent } : {}), type: 'removed', card: r.id, title: r.title, parent: r.parent || null });
  return out.filter((e) => typeof e.at === 'number').sort((a, b) => a.at - b.at);
}
export function keepPositions(oldDoc, newDoc, actor) {
  const old = new Map((oldDoc ? oldDoc.nodes : []).map((n) => [n.id, n])), mine = positionKey(actor);
  const agent = actor.via === 'claude' && actor.agent ? { agent: actor.agent } : {};
  for (const n of newDoc.nodes) {
    const o = old.get(n.id), out = {};
    for (const [k, p] of Object.entries((o && o.positions) || {})) if (k !== mine) out[k] = p;
    const own = mine && n.positions && n.positions[mine];
    if (own && STATUSES[own.status] && text(own.reason, 500)) {
      const was = o && o.positions && o.positions[mine];
      out[mine] = { name: actor.who, status: own.status, reason: text(own.reason, 500), at: was && was.status === own.status && was.reason === text(own.reason, 500) ? was.at : Date.now(), ...agent };
    }
    if (Object.keys(out).length) n.positions = out; else delete n.positions;
  }
}

/* ---- stickers: small personal marks on a card. Each belongs to the person who stuck it (keyed by their uid),
   even when their AI added it. Counts are only worth showing when two or more people agree. */
export const STICKERS = { star: { mark: '⭐', verb: 'starred', means: 'do not let this go' }, trophy: { mark: '🏆', verb: 'gave a trophy to', means: 'it paid off' },
  spark: { mark: '⚡', verb: 'sparked', means: 'this excites me' }, flag: { mark: '🚩', verb: 'flagged', means: 'careful' } };
/**
 * Makes sure a save can only add or remove the saver's own stickers. Everyone else's come from the stored copy;
 * the saver's own are taken from what they sent, keeping the time of any that were already there.
 */
export function keepStickers(oldDoc, newDoc, actor) {
  const old = new Map((oldDoc ? oldDoc.nodes : []).map((n) => [n.id, n])), me = actor.uid;
  for (const n of newDoc.nodes) {
    const o = old.get(n.id), was = (o && o.stickers) || {}, sent = (n.stickers && typeof n.stickers === 'object') ? n.stickers : {}, out = {};
    for (const kind of Object.keys(STICKERS)) {
      const keep = {};
      for (const [k, s] of Object.entries(was[kind] || {})) if (k !== me && s && typeof s === 'object') keep[k] = s;
      const mine = me && sent[kind] && sent[kind][me];
      if (mine) {
        const before = was[kind] && was[kind][me];
        keep[me] = before || { name: actor.who, at: Date.now(), via: actor.via === 'claude' ? 'claude' : 'hand', ...(actor.via === 'claude' && actor.agent ? { agent: actor.agent } : {}) };
      }
      if (Object.keys(keep).length) out[kind] = keep;
    }
    if (Object.keys(out).length) n.stickers = out; else delete n.stickers;
  }
}
/** Sticks (or with remove, unsticks) the acting person's own sticker on a card. */
export function stick(doc, a, actor) {
  const n = findCard(doc, a.card), kind = String(a.sticker || '').toLowerCase(), s = STICKERS[kind];
  if (!s) throw new TrailError('A sticker is star, trophy, spark or flag.');
  const all = n.stickers || {}, mine = all[kind] && all[kind][actor.uid];
  if (a.remove) {
    if (!mine) return { card: n, said: `There was no ${kind} of yours on "${n.title}" (${n.id}).` };
    const rest = { ...all[kind] }; delete rest[actor.uid];
    n.stickers = { ...all, [kind]: rest }; if (!Object.keys(rest).length) delete n.stickers[kind]; if (!Object.keys(n.stickers).length) delete n.stickers;
    return { card: n, said: `Took your ${kind} off "${n.title}" (${n.id}).` };
  }
  if (mine) return { card: n, said: `"${n.title}" (${n.id}) already has your ${kind}.` };
  n.stickers = { ...all, [kind]: { ...(all[kind] || {}), [actor.uid]: { name: actor.who, at: Date.now(), via: 'claude', ...(actor.agent ? { agent: actor.agent } : {}) } } };
  return { card: n, said: `${s.verb[0].toUpperCase() + s.verb.slice(1)} "${n.title}" (${n.id}): ${s.means}. It is your own sticker; others see it with your name.` };
}
/** "⭐2 ⚡": each kind once, with a count only when two or more people stuck it. */
export function stickerLine(n) {
  if (!n.stickers) return '';
  return Object.keys(STICKERS).filter((k) => n.stickers[k] && Object.keys(n.stickers[k]).length).map((k) => { const c = Object.keys(n.stickers[k]).length; return STICKERS[k].mark + (c > 1 ? c : ''); }).join(' ');
}
