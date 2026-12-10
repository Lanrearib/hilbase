// The Claude Code capture hooks (site/hooks/hilbase.mjs), run as Claude Code runs them: JSON on stdin, JSON or nothing out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = join(dirname(fileURLToPath(import.meta.url)), '..', 'site', 'hooks', 'hilbase.mjs');
const use = (name) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name, input: {} }] } });
const EDIT = use('Edit'), READ = use('Read'), LOG = use('mcp__hilbase__add_card'), LOG_ID = use('mcp__6ae68483-c8c2__drop_option');

test('capture hooks: asks once when files changed and nothing was logged, and is quiet otherwise', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hilbase-hook-test-'));
  let n = 0;
  const stop = (lines, extra = {}) => {
    const file = join(dir, `t${++n}.jsonl`); writeFileSync(file, lines.join('\n') + '\n');
    return (id = `s${n}-${process.pid}`) => {
      const r = spawnSync(process.execPath, [HOOK, 'stop', 'tabc1234'], { input: JSON.stringify({ session_id: id, transcript_path: file, ...extra }), env: { ...process.env, TMPDIR: dir }, encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout ? JSON.parse(r.stdout) : null;
    };
  };
  try {
    const start = spawnSync(process.execPath, [HOOK, 'start', 'tabc1234'], { input: '{}', encoding: 'utf8' });
    const said = JSON.parse(start.stdout).hookSpecificOutput;
    assert.equal(said.hookEventName, 'SessionStart'); assert.match(said.additionalContext, /tabc1234/); assert.match(said.additionalContext, /dropped/);

    // other coding tools: the same reminder, in exactly the shape each one documents
    const as = (app) => JSON.parse(spawnSync(process.execPath, [HOOK, 'start', 'tabc1234', app], { input: '{}', encoding: 'utf8' }).stdout);
    assert.deepEqual(as('codex'), { hookSpecificOutput: said });
    assert.deepEqual(Object.keys(as('gemini')), ['hookSpecificOutput']); assert.equal(as('gemini').hookSpecificOutput.additionalContext, said.additionalContext);
    assert.deepEqual(as('cursor'), { additional_context: said.additionalContext });
    assert.deepEqual(as('copilot'), { additionalContext: said.additionalContext });
    assert.deepEqual(as('something-else'), { hookSpecificOutput: said }, 'an unknown tool gets the Claude Code shape');

    assert.equal(stop([READ])(), null, 'no files changed: nothing to ask');
    const once = stop([READ, EDIT]);
    const asked = once('same');
    assert.equal(asked.decision, 'block'); assert.match(asked.reason, /tabc1234/); assert.match(asked.reason, /stop without mentioning/);
    assert.equal(once('same'), null, 'it does not ask again straight away');
    assert.equal(stop([EDIT, LOG])(), null, 'already logged on Hilbase');
    assert.equal(stop([EDIT, LOG_ID])(), null, 'logged through a connection an app named by an id');
    assert.equal(stop([EDIT, LOG, EDIT])().decision, 'block', 'changed files again after logging');
    assert.equal(stop([EDIT], { stop_hook_active: true })(), null, 'never twice in a row');
    const gone = spawnSync(process.execPath, [HOOK, 'stop', 't'], { input: JSON.stringify({ session_id: 'z', transcript_path: join(dir, 'missing.jsonl') }), encoding: 'utf8' });
    assert.equal(gone.status, 0); assert.equal(gone.stdout, '', 'a missing transcript is not an error');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the Claude Code plugin carries the same hook script, runs it at session start and stop, and finds the trail by repository', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const PLUGIN = join(ROOT, 'plugin');
  assert.equal(readFileSync(join(PLUGIN, 'hooks', 'hilbase.mjs'), 'utf8'), readFileSync(HOOK, 'utf8'), 'plugin/hooks/hilbase.mjs is a copy of site/hooks/hilbase.mjs: copy it again after changing either');
  const hooks = JSON.parse(readFileSync(join(PLUGIN, 'hooks', 'hooks.json'), 'utf8')).hooks;
  assert.match(hooks.SessionStart[0].hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/hilbase\.mjs" start$/);
  assert.match(hooks.Stop[0].hooks[0].command, /\$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/hilbase\.mjs" stop$/);
  assert.equal(JSON.parse(readFileSync(join(PLUGIN, '.mcp.json'), 'utf8')).mcpServers.hilbase.url, 'https://hilbase.com/mcp');
  const market = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(market.plugins[0].source, './plugin');
  assert.match(readFileSync(join(PLUGIN, 'skills', 'hilbase', 'SKILL.md'), 'utf8'), /^---\nname: hilbase\ndescription: /);

  // no trail named: the reminder says to find it by the repository the session runs in
  const dir = mkdtempSync(join(tmpdir(), 'hilbase-repo-test-'));
  try {
    const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    if (git('init', '-q').status !== 0) return;   // no git here: the rest needs it
    git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');
    const said = (cwd) => JSON.parse(spawnSync(process.execPath, [HOOK, 'start'], { input: JSON.stringify({ cwd }), encoding: 'utf8' }).stdout).hookSpecificOutput.additionalContext;
    assert.match(said(dir), /list_trails: the one whose code is at https:\/\/github\.com\/acme\/widgets,/);
    assert.match(said(dir), /offer once to start a trail/);
    git('remote', 'set-url', 'origin', 'https://someone:secret@github.com/acme/widgets.git');
    assert.ok(!/secret/.test(said(dir)), 'a password in the remote address is never repeated');
    assert.match(said(tmpdir()), /list_trails/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
