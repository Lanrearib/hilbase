#!/usr/bin/env node
// Hilbase capture hooks for Claude Code. Node built-ins only. Served at /hooks/hilbase.mjs;
// "Use in a code project" in the app gives the two things to copy: where to save this file, and the settings.
//
//   node hilbase.mjs start <trail> [app]   session start: tell the agent to read the trail before choosing an approach
//   node hilbase.mjs stop  <trail>         Claude Code's Stop: if files changed and nothing was logged since, ask once to log it
//
// The start reminder also speaks the formats of other coding tools; name one as [app]: codex, cursor, gemini or copilot
// (default claude). Each prints exactly what that tool's documentation says it reads, and nothing else.
// The stop check is Claude Code only: it reads the session transcript, which the other tools do not document.
//
// The stop check never asks twice in a row, never more than once every QUIET_MINUTES,
// and stays silent when the session changed no files or already logged to Hilbase.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const QUIET_MINUTES = 30;
const mode = process.argv[2];
const trail = process.argv[3] || '';
const named = trail ? `the Hilbase trail ${trail}` : "this project's Hilbase trail";

// A file edit or a commit made by the agent, as it appears in the session transcript.
const EDIT = /"type":"tool_use"[^\n]*"name":"(Edit|Write|NotebookEdit)"|"name":"Bash"[^\n]*git commit/;
// A write to Hilbase. The connection can carry any name (hilbase, trailnote, or an id an app gives it),
// so this goes by the tool, not the server.
const LOGGED = /"type":"tool_use"[^\n]*"name":"mcp__[^"]*__(add_card|add_cards|drop_option|settle|update_card|record_event|set_position|create_trail|link_cards|move_card)"/;

function input() {
  try { return JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { return {}; }
}
// The web address of the git repository in dir (origin), or '' outside one.
function repoOf(dir) {
  try {
    const r = spawnSync('git', ['-C', dir, 'config', '--get', 'remote.origin.url'], { encoding: 'utf8', timeout: 2000 });
    const url = (r.stdout || '').trim().replace(/\.git$/, '');
    const ssh = /^git@([^:]+):(.+)$/.exec(url);
    if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
    return /^https?:\/\//.test(url) ? url.replace(/\/\/[^@/]+@/, '//') : '';
  } catch { return ''; }
}
function out(obj) { process.stdout.write(JSON.stringify(obj)); }

if (mode === 'start') {
  // With no trail named (the Claude Code plugin), find it by the repository the session runs in.
  const repo = trail ? '' : repoOf(input().cwd || process.cwd());
  const find = trail ? '' :
    `Find this project's trail first with list_trails${repo ? `: the one whose code is at ${repo}, otherwise the one whose title matches this project` : ', by a title that matches this project'}. ` +
    'If none matches, do not make one now: when the first real decision comes up, offer once to start a trail for this project with create_trail, and link it with set_repo. ';
  const say =
    (trail ? `This project keeps its decisions on ${named}. ` : 'This person keeps their decisions on Hilbase. ' + find) +
    'Before choosing an approach, a library or a design, read the trail: changes_since if you have read it before in this session, otherwise the short show_trail. ' +
    'If an option was dropped, say so with its reason instead of proposing it again. ' +
    'When a decision is made or an approach is abandoned, log it there in the moment.';
  // What each tool reads from a session-start hook, per its own documentation (read 2026-11-30).
  const FORMATS = {
    claude: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: say } },
    codex: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: say } },
    gemini: { hookSpecificOutput: { additionalContext: say } },
    cursor: { additional_context: say },
    copilot: { additionalContext: say },
  };
  out(FORMATS[process.argv[4]] || FORMATS.claude);
  process.exit(0);
}

if (mode === 'stop') {
  const inp = input();
  // Claude is already continuing because of a stop hook: never ask twice in a row.
  if (inp.stop_hook_active || !inp.session_id || !inp.transcript_path || !existsSync(inp.transcript_path)) process.exit(0);

  const markFile = join(tmpdir(), `hilbase-hook-${String(inp.session_id).replace(/[^\w-]/g, '')}.json`);
  let mark = { line: 0, asked: 0 };
  try { mark = { ...mark, ...JSON.parse(readFileSync(markFile, 'utf8')) }; } catch { /* first check of this session */ }

  const lines = readFileSync(inp.transcript_path, 'utf8').split('\n');
  let edits = 0;
  for (let i = mark.line; i < lines.length; i++) {
    if (LOGGED.test(lines[i])) { edits = 0; mark.line = i + 1; }   // logged: what came before is covered
    else if (EDIT.test(lines[i])) edits++;
  }
  const save = () => { try { writeFileSync(markFile, JSON.stringify(mark)); } catch { /* a read-only temp folder only means it may ask again */ } };

  if (!edits || Date.now() - mark.asked < QUIET_MINUTES * 60000) { save(); process.exit(0); }

  mark.line = lines.length;
  mark.asked = Date.now();
  save();
  out({
    decision: 'block',
    reason:
      `Hilbase check: files changed in this session and nothing has been logged on ${named} since. ` +
      'If a decision was made, changed or reversed, or an approach was tried and abandoned, log it now ' +
      '(add_card for a decision, drop_option with the reason for a dead end, the files and commits as its code) ' +
      'and say so in one line. If nothing of that kind happened, stop without mentioning this check.',
  });
  process.exit(0);
}

process.exit(0);
