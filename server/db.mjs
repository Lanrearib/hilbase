// Storage for the hosted Hilbase: users, sessions, connection keys and trees,
// in one SQLite file using Node's built-in driver (no packages).
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
const scryptAsync = promisify(scrypt);
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { hereView } from './trail.mjs';

// trailBytes: one trail, however it is written (a save by hand is already held to `body`); mcpCalls: AI requests per person per 10 minutes
export const LIMITS = { trees: 200, nodes: 2000, body: 1024 * 1024, trailBytes: 1024 * 1024, tokens: 10, members: 25, accountBytes: 20 * 1024 * 1024, mcpCalls: 600 };
const DAY = 864e5;
export const SESSION_DAYS = 30;
export const AGENT_SESSION_DAYS = 14;   // a Claude session's id is forgotten after this long unused

const sha = (s) => createHash('sha256').update(s).digest('hex');
const id = (p) => p + randomBytes(9).toString('base64url');

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass TEXT NOT NULL, plan TEXT NOT NULL DEFAULT 'beta', created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, last_used INTEGER);
    CREATE TABLE IF NOT EXISTS trees (user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL, doc TEXT NOT NULL, rev INTEGER NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (user, id));
    CREATE TABLE IF NOT EXISTS revs (user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tree TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user, tree, rev));
    CREATE TABLE IF NOT EXISTS shares (token TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tree TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (user, tree));
    CREATE TABLE IF NOT EXISTS events (owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tree TEXT NOT NULL, rev INTEGER NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS events_tree ON events (owner, tree, at);
    CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT REFERENCES users(id) ON DELETE SET NULL, at INTEGER NOT NULL, via TEXT NOT NULL, agent TEXT, trail TEXT, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tree TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (owner, tree));
    CREATE TABLE IF NOT EXISTS members (key TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, tree TEXT NOT NULL, email TEXT NOT NULL, role TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (owner, tree, email));
    CREATE TABLE IF NOT EXISTS invite_requests (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '', at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'new', invite TEXT);
    CREATE TABLE IF NOT EXISTS signup_invites (token TEXT PRIMARY KEY, created_by TEXT REFERENCES users(id) ON DELETE SET NULL, note TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by TEXT REFERENCES users(id) ON DELETE SET NULL, used_at INTEGER);
    CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_codes (hash TEXT PRIMARY KEY, client TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS email_checks (hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS password_resets (hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS agent_sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, key TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE, agent TEXT, tools TEXT, created INTEGER NOT NULL, last_seen INTEGER NOT NULL);
  `);
  // email confirmation: accounts made before it existed count as confirmed
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'verified')) { db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0'); db.exec('UPDATE users SET verified = 1'); }
  // how someone came onto a shared trail: 1 = through an invite link (they hold the link), 0 = added by email (needs a confirmed email)
  if (!db.prepare('PRAGMA table_info(members)').all().some((c) => c.name === 'by_link')) db.exec('ALTER TABLE members ADD COLUMN by_link INTEGER NOT NULL DEFAULT 0');
  // a trail shared by email waits until the person accepts it; memberships from before this count as accepted
  if (!db.prepare('PRAGMA table_info(members)').all().some((c) => c.name === 'accepted')) db.exec('ALTER TABLE members ADD COLUMN accepted INTEGER NOT NULL DEFAULT 1');
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'name')) db.exec("ALTER TABLE users ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  // when the one-time "what almost made you give up?" question was shown (answered or not), so it is asked once
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'asked_feedback')) db.exec('ALTER TABLE users ADD COLUMN asked_feedback INTEGER');
  // when this person's AI was first told about stickers (once, on a log), so it is told once
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'told_stickers')) db.exec('ALTER TABLE users ADD COLUMN told_stickers INTEGER');
  // a key can also be an OAuth grant: then it belongs to a registered client, expires, and is renewed with a refresh token
  const tokenCols = db.prepare('PRAGMA table_info(tokens)').all().map((c) => c.name);
  for (const [col, type] of [['client', 'TEXT'], ['expires', 'INTEGER'], ['refresh', 'TEXT'], ['refresh_prev', 'TEXT'], ['refresh_prev_until', 'INTEGER']])
    if (!tokenCols.includes(col)) db.exec(`ALTER TABLE tokens ADD COLUMN ${col} ${type}`);
  const nameFrom = (email) => email.split('@')[0].slice(0, 40) || 'Someone';
  const q = (sql) => db.prepare(sql);

  // scrypt runs off the main thread, so sign-ins never hold up other requests
  async function hashPassword(pw) { const salt = randomBytes(16); return 'scrypt$' + salt.toString('hex') + '$' + (await scryptAsync(pw, salt, 32)).toString('hex'); }
  async function checkPassword(pw, stored) {
    const [, salt, hash] = String(stored).split('$'); if (!salt || !hash) return false;
    const a = await scryptAsync(pw, Buffer.from(salt, 'hex'), 32), b = Buffer.from(hash, 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  }
  const publicUser = (u) => u && { id: u.id, email: u.email, name: u.name || nameFrom(u.email), plan: u.plan, created: u.created, verified: !!u.verified };
  // a trail shared by typing someone's email reaches them once they have confirmed that email and accepted it;
  // one joined through an invite link always does (holding the link, and choosing Join, is the acceptance)
  const shareOk = (user, m = '') => ' AND ' + m + 'accepted = 1' + (user.verified ? '' : ' AND ' + m + 'by_link = 1');
  const row = (r, extra) => ({ ...JSON.parse(r.doc), id: r.id, rev: r.rev, updated: r.updated, ...extra });

  return {
    close: () => db.close(),

    // ---- accounts
    async createUser(email, password, verified = false) {
      if (q('SELECT 1 FROM users WHERE email = ?').get(email)) return null;
      const pass = await hashPassword(password);
      if (q('SELECT 1 FROM users WHERE email = ?').get(email)) return null;   // made while hashing
      const u = { id: id('u_'), email, name: nameFrom(email), pass, plan: 'beta', created: Date.now() };
      q('INSERT INTO users (id, email, name, pass, plan, created, verified) VALUES (?, ?, ?, ?, ?, ?, ?)').run(u.id, u.email, u.name, u.pass, u.plan, u.created, verified ? 1 : 0);
      u.verified = verified ? 1 : 0;
      return publicUser(u);
    },
    async verifyUser(email, password) {
      const u = q('SELECT * FROM users WHERE email = ?').get(email);
      // hash anyway when the user is unknown, so timing does not reveal which emails exist
      if (!u) { await hashPassword(password); return null; }
      return (await checkPassword(password, u.pass)) ? publicUser(u) : null;
    },
    async checkUserPassword(userId, password) { const u = q('SELECT pass FROM users WHERE id = ?').get(userId); return !!u && checkPassword(password, u.pass); },
    /** Sets a new password and signs out every other session. */
    async setPassword(userId, password, keepSecret) {
      q('UPDATE users SET pass = ? WHERE id = ?').run(await hashPassword(password), userId);
      q('DELETE FROM sessions WHERE user = ? AND hash != ?').run(userId, keepSecret ? sha(keepSecret) : '');
      q('DELETE FROM password_resets WHERE user = ?').run(userId);   // a link asked for earlier no longer works
    },
    /** Disconnects every connection key and AI app (OAuth grant) and forgets its sessions: after a password reset,
     *  nobody who had the account before keeps a way in. Returns how many were removed. */
    revokeAccess(userId) {
      const n = q('SELECT COUNT(*) AS n FROM tokens WHERE user = ?').get(userId).n;
      q('DELETE FROM agent_sessions WHERE user = ?').run(userId);
      q('DELETE FROM tokens WHERE user = ?').run(userId);
      return n;
    },
    /** A link to confirm the email address, valid 7 days; only its hash is kept, and a new one replaces the last. */
    createEmailCheck(userId) {
      const secret = randomBytes(24).toString('base64url');
      q('DELETE FROM email_checks WHERE user = ? OR expires < ?').run(userId, Date.now());
      q('INSERT INTO email_checks (hash, user, expires) VALUES (?, ?, ?)').run(sha(secret), userId, Date.now() + 7 * 86400e3);
      return secret;
    },
    /** Uses up a confirmation link and marks the email confirmed. Returns the person's id, or null. */
    takeEmailCheck(secret) {
      if (!secret) return null;
      const h = sha(String(secret)), r = q('SELECT * FROM email_checks WHERE hash = ?').get(h);
      if (!r) return null;
      q('DELETE FROM email_checks WHERE hash = ?').run(h);
      if (r.expires < Date.now()) return null;
      this.setVerified(r.user);
      return r.user;
    },
    setVerified(userId) { q('UPDATE users SET verified = 1 WHERE id = ?').run(userId); q('DELETE FROM email_checks WHERE user = ?').run(userId); },
    /** Total size of a person's own trails, for the per-account cap. */
    accountBytes(userId) { return q('SELECT COALESCE(SUM(length(doc)), 0) AS n FROM trees WHERE user = ?').get(userId).n; },
    userById(userId) { return publicUser(q('SELECT * FROM users WHERE id = ?').get(userId)); },
    setName(userId, name) { q('UPDATE users SET name = ? WHERE id = ?').run(name, userId); },
    deleteUser(userId) {
      // memberships are kept by email, so they go too: whoever signs up later with this address must not inherit them
      const u = q('SELECT email FROM users WHERE id = ?').get(userId);
      if (u) q('DELETE FROM members WHERE email = ?').run(u.email);
      q('DELETE FROM users WHERE id = ?').run(userId);
    },

    // ---- browser sessions (the cookie holds the secret; only its hash is stored)
    createSession(userId) {
      const secret = randomBytes(32).toString('base64url'), now = Date.now();
      q('INSERT INTO sessions (hash, user, created, expires) VALUES (?, ?, ?, ?)').run(sha(secret), userId, now, now + SESSION_DAYS * DAY);
      return secret;
    },
    sessionUser(secret) {
      if (!secret) return null;
      const s = q('SELECT user, expires FROM sessions WHERE hash = ?').get(sha(secret));
      if (!s) return null;
      if (s.expires < Date.now()) { q('DELETE FROM sessions WHERE hash = ?').run(sha(secret)); return null; }
      return publicUser(q('SELECT * FROM users WHERE id = ?').get(s.user));
    },
    endSession(secret) { if (secret) q('DELETE FROM sessions WHERE hash = ?').run(sha(secret)); },
    /** A one-time link to set a new password, valid for an hour. Only its hash is kept; asking again replaces the last one. */
    createPasswordReset(userId, ms = 60 * 60e3) {
      const secret = randomBytes(24).toString('base64url'), now = Date.now();
      q('DELETE FROM password_resets WHERE user = ? OR expires < ?').run(userId, now);
      q('INSERT INTO password_resets (hash, user, created, expires) VALUES (?, ?, ?, ?)').run(sha(secret), userId, now, now + ms);
      return secret;
    },
    /** True if the link is unused and in date (without using it up). */
    checkPasswordReset(secret) { const r = secret && q('SELECT expires FROM password_resets WHERE hash = ?').get(sha(String(secret))); return !!r && r.expires >= Date.now(); },
    /** Uses up a reset link: returns the person's id, or null if it is unknown, used or out of date. */
    takePasswordReset(secret) {
      if (!secret) return null;
      const h = sha(String(secret)), r = q('SELECT * FROM password_resets WHERE hash = ?').get(h);
      if (!r) return null;
      q('DELETE FROM password_resets WHERE hash = ?').run(h);
      return r.expires < Date.now() ? null : r.user;
    },

    // ---- connection keys for Claude (shown once; only the hash is stored)
    createToken(userId, name) {
      if (q('SELECT COUNT(*) AS n FROM tokens WHERE user = ? AND client IS NULL').get(userId).n >= LIMITS.tokens) return null;
      const secret = 'tn_' + randomBytes(24).toString('base64url'), t = { id: id('k_'), name: String(name || 'Claude').slice(0, 60), created: Date.now() };
      q('INSERT INTO tokens (id, user, name, hash, created) VALUES (?, ?, ?, ?, ?)').run(t.id, userId, t.name, sha(secret), t.created);
      return { ...t, secret };
    },
    listTokens(userId) { return q('SELECT id, name, created, last_used, client IS NOT NULL AS signedIn FROM tokens WHERE user = ? ORDER BY created').all(userId).map((t) => ({ ...t, signedIn: !!t.signedIn })); },
    deleteToken(userId, tokenId) { return q('DELETE FROM tokens WHERE user = ? AND id = ?').run(userId, tokenId).changes > 0; },
    tokenUser(secret) {
      if (!secret || !secret.startsWith('tn_')) return null;
      const t = q('SELECT id, user, expires FROM tokens WHERE hash = ?').get(sha(secret));
      if (!t || (t.expires && t.expires < Date.now())) return null;
      q('UPDATE tokens SET last_used = ? WHERE id = ?').run(Date.now(), t.id);
      const t2 = q('SELECT k.name, c.name AS app FROM tokens k LEFT JOIN oauth_clients c ON c.id = k.client WHERE k.id = ?').get(t.id);
      // an AI app that signed in names itself; Claude, and pasted keys (made for Claude), stay "Claude"
      const app = t2.app && !/claude/i.test(t2.app) ? t2.app.slice(0, 40) : null;
      return { ...publicUser(q('SELECT * FROM users WHERE id = ?').get(t.user)), keyName: t2.name, keyId: t.id, ...(app ? { app } : {}) };
    },

    // ---- invite links for a closed test: an admin makes one per person and sends it however they like.
    // A link lets one person create an account, even when the invite list would not; it expires unused.
    createSignupInvite(adminId, note, days) {
      const t = { token: randomBytes(12).toString('base64url'), note: String(note || '').replace(/\s+/g, ' ').trim().slice(0, 80), created: Date.now() };
      t.expires = t.created + days * DAY;
      q('INSERT INTO signup_invites (token, created_by, note, created, expires) VALUES (?, ?, ?, ?, ?)').run(t.token, adminId, t.note, t.created, t.expires);
      return t;
    },
    /** Invite links, newest first: everyone's for an admin (byUser null), or only the ones this person made. */
    listSignupInvites(byUser = null) {
      return q(`SELECT i.token, i.note, i.created, i.expires, i.used_at, u.name AS used_name, u.email AS used_email FROM signup_invites i LEFT JOIN users u ON u.id = i.used_by ${byUser ? 'WHERE i.created_by = ?' : ''} ORDER BY i.created DESC LIMIT 200`).all(...(byUser ? [byUser] : []))
        .map((r) => ({ token: r.token, note: r.note, created: r.created, expires: r.expires, usedAt: r.used_at || null, usedBy: r.used_at ? (r.used_name || nameFrom(r.used_email || '')) || 'a deleted account' : null }));
    },
    /** Who sent a link that still works: { from } or null when it is unknown, used or expired. */
    signupInvite(token) {
      const r = token && q('SELECT i.used_at, i.expires, u.name, u.email FROM signup_invites i LEFT JOIN users u ON u.id = i.created_by WHERE i.token = ?').get(String(token));
      if (!r || r.used_at || r.expires < Date.now()) return null;
      return { from: r.name || (r.email ? nameFrom(r.email) : 'Hilbase') };
    },
    /** Marks a link used by this new account. Only an unused, unexpired link can be used, once. */
    useSignupInvite(token, userId) {
      return q('UPDATE signup_invites SET used_by = ?, used_at = ? WHERE token = ? AND used_at IS NULL AND expires >= ?').run(userId, Date.now(), String(token), Date.now()).changes > 0;
    },
    /** Cancels an unused link: anyone's for an admin (byUser null), otherwise only one this person made. A cancelled link frees its place. */
    cancelSignupInvite(token, byUser = null) { return q(`DELETE FROM signup_invites WHERE token = ? AND used_at IS NULL${byUser ? ' AND created_by = ?' : ''}`).run(String(token), ...(byUser ? [byUser] : [])).changes > 0; },
    /** How many links this person has made that still count: used ones, and unused ones not cancelled. */
    invitesMadeBy(userId) { return q('SELECT COUNT(*) AS n FROM signup_invites WHERE created_by = ?').get(userId).n; },

    // ---- requests for an invite, from people who found the site: the admin approves (which makes a link) or dismisses
    /** Records or refreshes a request. Says nothing about whether the email has an account. */
    requestInvite(email, note) {
      const n = String(note || '').replace(/\s+/g, ' ').trim().slice(0, 300), now = Date.now(), was = q('SELECT id, status FROM invite_requests WHERE email = ?').get(email);
      if (was) { if (was.status !== 'approved') q("UPDATE invite_requests SET note = ?, at = ?, status = 'new' WHERE id = ?").run(n, now, was.id); return; }
      q('INSERT INTO invite_requests (id, email, note, at) VALUES (?, ?, ?, ?)').run(id('r_'), email, n, now);
    },
    listInviteRequests() {
      return q("SELECT r.id, r.email, r.note, r.at, r.status, r.invite, (SELECT 1 FROM users u WHERE u.email = r.email) AS has_account FROM invite_requests r WHERE r.status != 'dismissed' ORDER BY r.status = 'new' DESC, r.at DESC LIMIT 200").all()
        .map((r) => ({ id: r.id, email: r.email, note: r.note, at: r.at, status: r.status, invite: r.invite || null, hasAccount: !!r.has_account }));
    },
    /** Approves a request: makes a one-person invite link for it (or returns the one already made). */
    approveInviteRequest(requestId, adminId, days) {
      const r = q('SELECT * FROM invite_requests WHERE id = ?').get(String(requestId)); if (!r) return null;
      if (r.invite && q('SELECT 1 FROM signup_invites WHERE token = ? AND used_at IS NULL AND expires >= ?').get(r.invite, Date.now())) return { email: r.email, token: r.invite };
      const t = this.createSignupInvite(adminId, r.email, days);
      q("UPDATE invite_requests SET status = 'approved', invite = ? WHERE id = ?").run(t.token, r.id);
      return { email: r.email, token: t.token };
    },
    dismissInviteRequest(requestId) { return q("UPDATE invite_requests SET status = 'dismissed' WHERE id = ?").run(String(requestId)).changes > 0; },

    /** True once a person has had a day with Hilbase, has sent no feedback, and has not been asked before. */
    shouldAskFeedback(userId) {
      const u = q('SELECT created, asked_feedback FROM users WHERE id = ?').get(userId);
      return !!u && !u.asked_feedback && u.created < Date.now() - 20 * 60 * 60e3 && !q('SELECT 1 FROM feedback WHERE user = ? LIMIT 1').get(userId);
    },
    /** True the first time only: marks that this person's AI has been told about stickers. */
    tellStickersOnce(userId) { return q('UPDATE users SET told_stickers = ? WHERE id = ? AND told_stickers IS NULL').run(Date.now(), userId).changes > 0; },
    markAskedFeedback(userId) { q('UPDATE users SET asked_feedback = ? WHERE id = ? AND asked_feedback IS NULL').run(Date.now(), userId); },

    // ---- onboarding, for the admin page: how far each person got. Counts and dates only; no trail content
    // beyond the stamps that say who added each card, and how.
    pendingRequestCount() { return q("SELECT COUNT(*) AS n FROM invite_requests r WHERE r.status = 'new' AND NOT EXISTS (SELECT 1 FROM users u WHERE u.email = r.email)").get().n; },
    /**
     * Everything the admin page shows, from data Hilbase already keeps: who added and changed cards and how
     * (stamps and the change log), sign-ins, Claude connections, invites, requests and feedback. Counts and dates
     * only; no card text.
     */
    onboarding(skipEmails = []) {
      const now = Date.now(), dayOf = (t) => new Date(t).toISOString().slice(0, 10);
      const per = {};   // uid -> { hand, claude, first, days:Set }
      const P = (uid) => per[uid] || (per[uid] = { hand: 0, claude: 0, first: null, days: new Set() });
      // the example trail is Hilbase's, not the person's work: it counts nowhere here
      for (const t of q("SELECT doc FROM trees WHERE id != 'example'").all()) {
        let doc; try { doc = JSON.parse(t.doc); } catch { continue; }
        for (const n of doc.nodes || []) {
          const a = n.meta && n.meta.added, c = n.meta && n.meta.changed;
          if (a && a.uid) { const x = P(a.uid); if (a.via === 'claude') x.claude++; else x.hand++; if (a.at && (!x.first || a.at < x.first)) x.first = a.at; if (a.at) x.days.add(dayOf(a.at)); }
          if (c && c.uid && c.at) P(c.uid).days.add(dayOf(c.at));
        }
      }
      // the change log: every change since it was kept, with who and how; gives active days and daily activity
      const daily = {};
      for (const r of q("SELECT at, data FROM events WHERE at > ? AND tree != 'example'").all(now - 60 * DAY)) {
        let e; try { e = JSON.parse(r.data); } catch { continue; }
        if (e.uid) P(e.uid).days.add(dayOf(r.at));
        const d = daily[dayOf(r.at)] || (daily[dayOf(r.at)] = { hand: 0, claude: 0 });
        if (e.via === 'claude') d.claude++; else d.hand++;
      }
      for (const s of q('SELECT user, created FROM sessions').all()) P(s.user).days.add(dayOf(s.created));
      for (const k of q('SELECT user, last_used FROM tokens WHERE last_used IS NOT NULL').all()) P(k.user).days.add(dayOf(k.last_used));
      const people = q(`SELECT u.id, u.email, u.name, u.created,
          (SELECT COUNT(*) FROM trees t WHERE t.user = u.id AND t.id != 'example') AS trails,
          (SELECT MAX(t.updated) FROM trees t WHERE t.user = u.id AND t.id != 'example') AS last_edit,
          (SELECT MAX(s.created) FROM sessions s WHERE s.user = u.id) AS last_signin,
          (SELECT MAX(k.last_used) FROM tokens k WHERE k.user = u.id) AS claude_last,
          (SELECT COUNT(*) FROM tokens k WHERE k.user = u.id AND k.client IS NOT NULL AND k.last_used IS NOT NULL) AS signin_used,
          (SELECT COUNT(*) FROM tokens k WHERE k.user = u.id AND k.client IS NULL AND k.last_used IS NOT NULL) AS key_used,
          (SELECT i.note FROM signup_invites i WHERE i.used_by = u.id LIMIT 1) AS invite_note,
          (SELECT COALESCE(NULLIF(c.name, ''), c.email) FROM signup_invites i JOIN users c ON c.id = i.created_by WHERE i.used_by = u.id LIMIT 1) AS invited_by,
          (SELECT c.email FROM signup_invites i JOIN users c ON c.id = i.created_by WHERE i.used_by = u.id LIMIT 1) AS inviter_email,
          (SELECT COUNT(*) FROM signup_invites i WHERE i.created_by = u.id AND i.used_at IS NOT NULL) AS brought,
          (SELECT 1 FROM signup_invites i WHERE i.used_by = u.id LIMIT 1) AS by_link,
          (SELECT 1 FROM members m WHERE m.email = u.email LIMIT 1) AS shared_in,
          (SELECT COUNT(*) FROM members m WHERE m.owner = u.id) AS shared_out,
          (SELECT COUNT(*) FROM feedback f WHERE f.user = u.id) AS feedback,
          (SELECT GROUP_CONCAT(DISTINCT CASE WHEN c.name IS NULL THEN 'Claude (key)' WHEN c.name LIKE '%Claude%' THEN 'Claude' ELSE c.name END) FROM tokens k LEFT JOIN oauth_clients c ON c.id = k.client WHERE k.user = u.id AND k.last_used IS NOT NULL) AS apps
        FROM users u ORDER BY u.created DESC`).all().filter((r) => !skipEmails.includes(r.email)).map((r) => {
        const x = per[r.id] || { hand: 0, claude: 0, first: null, days: new Set() };
        x.days.add(dayOf(r.created));
        const last = Math.max(r.created, r.last_edit || 0, r.last_signin || 0, r.claude_last || 0);
        const cards = x.hand + x.claude, activeDays = x.days.size;
        // no card a day after joining comes first; then new (under two days), active (something this week) or quiet
        const status = cards === 0 && now - r.created > DAY ? 'nocard' : now - r.created < 2 * DAY ? 'new' : now - last < 7 * DAY ? 'active' : 'quiet';
        return { id: r.id, name: r.name || nameFrom(r.email), email: r.email, joined: r.created, trails: r.trails, cardsByHand: x.hand, cardsByClaude: x.claude,
          firstCardAfter: x.first ? Math.max(0, x.first - r.created) : null, activeDays, sharedWith: r.shared_out,
          claude: r.signin_used ? 'signed in' : r.key_used ? 'key' : null, apps: r.apps ? String(r.apps).split(',').slice(0, 4).join(', ') : null, lastActive: last, cameBack: activeDays > 1, status, stuck: cards === 0 && now - r.created > DAY,
          // a link a member made says who brought them; one the admin made keeps the admin's own note
          arrived: r.by_link ? (r.invited_by && !skipEmails.includes(r.inviter_email) && !/@/.test(r.invited_by) ? 'invited by ' + r.invited_by : 'invite link' + (r.invite_note && !/@/.test(r.invite_note) ? ' (' + r.invite_note + ')' : '')) : r.shared_in ? 'a shared trail' : 'invite list',
          invitedBy: r.invited_by && !/@/.test(r.invited_by) ? r.invited_by : null, brought: r.brought, feedback: r.feedback };
      });
      const days14 = [];
      for (let i = 13; i >= 0; i--) { const d = dayOf(now - i * DAY); days14.push({ day: d, ...(daily[d] || { hand: 0, claude: 0 }) }); }
      const inv = q('SELECT COUNT(*) AS made, SUM(used_at IS NOT NULL) AS used, SUM(used_at IS NULL AND expires < ?) AS expired, SUM(used_at IS NULL AND expires >= ? AND expires < ?) AS expiring, SUM(used_at IS NULL AND expires >= ?) AS open FROM signup_invites').get(now, now, now + 3 * DAY, now);
      const req = q("SELECT SUM(status = 'new') AS waiting, SUM(status = 'approved') AS approved, COUNT(*) AS total FROM invite_requests").get();
      return { people, days14, invites: { made: inv.made || 0, used: inv.used || 0, expired: inv.expired || 0, expiring: inv.expiring || 0, open: inv.open || 0 },
        requests: { waiting: this.pendingRequestCount(), approved: req.approved || 0, total: req.total || 0 }, feedback: this.listFeedback(5) };
    },

    // ---- OAuth: how Claude on the web, the desktop app and phones sign in without a pasted key.
    // Clients register themselves (dynamic client registration); a grant is a row in tokens, so it shows
    // in the account menu with the keys and is removed the same way. Every secret is stored only as a hash.
    registerClient(name, redirectUris) {
      const c = { id: 'c_' + randomBytes(16).toString('base64url'), name: String(name || 'Claude').replace(/\s+/g, ' ').trim().slice(0, 40) || 'Claude', created: Date.now() };
      q('INSERT INTO oauth_clients (id, name, redirect_uris, created) VALUES (?, ?, ?, ?)').run(c.id, c.name, JSON.stringify(redirectUris), c.created);
      return { ...c, redirectUris };
    },
    getClient(clientId) {
      const c = clientId && q('SELECT * FROM oauth_clients WHERE id = ?').get(String(clientId));
      return c ? { id: c.id, name: c.name, redirectUris: JSON.parse(c.redirect_uris) } : null;
    },
    /** A one-time code for the client to exchange, valid ten minutes. */
    createAuthCode(clientId, userId, redirectUri, challenge) {
      const secret = randomBytes(24).toString('base64url'), now = Date.now();
      q('DELETE FROM oauth_codes WHERE expires < ?').run(now);
      q('INSERT INTO oauth_codes (hash, client, user, redirect_uri, challenge, expires) VALUES (?, ?, ?, ?, ?, ?)').run(sha(secret), clientId, userId, redirectUri, challenge, now + 10 * 60e3);
      return secret;
    },
    /** Uses up a code: returns what it was issued for, or null. A code works once. */
    takeAuthCode(secret) {
      const h = sha(String(secret || '')), c = q('SELECT * FROM oauth_codes WHERE hash = ?').get(h);
      if (!c) return null;
      q('DELETE FROM oauth_codes WHERE hash = ?').run(h);
      return c.expires < Date.now() ? null : c;
    },
    /** Issues (or renews) this person's grant for a client: a fresh access token and refresh token. */
    grantTokens(userId, clientId, accessMs, refreshMs) {
      const access = 'tn_' + randomBytes(24).toString('base64url'), refresh = 'tnr_' + randomBytes(32).toString('base64url'), now = Date.now();
      const client = q('SELECT name FROM oauth_clients WHERE id = ?').get(clientId), was = q('SELECT id FROM tokens WHERE user = ? AND client = ?').get(userId, clientId);
      if (was) q('UPDATE tokens SET hash = ?, expires = ?, refresh = ?, refresh_prev = NULL, refresh_prev_until = NULL WHERE id = ?').run(sha(access), now + accessMs, sha(refresh), was.id);
      else {
        // keep the number of signed-in apps bounded: the one unused longest goes first
        const many = q('SELECT id FROM tokens WHERE user = ? AND client IS NOT NULL ORDER BY COALESCE(last_used, created) DESC').all(userId);
        for (const old of many.slice(19)) q('DELETE FROM tokens WHERE id = ?').run(old.id);
        q('INSERT INTO tokens (id, user, name, hash, created, client, expires, refresh) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id('k_'), userId, client ? client.name : 'Claude', sha(access), now, clientId, now + accessMs, sha(refresh));
      }
      return { access, refresh, refreshExpires: now + refreshMs };
    },
    /**
     * Swaps a refresh token for new tokens. The refresh token is replaced each time; the previous one
     * still works for a minute, so two requests racing to renew do not sign the person out.
     */
    refreshTokens(secret, clientId, accessMs, refreshMs) {
      const h = sha(String(secret || '')), now = Date.now();
      const t = q('SELECT id, user, created, last_used FROM tokens WHERE client = ? AND (refresh = ? OR (refresh_prev = ? AND refresh_prev_until > ?))').get(String(clientId || ''), h, h, now);
      if (!t || (t.last_used || t.created) < now - refreshMs) return null;
      const access = 'tn_' + randomBytes(24).toString('base64url'), refresh = 'tnr_' + randomBytes(32).toString('base64url');
      q('UPDATE tokens SET hash = ?, expires = ?, refresh_prev = refresh, refresh_prev_until = ?, refresh = ?, last_used = ? WHERE id = ?').run(sha(access), now + accessMs, now + 60e3, sha(refresh), now, t.id);
      return { access, refresh };
    },

    // ---- Claude sessions. Several sessions can share one connection key; each gets its own id at
    // "initialize" (the Mcp-Session-Id header), so changes and positions can say which session made them.
    // Only the id's hash is stored, like every other secret here.
    createAgentSession(userId, keyId, tools) {
      const secret = randomBytes(24).toString('base64url'), now = Date.now();
      q('DELETE FROM agent_sessions WHERE last_seen < ?').run(now - AGENT_SESSION_DAYS * DAY);
      q('INSERT INTO agent_sessions (hash, user, key, agent, tools, created, last_seen) VALUES (?, ?, ?, NULL, ?, ?, ?)').run(sha(secret), userId, keyId, tools || null, now, now);
      return secret;
    },
    /** The session behind an id, if it belongs to this user and key and has been used in the last 14 days. */
    agentSession(secret, userId, keyId) {
      if (!secret || typeof secret !== 'string' || secret.length > 200) return null;
      const h = sha(secret), now = Date.now(), s = q('SELECT * FROM agent_sessions WHERE hash = ?').get(h);
      if (!s || s.user !== userId || s.key !== keyId) return null;
      if (s.last_seen < now - AGENT_SESSION_DAYS * DAY) { q('DELETE FROM agent_sessions WHERE hash = ?').run(h); return null; }
      q('UPDATE agent_sessions SET last_seen = ? WHERE hash = ?').run(now, h);
      return { hash: h, agent: s.agent || null, tools: s.tools || null, created: s.created, lastSeen: now };
    },
    nameAgentSession(hash, agent) { q('UPDATE agent_sessions SET agent = ? WHERE hash = ?').run(agent, hash); },
    setAgentSessionTools(hash, tools) { q('UPDATE agent_sessions SET tools = ? WHERE hash = ?').run(tools, hash); },

    // ---- trees. Every write bumps rev; a writer must name the rev it started from.
    listTrees(userId) {
      return q('SELECT id, doc, rev, updated FROM trees WHERE user = ? ORDER BY updated DESC').all(userId).map((r) => ({ ...JSON.parse(r.doc), id: r.id, rev: r.rev, updated: r.updated }));
    },
    getTree(userId, treeId) {
      const r = q('SELECT id, doc, rev, updated FROM trees WHERE user = ? AND id = ?').get(userId, treeId);
      return r ? { ...JSON.parse(r.doc), id: r.id, rev: r.rev, updated: r.updated } : null;
    },
    countTrees(userId) { return q('SELECT COUNT(*) AS n FROM trees WHERE user = ?').get(userId).n; },
    /** Saves a tree. Returns { rev, updated } or { conflict: currentTree } when baseRev is stale. */
    putTree(userId, doc, baseRev) {
      const cur = q('SELECT rev, updated FROM trees WHERE user = ? AND id = ?').get(userId, doc.id);
      if (cur && cur.rev !== baseRev) return { conflict: this.getTree(userId, doc.id) };
      const clean = { ...doc }; delete clean.rev; delete clean.updated; delete clean.shared; delete clean.sharing;
      // each save is later than the one before, so "since revision r" never mixes two saves made in one millisecond
      const rev = cur ? cur.rev + 1 : 1, updated = Math.max(Date.now(), cur ? cur.updated + 1 : 0);
      q('INSERT INTO trees (user, id, doc, rev, updated) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user, id) DO UPDATE SET doc = excluded.doc, rev = excluded.rev, updated = excluded.updated')
        .run(userId, doc.id, JSON.stringify(clean), rev, updated);
      // when each revision was saved, so changes_since can take a revision number; the last 500 are kept
      q('INSERT OR REPLACE INTO revs (user, tree, rev, at) VALUES (?, ?, ?, ?)').run(userId, doc.id, rev, updated);
      q('DELETE FROM revs WHERE user = ? AND tree = ? AND rev <= ?').run(userId, doc.id, rev - 500);
      return { rev, updated };
    },
    /** Adds what one save changed to the tree's history; the newest 5000 events are kept. */
    logEvents(ownerId, treeId, rev, events) {
      if (!events || !events.length) return;
      const ins = q('INSERT INTO events (owner, tree, rev, at, data) VALUES (?, ?, ?, ?, ?)');
      for (const e of events) ins.run(ownerId, treeId, rev, e.at, JSON.stringify(e));
      const n = q('SELECT COUNT(*) AS n FROM events WHERE owner = ? AND tree = ?').get(ownerId, treeId).n;
      if (n > 5000) q('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE owner = ? AND tree = ? ORDER BY at, rowid LIMIT ?)').run(ownerId, treeId, n - 5000);
    },
    /** A tree's history, oldest first: [{ ...event, rev }]. */
    events(ownerId, treeId) {
      return q('SELECT rev, data FROM events WHERE owner = ? AND tree = ? ORDER BY at, rowid').all(ownerId, treeId).map((r) => ({ ...JSON.parse(r.data), rev: r.rev }));
    },
    /** When revision `rev` (or the newest kept revision before it) was saved: { rev, at }, or null if none is kept. */
    revTime(userId, treeId, rev) {
      return q('SELECT rev, at FROM revs WHERE user = ? AND tree = ? AND rev <= ? ORDER BY rev DESC LIMIT 1').get(userId, treeId, rev) || null;
    },
    /** True when someone has shared a trail with this email address. */
    isInvited(email) { return !!q('SELECT 1 FROM members WHERE email = ? LIMIT 1').get(String(email).toLowerCase()); },
    deleteTree(userId, treeId) {
      q('DELETE FROM revs WHERE user = ? AND tree = ?').run(userId, treeId);
      q('DELETE FROM shares WHERE user = ? AND tree = ?').run(userId, treeId);
      q('DELETE FROM invites WHERE owner = ? AND tree = ?').run(userId, treeId);
      q('DELETE FROM events WHERE owner = ? AND tree = ?').run(userId, treeId);
      q('DELETE FROM members WHERE owner = ? AND tree = ?').run(userId, treeId);
      return q('DELETE FROM trees WHERE user = ? AND id = ?').run(userId, treeId).changes > 0;
    },

    // ---- who can reach a tree. A tree belongs to one owner. People it is shared with see it under
    // their own private id for it (the membership key), so ids never clash between accounts.
    /** Every tree this person can open: their own, then those shared with them. */
    treesFor(user) {
      const own = q('SELECT id, doc, rev, updated FROM trees WHERE user = ? ORDER BY updated DESC').all(user.id).map((r) => {
        const people = q('SELECT COUNT(*) AS n FROM members WHERE owner = ? AND tree = ?').get(user.id, r.id).n, link = !!q('SELECT 1 FROM shares WHERE user = ? AND tree = ?').get(user.id, r.id);
        return hereView(row(r, people || link ? { sharing: { people, link } } : {}), user.id, true);
      });
      const theirs = q('SELECT m.key, m.role, m.owner, t.doc, t.rev, t.updated, u.name, u.email FROM members m JOIN trees t ON t.user = m.owner AND t.id = m.tree JOIN users u ON u.id = m.owner WHERE m.email = ?' + shareOk(user, 'm.') + ' ORDER BY t.updated DESC').all(user.email)
        .map((r) => hereView(row({ id: r.key, doc: r.doc, rev: r.rev, updated: r.updated }, { shared: { role: r.role, owner: r.name || nameFrom(r.email), ownerId: r.owner } }), user.id, false));
      return own.concat(theirs);
    },
    /** Maps the id a person uses for a tree to where it really lives and what they may do. */
    resolve(user, seenId) {
      if (q('SELECT 1 FROM trees WHERE user = ? AND id = ?').get(user.id, seenId)) return { owner: user.id, id: seenId, role: 'owner', seenId };
      const m = q('SELECT owner, tree, role FROM members WHERE key = ? AND email = ?' + shareOk(user)).get(seenId, user.email);
      return m ? { owner: m.owner, id: m.tree, role: m.role, seenId } : null;
    },
    /**
     * Each person knows a shared tree by their own id for it. When Claude is given an id another person
     * uses (the owner's id, or another member's), this gives this person's own id for the same tree, or
     * null if they cannot reach it. Callers try the person's own ids first, so it never shadows one.
     */
    sameTree(user, otherId) {
      let at = q('SELECT owner, tree FROM members WHERE key = ?').get(otherId);   // another member's id
      if (!at) {                                                                 // the owner's id, for a tree shared with me
        const rows = q('SELECT owner, tree FROM members WHERE tree = ? AND email = ?' + shareOk(user)).all(otherId, user.email);
        if (rows.length !== 1) return null;
        at = rows[0];
      }
      if (at.owner === user.id) return at.tree;
      const me = q('SELECT key FROM members WHERE owner = ? AND tree = ? AND email = ?' + shareOk(user)).get(at.owner, at.tree, user.email);
      return me ? me.key : null;
    },
    /** A tree as one person sees it: under their id for it, with who shares it. */
    treeAs(user, acc) {
      const t = this.getTree(acc.owner, acc.id); if (!t) return null;
      if (acc.role === 'owner') {
        const people = q('SELECT COUNT(*) AS n FROM members WHERE owner = ? AND tree = ?').get(user.id, acc.id).n, link = !!q('SELECT 1 FROM shares WHERE user = ? AND tree = ?').get(user.id, acc.id);
        return hereView({ ...t, ...(people || link ? { sharing: { people, link } } : {}) }, user.id, true);
      }
      const o = q('SELECT name, email FROM users WHERE id = ?').get(acc.owner);
      return hereView({ ...t, id: acc.seenId, shared: { role: acc.role, owner: o.name || nameFrom(o.email), ownerId: acc.owner } }, user.id, false);
    },
    /** Trails shared with this person by email that wait for them to accept: title, owner's name and role only. */
    pendingShares(user) {
      if (!user.verified) return [];
      return q("SELECT m.key, m.role, m.created, json_extract(t.doc, '$.title') AS title, u.name, u.email FROM members m JOIN trees t ON t.user = m.owner AND t.id = m.tree JOIN users u ON u.id = m.owner WHERE m.email = ? AND m.accepted = 0 ORDER BY m.created DESC").all(user.email)
        .map((r) => ({ id: r.key, title: String(r.title || 'Untitled trail').slice(0, 120), owner: r.name || nameFrom(r.email), role: r.role, at: r.created }));
    },
    acceptShare(user, key) { return !!user.verified && q('UPDATE members SET accepted = 1 WHERE key = ? AND email = ? AND accepted = 0').run(key, user.email).changes > 0; },
    declineShare(user, key) { return q('DELETE FROM members WHERE key = ? AND email = ? AND accepted = 0').run(key, user.email).changes > 0; },
    /** Every trail this person can open, without loading any of them: id, title, card count, when, and how it is shared. */
    trailIndex(user) {
      const own = q("SELECT id, json_extract(doc, '$.title') AS title, json_extract(doc, '$.repo') AS repo, json_array_length(doc, '$.nodes') AS cards, updated, (SELECT COUNT(*) FROM members m WHERE m.owner = trees.user AND m.tree = trees.id) AS people FROM trees WHERE user = ? ORDER BY updated DESC").all(user.id)
        .map((r) => ({ id: r.id, title: r.title || 'Untitled trail', cards: r.cards || 0, updated: r.updated, ...(r.repo ? { repo: r.repo } : {}), ...(r.people ? { sharing: { people: r.people } } : {}) }));
      const theirs = q("SELECT m.key, m.role, m.owner, json_extract(t.doc, '$.title') AS title, json_extract(t.doc, '$.repo') AS repo, json_array_length(t.doc, '$.nodes') AS cards, t.updated, u.name, u.email FROM members m JOIN trees t ON t.user = m.owner AND t.id = m.tree JOIN users u ON u.id = m.owner WHERE m.email = ?" + shareOk(user, 'm.') + ' ORDER BY t.updated DESC').all(user.email)
        .map((r) => ({ id: r.key, title: r.title || 'Untitled trail', cards: r.cards || 0, updated: r.updated, ...(r.repo ? { repo: r.repo } : {}), shared: { role: r.role, owner: r.name || nameFrom(r.email), ownerId: r.owner } }));
      return own.concat(theirs);
    },
    /** Everyone with an account who can open this tree, and the id each of them knows it by. */
    audience(ownerId, treeId) {
      const out = [{ userId: ownerId, seenId: treeId }];
      for (const m of q('SELECT m.key, u.id FROM members m JOIN users u ON u.email = m.email WHERE m.owner = ? AND m.tree = ?').all(ownerId, treeId)) out.push({ userId: m.id, seenId: m.key });
      return out;
    },

    // ---- read-only links
    shareLink(userId, treeId) { const s = q('SELECT token FROM shares WHERE user = ? AND tree = ?').get(userId, treeId); return s ? s.token : null; },
    createShareLink(userId, treeId) {
      const have = this.shareLink(userId, treeId); if (have) return have;
      const token = randomBytes(18).toString('base64url');
      q('INSERT INTO shares (token, user, tree, created) VALUES (?, ?, ?, ?)').run(token, userId, treeId, Date.now());
      return token;
    },
    shareTarget(token) { const s = q('SELECT user AS owner, tree FROM shares WHERE token = ?').get(token); return s || null; },
    deleteShareLink(userId, treeId) { return q('DELETE FROM shares WHERE user = ? AND tree = ?').run(userId, treeId).changes > 0; },
    /** The tree behind a read-only link, with the owner's display name and no account details. */
    sharedTree(token) {
      const s = q('SELECT s.user, s.tree, u.name, u.email FROM shares s JOIN users u ON u.id = s.user WHERE s.token = ?').get(token); if (!s) return null;
      const t = this.getTree(s.user, s.tree); if (!t) return null;
      return { tree: hereView({ ...t, id: 'shared' }, null, true), owner: s.name || nameFrom(s.email) };
    },

    // ---- feedback about Hilbase itself, typed in the app or sent by Claude with the person's OK
    addFeedback(userId, { text, via, agent, trail }) {
      const day = q('SELECT COUNT(*) AS n FROM feedback WHERE user = ? AND at > ?').get(userId, Date.now() - 864e5).n;
      if (day >= 30) return false;
      q('INSERT INTO feedback (user, at, via, agent, trail, text) VALUES (?, ?, ?, ?, ?, ?)').run(userId, Date.now(), via, agent || null, trail || null, text);
      return true;
    },
    /** For the people running this server: newest first, with who sent it. */
    listFeedback(limit = 500) {
      return q('SELECT f.id, f.at, f.via, f.agent, f.trail, f.text, u.name, u.email FROM feedback f LEFT JOIN users u ON u.id = f.user ORDER BY f.at DESC LIMIT ?').all(limit);
    },

    // ---- invite links: whoever opens one signs in (or signs up) and joins the tree, to edit or to read.
    invite(ownerId, treeId) { return q('SELECT token, role FROM invites WHERE owner = ? AND tree = ?').get(ownerId, treeId) || null; },
    createInvite(ownerId, treeId, role) {
      const have = this.invite(ownerId, treeId);
      if (have) { q('UPDATE invites SET role = ? WHERE token = ?').run(role, have.token); return have.token; }
      const token = randomBytes(18).toString('base64url');
      q('INSERT INTO invites (token, owner, tree, role, created) VALUES (?, ?, ?, ?, ?)').run(token, ownerId, treeId, role, Date.now());
      return token;
    },
    deleteInvite(ownerId, treeId) { return q('DELETE FROM invites WHERE owner = ? AND tree = ?').run(ownerId, treeId).changes > 0; },
    /** What the sign-in page may show about an invite: the trail's title, the owner's display name and the role. Never emails. */
    inviteInfo(token) {
      const i = q('SELECT i.owner, i.tree, i.role, u.name, u.email FROM invites i JOIN users u ON u.id = i.owner WHERE i.token = ?').get(token); if (!i) return null;
      const t = this.getTree(i.owner, i.tree); if (!t) return null;
      return { title: t.title, owner: i.name || nameFrom(i.email), role: i.role };
    },
    /**
     * Joins the tree behind an invite. Returns { id } (the id this person knows it by), or { error }.
     * Someone already on it keeps their role unless the invite gives more (read, then edit).
     */
    joinByInvite(user, token) {
      const i = q('SELECT owner, tree, role FROM invites WHERE token = ?').get(token);
      if (!i || !this.getTree(i.owner, i.tree)) return { error: 'gone' };
      if (i.owner === user.id) return { id: i.tree };
      const have = q('SELECT key, role FROM members WHERE owner = ? AND tree = ? AND email = ?').get(i.owner, i.tree, user.email);
      if (have) { if (have.role === 'viewer' && i.role === 'editor') q('UPDATE members SET role = ? WHERE key = ?').run('editor', have.key); q('UPDATE members SET by_link = 1, accepted = 1 WHERE key = ?').run(have.key); return { id: have.key }; }
      const key = this.addMember(i.owner, i.tree, user.email, i.role);
      if (key) q('UPDATE members SET by_link = 1, accepted = 1 WHERE key = ?').run(key);
      return key ? { id: key } : { error: 'full' };
    },

    // ---- people a tree is shared with. Stored by email, so an invitation works before they sign up.
    listMembers(ownerId, treeId) {
      // "joined" only once they have accepted, so sharing with an address never reveals whether it has an account
      return q('SELECT m.key, m.email, m.role, m.accepted, u.name FROM members m LEFT JOIN users u ON u.email = m.email WHERE m.owner = ? AND m.tree = ? ORDER BY m.created').all(ownerId, treeId)
        .map((m) => ({ id: m.key, email: m.email, role: m.role, name: m.accepted && m.name != null ? m.name : null, joined: !!m.accepted && m.name != null }));
    },
    addMember(ownerId, treeId, email, role) {
      const have = q('SELECT key FROM members WHERE owner = ? AND tree = ? AND email = ?').get(ownerId, treeId, email);
      if (have) { q('UPDATE members SET role = ? WHERE key = ?').run(role, have.key); return have.key; }
      if (q('SELECT COUNT(*) AS n FROM members WHERE owner = ? AND tree = ?').get(ownerId, treeId).n >= LIMITS.members) return null;
      const key = id('m_');
      q('INSERT INTO members (key, owner, tree, email, role, created, accepted) VALUES (?, ?, ?, ?, ?, ?, 0)').run(key, ownerId, treeId, email, role, Date.now());
      return key;
    },
    /** Removes someone. Returns their user id if they have an account, so their open pages can be told. */
    removeMember(ownerId, treeId, key) {
      const m = q('SELECT m.email, m.by_link, u.id FROM members m LEFT JOIN users u ON u.email = m.email WHERE m.key = ? AND m.owner = ? AND m.tree = ?').get(key, ownerId, treeId);
      if (!m) return undefined;
      q('DELETE FROM members WHERE key = ?').run(key);
      // they came in through the invite link and still have it: a new link, so they cannot simply join again
      if (m.by_link) q('UPDATE invites SET token = ? WHERE owner = ? AND tree = ?').run(randomBytes(18).toString('base64url'), ownerId, treeId);
      return m.id || null;
    },
    leave(user, key) { return q('DELETE FROM members WHERE key = ? AND email = ?').run(key, user.email).changes > 0; },
    userByEmail(email) { return publicUser(q('SELECT * FROM users WHERE email = ?').get(email)); },
  };
}
