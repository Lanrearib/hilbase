# Hilbase

Hilbase keeps the trail of how your thinking on a decision changed: the question, the options, what happened, and which options you dropped and why. It is a tree you can see, with a history of every change and who made it, and it can be updated from a conversation with Claude.

It is open source (MIT) and has no dependencies: the web app is one HTML file, and the server uses only what ships with Node.

The hosted version is at [hilbase.com](https://hilbase.com); this repository is everything it runs.

## Running it

```bash
npm start              # builds, then serves on http://localhost:8787
```

That gives you the landing page at `/`, sign-up and sign-in, the app at `/app`, and the Claude connection at `/mcp`. Data goes to `var/trailnote.db` (SQLite). Needs Node 22.13 or newer.

Hilbase needs an account: signed out, `/app` sends you to sign in. Only read-only links (`/s/…`) work without one. Trees someone made in their browser before this are offered for import when they sign in.

For working on the app itself, `npm run dev` builds, watches and serves the bare app on http://localhost:5173, where trees stay in the browser. That mode is for development and the tests, not for people using Hilbase.

## Using it

- **Tree view:** Enter adds a sibling, Tab a child, and you type the title on the card. Arrow keys move, 1 to 6 set the kind, S the status, Delete removes a branch, Ctrl or ⌘ + Z undoes. Drag a card onto another to move it. The ? button lists everything.
- **Cards** have a kind (idea, decision, question, finding, event, task), a status (open, settled, turning point, dropped) and three notes whose labels follow the kind. Only the title is required.
- **Dropped options stay on the tree** with their reason. That record is the point.
- **History:** every change to a trail, with a lane for each person: who added, changed, settled, dropped or removed each card, and when. Filled dots were made by hand, rings through Claude. Select one to open the card. History needs an account (the hosted version); a trail started before it existed shows each card's first and latest change.
- **Files:** save any tree as a file, import one, or back up everything as one file.

## Sharing a trail

Press **Share** in the top bar (hosted version, signed in; it is also in a tree's ⋯ menu).

- **Invite link:** the easy way for a team. One link per trail, set to "can edit" or "can read". Whoever opens it signs in, or creates an account, and lands on the trail. Change what it allows or turn it off at any time; a read link never takes editing away from someone who has it.
- **Read-only link:** anyone with the link can read the trail, with no account. Turn it off at any time.
- **People:** add someone's email as "can edit" or "can read". The trail appears in their list when they sign in, or sign up, with that address. Hilbase sends no email, so tell them yourself.
- **Whose cards:** on a shared trail every card carries the initials of the person who added it (hover for the name). The funnel button in the top bar lists everyone, with a checkbox each. Tick yourself to focus on your own work, or two people to see their cards together: their cards stay clear, the cards they branch from stay readable with the lines between, and the rest fade. A person's cards include those their Claude added.
- **Where people stand:** anyone who can edit may add their own view of a card (keep it open, settle it, drop it) with a reason, without changing the card for everyone. Cards where views differ are marked.
- **Your own place:** on a shared trail each person has their own "You are here". Moving yours, by hand or through Claude, does not move anyone else's.
- **Claude and other people's cards:** on a shared trail, Claude will not settle or drop a card someone else added. It records your view of it instead. You can still change any card by hand.

**Two people at once.** If you and someone else change a trail at the same time, both sets of changes are merged. Only when you both change the same thing on the same card does Hilbase ask: theirs stays in the trail and yours is offered back with "Use mine", so nothing is lost.

Other people see your display name, never your email. Change the name in the account menu.

## Connecting Claude

Sign in, open the account menu (the person icon) and choose **Create a connection key**. It shows a command like this once:

```bash
claude mcp add --transport http trailnote https://your-host/mcp --header "Authorization: Bearer tn_..."
```

For the **Claude desktop app's chat**, which starts connectors as local programs, add this to its `claude_desktop_config.json` and restart the app:

```json
{ "mcpServers": { "trailnote": { "command": "node", "args": ["/path/to/trailnote/server/stdio-bridge.mjs"],
    "env": { "TRAILNOTE_URL": "https://your-host", "TRAILNOTE_KEY": "tn_..." } } } }
```

**Claude on the web, the desktop app and phones:** add Hilbase once as a custom connector in your Claude settings (Connectors), with the address `https://your-host/mcp`. Claude asks you to sign in to Hilbase and allow it; no key to copy. The connection is listed with your keys in the account menu, and removing it there disconnects it. This needs the server on a public HTTPS address. Claude Code can do the same: `claude mcp add --transport http trailnote https://your-host/mcp`, then `/mcp` in Claude Code to sign in.

After that you can say "log this on Hilbase", "drop that option because…" or "show my trail" in Claude. When you come back to a project, Claude reads a short view of its trail (decisions, open questions, where you are, and why options were dropped) to pick up where you left off. Changes appear live in the open app, and each is one undo step. Claude can add cards one at a time or several at once, move, update, settle and drop them, record events, link cards and mark where you are. It cannot delete a card. Ask it to "show the trail as a diagram" to see the tree without leaving the conversation.

Every card records who added it and who last changed it, by hand or through Claude, and the app shows that under the card's details. Everything Claude can do, you can also do by hand: the app does not need an AI.

**Claude Code plugin (recommended for Claude Code).** One install connects Hilbase and makes it automatic, with no key to copy:

```bash
/plugin marketplace add Lanrearib/hilbase
/plugin install hilbase@hilbase
```

Then run `/mcp`, choose hilbase and sign in. From then on, every session starts by finding the project's trail (by the repository it is linked to with `set_repo`, or by its title) and reading it. When a session has changed files and logged nothing, Claude is asked once to log any decision or dead end. The plugin is in `plugin/`: the connection, a skill, and the same two hooks as "Add automatic reminders" in the app.

**So it just works.** Claude reads a project's trail when work on it starts, and logs decisions as they happen, saying in one line what it logged, instead of asking each time. To stop Claude Code asking permission each time it uses Hilbase, add `"mcp__trailnote"` to `permissions.allow` in `~/.claude/settings.json`. In the Claude desktop app, choose "Always allow" the first time each Hilbase action comes up.

**Feedback.** Anyone signed in can send feedback from the help menu or the account menu. Their Claude can also send it with the `send_feedback` tool, when they struggle with Hilbase and agree to send it. It is stored with their name and email so you can reply.

**Several Claude sessions on one trail.** Sessions can share one account and one connection key. Ask each one to introduce itself with a short name ("Copy session"). Its cards then say which session wrote them, and it keeps its own view under "Where people stand". Before each big step, a session can ask what has changed since it last looked (`changes_since`), instead of reading the whole trail again; removed cards and new views show up there too. On a shared trail Claude can find it by anyone's id for it, not only yours. A session started before a tool was added is told to restart.

## Hosting it yourself

To run it on Fly.io with continuous backups, follow `docs/DEPLOY.md`.

```bash
docker build -t trailnote .
docker run -p 8787:8787 -v trailnote-data:/data trailnote
```

- Put it behind HTTPS. The container sets `TRAILNOTE_SECURE=1`, which marks the session cookie Secure; your proxy should also send `X-Forwarded-Proto: https`.
- All data is the single file `/data/trailnote.db`. Back that file up.
- Settings: `TRAILNOTE_ADMINS` (comma-separated emails of the people who may read feedback at `/admin/feedback`), `PORT` (default 8787), `TRAILNOTE_DB` (path to the database), `TRAILNOTE_SECURE`, and `TRAILNOTE_LIVE=0` to turn off instant updates on hosts that cannot hold connections open. Pages then catch up each time they are returned to.
- Before inviting the public, put your name and a contact address on `site/privacy.html`.

**Not built yet:** payments. Password reset and email confirmation need a Resend key (`RESEND_API_KEY`; see `docs/DEPLOY.md`); without one, reset links are printed to the console in development. Sign-in attempts are rate limited in memory, per server process.

## Project layout

```
src/main.js, src/styles.css   the web app (one IIFE, ES5 style)
data/example.json             the example tree offered to new users
scripts/build.mjs             bundles the app into dist/index.html
scripts/check.mjs             validates a tree document; the server uses it too
server/server.mjs             pages, accounts, trees API, live updates, /mcp
server/db.mjs                 SQLite storage: users, sessions, keys, trees
server/mcp.mjs                the Claude connection (MCP over HTTP) and its tools
server/tools.mjs              the tool list and standing guidance for Claude
server/stdio-bridge.mjs       local bridge for apps that start connectors as programs
server/trail.mjs              pure operations on a tree, used by the tools
site/                         landing, sign-in and privacy pages
tests/                        smoke tests (app), server tests, a headless-Chrome driver
CLAUDE.md                     working notes, data model and conventions
```

## Tests

```bash
npm test               # 100 tests; the browser ones need Chrome or Chromium
npm run check          # validates data/example.json
```

## Contributing

Issues and pull requests are welcome. Keep it dependency-free, keep the app one file, and add a test when you fix a bug. `CLAUDE.md` has the code map and the wording rules for interface text.

Found a security problem? Please do not open a public issue: see `SECURITY.md`.

## Licence

MIT. See `LICENSE`.
