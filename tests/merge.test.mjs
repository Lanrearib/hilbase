// merge3 from the app, run on its own in Node: the functions are lifted from src/main.js by name,
// so the test checks the real code without a browser or a server.
// Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../src/main.js'), 'utf8');
/** The text of a top-level `function name(...){...}` in main.js, found by matching braces. */
function lift(name) {
  const start = src.indexOf('\nfunction ' + name + '(');
  assert.ok(start >= 0, name + ' is in main.js');
  let i = src.indexOf('{', start), depth = 0;
  for (; i < src.length; i++) { if (src[i] === '{') depth++; else if (src[i] === '}' && --depth === 0) break; }
  return src.slice(start, i + 1);
}
const merge3 = new Function('cloud', ['clone', 'canon', 'same', 'unionRemoved', 'merge3'].map(lift).join('\n') + '\nreturn merge3;')({ id: 'u_me', name: 'Me' });

const doc = (nodes, removed) => ({ id: 't', title: 'T', here: null, lanes: [{ id: 'general', name: 'General', color: '#5B6B82' }], links: [], nodes, ...(removed ? { removed } : {}) });
const card = (id, title, extra = {}) => ({ id, parent: null, kind: 'idea', status: 'open', title, decision: '', reason: '', outcome: '', ...extra });
const tomb = (id, at, agent) => ({ id, title: id, parent: null, at, by: 'Me', via: agent ? 'claude' : 'hand', ...(agent ? { agent } : {}) });

test('merging keeps every removed card from both sides, once each, oldest first', () => {
  const base = doc([card('a', 'A')], [tomb('x', 1)]);
  const mine = doc([card('a', 'A mine')], [tomb('x', 1), tomb('y', 3)]);
  const theirs = doc([card('a', 'A')], [tomb('x', 1), tomb('z', 2, 'Copy session')]);
  const r = merge3(base, mine, theirs);
  assert.deepEqual(r.doc.removed.map((t) => t.id), ['x', 'z', 'y']);
  assert.equal(r.doc.removed[1].agent, 'Copy session');
  assert.equal(r.doc.nodes[0].title, 'A mine');
  assert.equal(merge3(doc([card('a', 'A')]), doc([card('a', 'B')]), doc([card('a', 'A')])).doc.removed, undefined, 'no list appears from nothing');
});

test('merging keeps the Claude sessions’ views as the server has them, and only my own hand view from this page', () => {
  const p = (status, reason, agent) => ({ name: 'Me', status, reason, at: 1, ...(agent ? { agent } : {}) });
  const base = doc([card('a', 'A', { positions: { u_me: p('open', 'base') } })]);
  const mine = doc([card('a', 'A', { positions: { u_me: p('done', 'mine'), 'u_me~copy-session': p('open', 'stale', 'Copy session') } })]);
  const theirs = doc([card('a', 'A', { positions: { u_me: p('open', 'base'), 'u_me~copy-session': p('ended', 'fresh', 'Copy session'), 'u_bo~research': p('open', 'theirs', 'Research') } })]);
  const pos = merge3(base, mine, theirs).doc.nodes[0].positions;
  assert.equal(pos.u_me.reason, 'mine');
  assert.equal(pos['u_me~copy-session'].reason, 'fresh', 'a session’s view is never written from the page');
  assert.equal(pos['u_bo~research'].reason, 'theirs');
});

test('merging stickers keeps everyone else’s as the server has them, and only my own from this page', () => {
  const s = (name) => ({ name, at: 1, via: 'hand' });
  const base = doc([card('a', 'A', { stickers: { star: { u_bo: s('Bo') } } })]);
  // I add a spark and a star on this page; meanwhile Bo removes his star and Chi adds one
  const mine = doc([card('a', 'A', { stickers: { star: { u_bo: s('Bo'), u_me: s('Me') }, spark: { u_me: s('Me') } } })]);
  const theirs = doc([card('a', 'A', { stickers: { star: { u_chi: s('Chi') } } })]);
  const st = merge3(base, mine, theirs).doc.nodes[0].stickers;
  assert.deepEqual(Object.keys(st.star).sort(), ['u_chi', 'u_me'], 'Bo’s removal and Chi’s star both kept, plus mine');
  assert.deepEqual(Object.keys(st.spark), ['u_me']);
  // taking my own sticker off on this page removes only mine
  const off = merge3(doc([card('a', 'A', { stickers: { star: { u_me: s('Me'), u_chi: s('Chi') } } })]), doc([card('a', 'A', { stickers: { star: { u_chi: s('Chi') } } })]), doc([card('a', 'A', { stickers: { star: { u_me: s('Me'), u_chi: s('Chi') } } })])).doc.nodes[0].stickers;
  assert.deepEqual(Object.keys(off.star), ['u_chi']);
});

test('merging code links keeps both sides’ additions and each side’s removals, without a clash', () => {
  const base = doc([card('a', 'A', { refs: ['abc1234', '#4'] })]);
  const mine = doc([card('a', 'A', { refs: ['abc1234', 'src/app.js:12'] })]);      // I took #4 off and added a file
  const theirs = doc([card('a', 'A', { refs: ['abc1234', '#4', '#9'] })]);          // an AI added #9
  const r = merge3(base, mine, theirs);
  assert.deepEqual(r.doc.nodes[0].refs, ['abc1234', '#9', 'src/app.js:12']);
  assert.equal(r.aside.length, 0);
  const gone = merge3(doc([card('a', 'A', { refs: ['x'] })]), doc([card('a', 'A')]), doc([card('a', 'A', { refs: ['x'] })]));
  assert.equal(gone.doc.nodes[0].refs, undefined, 'taking the last one off leaves no empty list');
});

test('code links open in the trail’s repository', () => {
  const refLink = new Function(lift('refLink') + '\nreturn refLink;')();
  const repo = 'https://github.com/o/r';
  assert.equal(refLink('#42', repo).url, repo + '/issues/42');
  assert.equal(refLink('PR #42', repo).url, repo + '/issues/42');
  assert.deepEqual(refLink('3f9a2c1d', repo), { url: repo + '/commit/3f9a2c1d', label: '3f9a2c1' });
  assert.equal(refLink('src/app.js:120', repo).url, repo + '/blob/HEAD/src/app.js#L120');
  assert.equal(refLink('src/app.js:10-20', repo).url, repo + '/blob/HEAD/src/app.js#L10-L20');
  assert.equal(refLink('https://example.com/x', null).url, 'https://example.com/x');
  assert.equal(refLink('#42', null).url, null, 'without a repository a number stays text');
  assert.equal(refLink('the login bug', repo).url, null);
});
