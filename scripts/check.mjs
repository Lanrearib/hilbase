// Validates a tree document (default: data/example.json). Run: node scripts/check.mjs [file]
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATUSES = ['open', 'done', 'turning', 'ended'];
export const DEFAULT_LANES = ['general', 'supervisor', 'scope', 'design', 'theory', 'form'];
const COLOR = /^#[0-9a-fA-F]{6}$/;
export const KINDS = ['idea', 'decision', 'question', 'finding', 'event', 'task'];
export const STICKERS = ['star', 'trophy', 'spark', 'flag'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function checkData(data) {
  const out = [];
  if (!data || typeof data !== 'object') return ['document is not an object'];
  if (typeof data.id !== 'string' || !data.id) out.push('document: missing id');
  if (typeof data.title !== 'string' || !data.title.trim()) out.push('document: missing title');
  if (data.repo != null && (typeof data.repo !== 'string' || !/^https?:\/\/\S+$/.test(data.repo) || data.repo.length > 200)) out.push('document: repo must be a web address');
  if (data.deadline != null && !DATE.test(data.deadline)) out.push('document: deadline must be YYYY-MM-DD');
  if (!Array.isArray(data.nodes)) out.push('document: nodes must be a list');
  if (!Array.isArray(data.links)) out.push('document: links must be a list');
  let laneIds = DEFAULT_LANES;
  if (data.lanes != null) {
    if (!Array.isArray(data.lanes) || !data.lanes.length) out.push('document: lanes must be a non-empty list');
    else {
      laneIds = [];
      for (const l of data.lanes) {
        if (!l || typeof l.id !== 'string' || !l.id) { out.push('lane: missing id'); continue; }
        if (laneIds.includes(l.id)) out.push(`lane ${l.id}: duplicate id`);
        laneIds.push(l.id);
        if (typeof l.name !== 'string' || !l.name.trim()) out.push(`lane ${l.id}: missing name`);
        if (!COLOR.test(l.color)) out.push(`lane ${l.id}: colour must be #RRGGBB`);
      }
    }
  }
  const ids = new Set();
  for (const n of data.nodes || []) {
    if (ids.has(n.id)) out.push(`duplicate id ${n.id}`);
    ids.add(n.id);
  }
  for (const n of data.nodes || []) {
    const where = `${n.id} (${n.title})`;
    if (!n.title) out.push(`${n.id}: missing title`);
    if (!KINDS.includes(n.kind)) out.push(`${where}: unknown kind "${n.kind}"`);
    if ('type' in n) out.push(`${where}: has the old "type" field; rename it to "kind"`);
    if (n.status != null && !STATUSES.includes(n.status)) out.push(`${where}: unknown status "${n.status}"`);
    if (n.parent && !ids.has(n.parent)) out.push(`${where}: parent ${n.parent} does not exist`);
    if (n.replacedBy && !ids.has(n.replacedBy)) out.push(`${where}: replacedBy ${n.replacedBy} does not exist`);
    if (n.lane != null && !laneIds.includes(n.lane)) out.push(`${where}: unknown lane "${n.lane}"`);
    if (n.date != null && !DATE.test(n.date)) out.push(`${where}: date must be YYYY-MM-DD`);
    for (const k of ['decision', 'reason', 'outcome']) if (n[k] != null && typeof n[k] !== 'string') out.push(`${where}: ${k} must be text`);
    if (n.refs != null && (!Array.isArray(n.refs) || n.refs.length > 20 || n.refs.some((r) => typeof r !== 'string' || r.length > 300))) out.push(`${where}: refs must be a list of up to 20 short texts`);
    if (n.stickers != null) {
      // { star|trophy|spark|flag: { <person>: { name, at, via?, agent? } } }: each person's own stickers
      if (typeof n.stickers !== 'object' || Array.isArray(n.stickers)) out.push(`${where}: stickers must be an object`);
      else for (const [kind, set] of Object.entries(n.stickers)) {
        if (!STICKERS.includes(kind)) continue;   // unknown kinds are dropped by the server and the app, not refused
        if (!set || typeof set !== 'object' || Array.isArray(set)) { out.push(`${where}: sticker ${kind} must be an object`); continue; }
        for (const [who, x] of Object.entries(set)) if (!x || typeof x !== 'object' || Array.isArray(x)) out.push(`${where}: sticker ${kind} from ${who} must be an object`);   // the server fills in the name
      }
    }
  }
  // a parent chain must not loop. Linear: each card is walked once (a chain already found sound is not walked again),
  // so a large crafted trail cannot stall the server
  const parentOf = new Map((data.nodes || []).map((n) => [n.id, n.parent])), sound = new Set();
  for (const n of data.nodes || []) {
    const path = new Set();
    for (let p = n.id; p && parentOf.has(p) && !sound.has(p); p = parentOf.get(p)) {
      if (path.has(p)) { out.push(`${n.id}: parent chain loops`); break; }
      path.add(p);
    }
    for (const x of path) sound.add(x);
  }
  for (const l of data.links || []) {
    if (!ids.has(l.from) || !ids.has(l.to)) out.push(`link ${l.from} -> ${l.to} points at a missing node`);
  }
  if (data.here && !ids.has(data.here)) out.push(`here (${data.here}) does not exist`);
  // removed: cards taken off the trail, written by the server (newest last, at most 200); they need not exist any more
  if (data.removed != null) {
    if (!Array.isArray(data.removed)) out.push('document: removed must be a list');
    else {
      if (data.removed.length > 200) out.push('document: removed holds at most 200 entries');
      for (const r of data.removed) if (!r || typeof r.id !== 'string' || typeof r.title !== 'string' || typeof r.at !== 'number') { out.push('removed: each entry needs an id, a title and a time'); break; }
    }
  }
  return out;
}

if (process.argv[1]?.endsWith('check.mjs')) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const file = process.argv[2] || join(root, 'data/example.json');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const problems = checkData(data);
  const nodes = data.nodes || [];
  const blank = nodes.filter((n) => !n.reason).length;
  const approx = nodes.filter((n) => n.approx).length;
  const kinds = {};
  for (const n of nodes) kinds[n.kind] = (kinds[n.kind] || 0) + 1;
  console.log(`"${data.title}": ${(data.lanes || []).length} lanes, ${nodes.length} nodes (${Object.entries(kinds).map(([k, v]) => `${v} ${k}`).join(', ')}), ${(data.links || []).length} connections, ${blank} without a reason, ${approx} with approximate dates`);
  if (problems.length) { problems.forEach((p) => console.log('  problem:', p)); process.exitCode = 1; }
  else console.log('No problems found.');
}
