// The hosted Hilbase: landing page, accounts, the app, a trees API with live
// updates, and the Claude connection. Node built-ins only.
//   node server/server.mjs            (PORT, default 8787; TRAILNOTE_DB, default var/trailnote.db)
import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, LIMITS, SESSION_DAYS } from './db.mjs';
import { handleMcp } from './mcp.mjs';
import { handleOAuth, CORS, baseUrl, pageHtml } from './oauth.mjs';
import { adminPage } from './admin.mjs';
import { track, markPerson, trackSave, analyticsSnippet, cleanAppEvent } from './analytics.mjs';
import { sendEmail, emailReady, resetEmail, verifyEmail } from './email.mjs';
import { checkData } from '../scripts/check.mjs';
import { stampChanges, keepPositions, keepStickers, hereStore, changeEvents, derivedEvents } from './trail.mjs';

process.removeAllListeners('warning');   // node:sqlite prints an "experimental" notice on every start
process.on('warning', (w) => { if (!/SQLite is an experimental feature/.test(w.message)) console.warn(w); });

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PAGES = { '/': 'site/landing.html', '/signin': 'site/auth.html', '/signup': 'site/auth.html', '/forgot': 'site/auth.html', '/reset': 'site/auth.html', '/request': 'site/request.html', '/connect': 'site/connect.html', '/claude-md': 'site/claude-md.html', '/shared-memory': 'site/shared-memory.html', '/rejected-approaches': 'site/rejected-approaches.html', '/privacy': 'site/privacy.html', '/terms': 'site/terms.html', '/app': 'dist/index.html' };
// files the site pages use as they are: the link-preview picture and the home-screen icon
/** How many invite links each person (not an admin) can make: people bring people, a few at a time. */
export const PEER_INVITES = 3;
const MEDIA = { '/og.png': ['site/og.png', 'image/png'], '/apple-touch-icon.png': ['site/apple-touch-icon.png', 'image/png'],
  '/hooks/hilbase.mjs': ['site/hooks/hilbase.mjs', 'text/javascript; charset=utf-8'] };   // the Claude Code capture hooks, see openCodeProject in the app

// ---- search engines. Only these pages may be listed; every other answer (sign-in, the app, share and invite links,
// the API) carries X-Robots-Tag: noindex. Add a page here and it gets a canonical address and a place in sitemap.xml.
export const INDEXED = ['/', '/connect', '/shared-memory', '/claude-md', '/rejected-approaches', '/privacy', '/terms'];
/** The homepage as a search result and as a shared link: what people search for, in the homepage's own words. */
export const SEO = {
  title: 'Hilbase: shared memory for your AI agents and your team',
  description: 'One memory Claude, ChatGPT, Codex and Cursor share over MCP: what you decided, what you dropped, and why. Free during the beta.',
};

export function startServer({ port = Number(process.env.PORT) || 8787, dbFile = process.env.TRAILNOTE_DB || join(root, 'var', 'trailnote.db'), quiet = false, authLimit = 30, live = process.env.TRAILNOTE_LIVE !== '0', invites = process.env.TRAILNOTE_INVITES || '' } = {}) {
  // a closed test: when set, only these emails (comma separated) and people invited to a trail by email can sign up
  const allowed = String(invites).toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const db = openDb(dbFile);
  const streams = new Map();   // user id -> Set of open live-update responses
  const attempts = new Map();  // ip -> { n, reset } for sign-in and sign-up

  function notify(userId, event) {
    for (const res of streams.get(userId) || []) res.write(`data: ${JSON.stringify(event)}\n\n`);
  }
  /** Tells everyone who can open a tree that it changed, each under the id they know it by. */
  /** A tree's history for the app: logged events, or for older trees what the stamps still say. Never emails. */
  function historyOf(ownerId, treeId) {
    const logged = db.events(ownerId, treeId), t = db.getTree(ownerId, treeId);
    // what the stamps say about the time before the first logged change (all of it, for a trail never logged)
    const first = logged.length ? logged[0].at : Infinity, before = t ? derivedEvents(t).filter((e) => e.at < first) : [];
    return { events: before.concat(logged), derived: before.length > 0 };
  }
  function notifyTree(ownerId, treeId, event) {
    for (const a of db.audience(ownerId, treeId)) notify(a.userId, { ...event, id: a.seenId });
  }
  const adminEmails = () => String(process.env.TRAILNOTE_ADMINS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
  const isAdmin = (u) => !!u && adminEmails().includes(u.email);
  const resetSent = new Map(), checkSent = new Map();   // when a reset link / a confirmation link was last sent   // email -> when a reset link was last sent
  // email works with a Resend key; without one, only in development (the link is printed to the console)
  const canEmail = () => emailReady() || process.env.TRAILNOTE_SECURE !== '1';
  const registrations = new Map();   // ip -> { n, reset } for OAuth client registration
  function regLimited(ip) {
    const now = Date.now(), k = ipKey(ip), a = registrations.get(k);
    if (!a || a.reset < now) { registrations.set(k, { n: 1, reset: now + 10 * 60e3 }); return false; }
    return ++a.n > 30;
  }
  // IPv6 addresses are counted by their /64, which one person or one machine usually holds whole
  function ipKey(ip) {
    ip = String(ip).replace(/^::ffff:/, '');
    if (!ip.includes(':')) return ip;
    const [head, tail = ''] = ip.split('::'), h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
    const all = h.concat(Array(Math.max(0, 8 - h.length - t.length)).fill('0'), t);
    return all.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
  }
  function limited(ip) {
    const now = Date.now(), k = ipKey(ip), a = attempts.get(k);
    if (attempts.size > 20000) for (const [key, v] of attempts) if (v.reset < now) attempts.delete(key);   // forget old entries
    if (!a || a.reset < now) { attempts.set(k, { n: 1, reset: now + 10 * 60e3 }); return false; }
    return ++a.n > authLimit;
  }
  // wrong passwords: after 10 in 15 minutes for one account from one address, that address may not sign in to it;
  // after 100 from anywhere, nobody may (so spreading guesses over many addresses does not help). Counting per
  // address first means a stranger cannot lock the owner out with ten bad guesses. A password reset clears both.
  const failed = new Map();   // 'email' or 'email|address' -> { n, until }
  const eventQuota = new Map();   // app events per person per hour (see /api/event)
  const over = (k, max) => { const f = failed.get(k); return !!f && f.until > Date.now() && f.n >= max; };
  const accountLocked = (email, ip) => over(email + '|' + ipKey(ip), 10) || over(email, 100);
  function failedSignIn(email, ip) {
    const now = Date.now();
    if (failed.size > 20000) for (const [key, v] of failed) if (v.until < now) failed.delete(key);
    for (const k of [email, email + '|' + ipKey(ip)]) { const f = failed.get(k); if (!f || f.until < now) failed.set(k, { n: 1, until: now + 15 * 60e3 }); else f.n++; }
  }
  function clearFailed(email) { failed.delete(email); for (const k of failed.keys()) if (k.startsWith(email + '|')) failed.delete(k); }
  const mcpUse = new Map();   // user id -> { n, reset }: AI requests in the last 10 minutes (LIMITS.mcpCalls)
  function mcpLimited(userId, n) {
    const now = Date.now(), a = mcpUse.get(userId);
    if (mcpUse.size > 20000) for (const [key, v] of mcpUse) if (v.reset < now) mcpUse.delete(key);
    if (!a || a.reset < now) { mcpUse.set(userId, { n, reset: now + 10 * 60e3 }); return n > LIMITS.mcpCalls; }
    return (a.n += n) > LIMITS.mcpCalls;
  }
  // ends this person's live-update streams, so a password change or reset leaves no open stream behind; open pages reconnect
  const closeStreams = (userId) => { for (const s of streams.get(userId) || []) s.end(); };
  // read per request: pages are small and this keeps dev simple. The site pages share the app's design system:
  // <!--design-system--> becomes design/tokens.css and design/trailnote.css, inline.
  const designCss = () => ['design/tokens.css', 'design/trailnote.css'].map((f) => readFileSync(join(root, f), 'utf8')).join('\n');
  // On a public server (TRAILNOTE_SECURE=1) each page is built once and kept: the files never change while it runs,
  // and rebuilding the homepage on every visit wasted memory and time. In development it is read fresh each time.
  const pageCache = new Map();
  const page = (file) => {
    if (process.env.TRAILNOTE_SECURE === '1' && pageCache.has(file)) return pageCache.get(file);
    const raw = readFileSync(join(root, file));
    const buf = !file.startsWith('site/') ? raw : Buffer.from(raw.toString('utf8').replace('<!--design-system-->', () => '<style>' + designCss() + '</style>').replace('</body>', () => analyticsSnippet() + '</body>'));
    if (process.env.TRAILNOTE_SECURE === '1') pageCache.set(file, buf);
    return buf;
  };

  /**
   * <!--og--> becomes the tags a chat app or social site reads to show a shared link with a title, a line and a picture.
   * The picture's address must be absolute, so it is built from this server's public address.
   */
  function previewTags(buf, base) {
    const html = buf.toString('utf8');
    if (!html.includes('<!--og-->')) return buf;
    // the homepage's own words: change the homepage first, then these
    const title = SEO.title, text = SEO.description;
    const e = (x) => x.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const tags = [['og:type', 'website'], ['og:site_name', 'Hilbase'], ['og:title', title], ['og:description', text], ['og:url', base + '/'],
      ['og:image', base + '/og.png'], ['og:image:width', '1200'], ['og:image:height', '630'], ['og:image:alt', 'Hilbase: a trail with a question, two options dropped with their reasons, and one settled.']]
      .map(([k, v]) => `<meta property="${k}" content="${e(v)}">`)
      .concat([`<meta name="twitter:card" content="summary_large_image">`]);
    return Buffer.from(html.replace('<!--og-->', () => tags.join('\n')));
  }

  /**
   * What a search engine needs on a public page: its one address (so www, the old fly.dev name and ?query copies
   * count as this page) and, on the homepage, structured data saying Hilbase is a free web app and who makes it.
   */
  function seoTags(buf, path, base) {
    if (!INDEXED.includes(path)) return buf;
    const html = buf.toString('utf8'), url = base + (path === '/' ? '/' : path);
    let tags = `<link rel="canonical" href="${url}">`;
    if (path === '/') {
      const org = { '@type': 'Organization', '@id': base + '/#org', name: 'Hilbase', legalName: 'Huebee Dex Design Ltd', url: base + '/', logo: base + '/apple-touch-icon.png', email: 'hello@hilbase.com' };
      const data = { '@context': 'https://schema.org', '@graph': [org,
        { '@type': 'WebSite', '@id': base + '/#site', name: 'Hilbase', url: base + '/', publisher: { '@id': base + '/#org' } },
        { '@type': 'SoftwareApplication', name: 'Hilbase', url: base + '/', description: SEO.description, applicationCategory: 'BusinessApplication',
          operatingSystem: 'Web', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, publisher: { '@id': base + '/#org' } }] };
      tags += `\n<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
    }
    return html.includes('</head>') ? Buffer.from(html.replace('</head>', () => tags + '\n</head>')) : buf;
  }
  /** robots.txt, sitemap.xml and llms.txt, built from the public address. */
  function robotsTxt(base) {
    return ['User-agent: *', 'Disallow: /app', 'Disallow: /api/', 'Disallow: /oauth/', 'Disallow: /mcp', 'Disallow: /s/', 'Disallow: /join/', 'Disallow: /admin', '',
      'Sitemap: ' + base + '/sitemap.xml', ''].join('\n');
  }
  function sitemapXml(base) {
    const day = (f) => { try { return statSync(join(root, f)).mtime.toISOString().slice(0, 10); } catch { return null; } };
    const urls = INDEXED.map((p) => { const d = day(PAGES[p]); return `  <url><loc>${base}${p === '/' ? '/' : p}</loc>${d ? `<lastmod>${d}</lastmod>` : ''}</url>`; });
    return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
  }
  function llmsTxt(base) {
    return `# Hilbase

> ${SEO.description}

Hilbase keeps the trail of how a decision changed: the question, the options, what happened, and which options were dropped and why. Claude, ChatGPT, Codex, Cursor, VS Code, Gemini and any app that speaks MCP read and write the same trail, so a new session or a teammate picks up where the last one stopped instead of retrying a rejected approach. It works fully by hand too, with no AI. Made by Huebee Dex Design Ltd (Nigeria).

## Main pages

- [Home](${base}/): what Hilbase is and how it works
- [Connect over MCP](${base}/connect): add Hilbase to your AI app with one address (${base}/mcp)
- [Shared memory for Claude, ChatGPT, Codex and Cursor](${base}/shared-memory): what your AI apps share through Hilbase, and where it works
- [Hilbase vs CLAUDE.md, AGENTS.md and decision records](${base}/claude-md): where each one fits, and how to use them together
- [Stop your AI agent retrying rejected approaches](${base}/rejected-approaches): log each dead end with its reason so the next session checks it
- [Privacy](${base}/privacy)
- [Terms](${base}/terms)

## For AI apps

- MCP server: ${base}/mcp (streamable HTTP, OAuth sign-in)
- Tools include list_trails, show_trail, changes_since, add_card, add_cards, update_card, drop_option and settle. There is no delete tool: a dropped option keeps its reason.
`;
  }

  /**
   * While the invite list is on, the start buttons ask for an invite instead of offering a sign-up that
   * would be refused. The pages mark the spots: <!--start-->…<!--/start--> and <!--request-invite-->.
   */
  function closedPage(file) {
    const buf = page(file);
    if (!file.startsWith('site/')) return buf;
    let html = buf.toString('utf8');
    html = allowed.length
      ? html.replace(/<!--start-->([\s\S]*?)<!--\/start-->/g, (m, inner) => inner.replace(/href="\/signup"/g, 'href="/request"').replace(/Get started( free)?/g, 'Request an invite'))
          .replace(/<!--start-note-->[\s\S]*?<!--\/start-note-->/g, 'Invite-only while in testing. Free during the beta.')
          .replace('<!--request-invite-->', '<p class="tn-auth__note" id="reqnote">No invite yet? <a class="tn-link" href="/request">Request one</a></p>')
          .replace(/<!--open-->[\s\S]*?<!--\/open-->/g, '').replace(/<!--\/?closed-->/g, '')
      : html.replace(/<!--\/?start(-note)?-->/g, '').replace(/<!--closed-->[\s\S]*?<!--\/closed-->/g, '').replace(/<!--\/?open-->/g, '');
    return Buffer.from(html);
  }
  function send(res, status, body, headers = {}) {
    const json = typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(status, { 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', ...headers });
    res.end(json ? JSON.stringify(body) : body);
  }
  function readJson(req) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => { size += c.length; if (size > LIMITS.body) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('bad json'), { status: 400 })); } });
      req.on('error', reject);
    });
  }
  const cookieOf = (req) => { const m = /(?:^|;\s*)tn_session=([^;]+)/.exec(req.headers.cookie || ''); return m ? m[1] : null; };
  const secure = (req) => req.headers['x-forwarded-proto'] === 'https' || process.env.TRAILNOTE_SECURE === '1';
  const sessionCookie = (req, value, maxAge) => `tn_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;
  /** Browsers send Origin on cross-site writes; refuse any that is not ours. */
  function sameOrigin(req) {
    const o = req.headers.origin; if (!o) return true;
    try { return new URL(o).host === req.headers.host; } catch { return false; }
  }
  function validTree(doc, id) {
    if (!doc || typeof doc !== 'object' || doc.id !== id) return 'The tree id does not match.';
    if (!/^[\w-]{1,64}$/.test(id)) return 'Bad tree id.';
    if (!Array.isArray(doc.nodes) || doc.nodes.length > LIMITS.nodes) return `A tree can hold up to ${LIMITS.nodes} cards.`;
    const problems = checkData(doc);
    return problems.length ? problems[0] : null;
  }

  /**
   * The address sign-in limits count against. X-Forwarded-For is set by whoever sends the request, so
   * it is trusted only behind a proxy we know: on Fly.io the proxy's own Fly-Client-IP header, or with
   * TRAILNOTE_TRUST_PROXY=1 the last X-Forwarded-For entry (the one the proxy added). Otherwise the socket.
   */
  function clientIp(req) {
    if (process.env.FLY_APP_NAME && req.headers['fly-client-ip']) return String(req.headers['fly-client-ip']).trim();
    if (process.env.TRAILNOTE_TRUST_PROXY === '1' && req.headers['x-forwarded-for']) return String(req.headers['x-forwarded-for']).split(',').pop().trim();
    return req.socket.remoteAddress || '';
  }

  // TRAILNOTE_HOST names the main address (hilbase.com). Pages asked for on www or the old *.fly.dev address
  // move there (health checks on an internal address are left alone); the AI connection (/mcp, /oauth, /.well-known) and the API answer on every host,
  // so apps connected through an older address keep working. Links in tool results always use the main address.
  const mainHost = () => String(process.env.TRAILNOTE_HOST || '').trim().toLowerCase();
  const publicBase = (req) => mainHost() ? 'https://' + mainHost() : baseUrl(req, secure(req));
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), path = url.pathname.replace(/\/+$/, '') || '/', ip = clientIp(req);
    try {
      const host = String(req.headers.host || '').toLowerCase();
      if (!INDEXED.includes(path)) res.setHeader('X-Robots-Tag', 'noindex');   // only the public pages belong in search results
      if (mainHost() && (host === 'www.' + mainHost() || host.endsWith('.fly.dev')) && (req.method === 'GET' || req.method === 'HEAD') &&
          (PAGES[path] || /^\/(s|join)\/[\w-]+$/.test(path))) return send(res, 301, '', { Location: 'https://' + mainHost() + req.url });
      if ((req.method === 'GET' || req.method === 'HEAD') && (path === '/robots.txt' || path === '/sitemap.xml' || path === '/llms.txt')) {
        const base = publicBase(req), text = path === '/robots.txt' ? robotsTxt(base) : path === '/sitemap.xml' ? sitemapXml(base) : llmsTxt(base);
        return send(res, 200, req.method === 'HEAD' ? '' : text, { 'Content-Type': (path === '/sitemap.xml' ? 'application/xml' : path === '/llms.txt' ? 'text/markdown' : 'text/plain') + '; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
      }
      // ChatGPT's app directory checks domain ownership with a token served here (set OPENAI_APPS_CHALLENGE when it asks)
      if (path === '/.well-known/openai-apps-challenge' && req.method === 'GET') return process.env.OPENAI_APPS_CHALLENGE ? send(res, 200, process.env.OPENAI_APPS_CHALLENGE, { 'Content-Type': 'text/plain; charset=utf-8' }) : send(res, 404, 'Not set.', { 'Content-Type': 'text/plain; charset=utf-8' });
      // ---- confirming an email address: the link from the welcome email
      if (path === '/verify' && req.method === 'GET') {
        const uid = db.takeEmailCheck(url.searchParams.get('token'));
        if (uid) track(uid, 'email confirmed');
        return send(res, 302, '', { Location: uid ? '/app?verified=1' : '/app?verified=0' });
      }
      // ---- pages
      if (req.method === 'GET' && PAGES[path]) {
        if (!existsSync(join(root, PAGES[path]))) return send(res, 500, 'Run "npm run build" first.');
        // the app needs an account: signed out, it goes to sign in (read-only links at /s/ still need none)
        if (path === '/app' && !db.sessionUser(cookieOf(req))) return send(res, 302, '', { Location: '/signin' });
        if ((path === '/signin' || path === '/signup') && db.sessionUser(cookieOf(req))) {
          const join = /^[\w-]{10,64}$/.test(url.searchParams.get('join') || '') ? url.searchParams.get('join') : null;
          const next = url.searchParams.get('next') || '';   // only ever back into the OAuth flow, never elsewhere
          return send(res, 302, '', { Location: join ? '/join/' + join : /^\/oauth\/authorize\?[^\\]*$/.test(next) ? next : '/app' });
        }
        let body = seoTags(previewTags(closedPage(PAGES[path]), publicBase(req)), path, publicBase(req));
        if (PAGES[path] === 'site/auth.html') body = Buffer.from(body.toString('utf8').replace('<!--forgot-->', () => canEmail() ? '<a class="tn-link tn-link--quiet forgot" href="/forgot">Forgot password?</a>' : ''));
        return send(res, 200, body);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && MEDIA[path]) {
        // Safari plays a video only from a server that answers byte ranges
        const [file, type] = MEDIA[path], buf = readFileSync(join(root, file)), head = { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400', 'Accept-Ranges': 'bytes' };
        const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
        if (m && (m[1] || m[2])) {
          let start = m[1] ? +m[1] : Math.max(0, buf.length - +m[2]), end = m[1] && m[2] ? Math.min(+m[2], buf.length - 1) : buf.length - 1;
          if (start >= buf.length || start > end) return send(res, 416, Buffer.alloc(0), { ...head, 'Content-Range': `bytes */${buf.length}` });
          return send(res, 206, req.method === 'HEAD' ? Buffer.alloc(0) : buf.subarray(start, end + 1), { ...head, 'Content-Range': `bytes ${start}-${end}/${buf.length}`, 'Content-Length': String(end - start + 1) });
        }
        return send(res, 200, req.method === 'HEAD' ? Buffer.alloc(0) : buf, { ...head, 'Content-Length': String(buf.length) });
      }
      // onboarding at a glance, for the people running this server (server/admin.mjs)
      if (path === '/admin' && req.method === 'GET') {
        if (!isAdmin(db.sessionUser(cookieOf(req)))) return send(res, 404, '<h1>Not found</h1><p><a href="/">Hilbase</a></p>');
        return send(res, 200, adminPage(db.onboarding(adminEmails()), { designCss }));   // the people running it are not counted
      }
      // feedback, for the people running this server (TRAILNOTE_ADMINS: their emails, comma separated)
      if (path === '/admin/feedback' && req.method === 'GET') {
        const who = db.sessionUser(cookieOf(req)), admins = String(process.env.TRAILNOTE_ADMINS || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
        if (!who || !admins.includes(who.email)) return send(res, 404, '<h1>Not found</h1><p><a href="/">Hilbase</a></p>');
        const e = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
        const rows = db.listFeedback().map((f) => `<li><p class="t">${e(f.text).replace(/\n/g, '<br>')}</p><p class="m">${e(f.name || 'deleted account')} &lt;${e(f.email || '')}&gt; · ${f.via === 'claude' ? 'through Claude' + (f.agent ? ' (' + e(f.agent) + ')' : '') : 'typed in the app'}${f.trail ? ' · trail: ' + e(f.trail) : ''} · ${new Date(f.at).toISOString().replace('T', ' ').slice(0, 16)} UTC</p></li>`).join('');
        return send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Feedback · Hilbase</title><style>body{font:15px/1.5 Inter,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;color:#292D34;background:#fff}h1{font-size:22px}ul{list-style:none;padding:0}li{border:1px solid #E6E8EC;border-radius:10px;padding:12px 16px;margin:10px 0}.t{margin:0 0 6px}.m{margin:0;font-size:12.5px;color:#7C828D}</style><h1>Feedback (${db.listFeedback().length})</h1><ul>${rows || '<li>None yet.</li>'}</ul>`);
      }
      // an invite link: sign in or up first, then one click on Join (a POST from this page), then the trail opens.
      // Opening the link alone changes nothing, so a link elsewhere cannot add someone to a trail without them choosing to.
      let jm = /^\/join\/([\w-]{10,64})$/.exec(path);
      if (jm && req.method === 'GET') {
        const who = db.sessionUser(cookieOf(req));
        if (!who) return send(res, 302, '', { Location: '/signup?join=' + jm[1] });
        const info = db.inviteInfo(jm[1]);
        if (!info) return send(res, 404, page('site/deadlink.html'));
        const e = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        return send(res, 200, pageHtml({ designCss }, 'Join “' + info.title + '”?', `
<p class="tn-auth__text">${e(info.owner)} invited you to ${info.role === 'viewer' ? 'read' : 'edit'} this trail. You are signed in as <b>${e(who.name)}</b>.</p>
<form method="post" action="/join/${e(jm[1])}"><div class="row"><a class="tn-btn tn-btn--lg" href="/app">Not now</a><button class="tn-btn tn-btn--lg tn-btn--primary" type="submit" autofocus>Join</button></div></form>`));
      }
      if (jm && req.method === 'POST') {
        const who = db.sessionUser(cookieOf(req));
        if (!who || !sameOrigin(req)) return send(res, 302, '', { Location: '/join/' + jm[1] });
        const r = db.joinByInvite(who, jm[1]);
        if (r.error === 'gone') return send(res, 404, page('site/deadlink.html'));
        if (r.error) return send(res, 400, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hilbase</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:480px;margin:15vh auto;padding:0 16px;color:#292D34"><h1 style="font-size:22px">${r.error === 'gone' ? 'This invite link is no longer active' : 'This trail is shared with as many people as it can hold'}</h1><p>Ask the person who sent it for a new one.</p><p><a href="/app" style="color:#7B68EE">Go to your trails</a></p></body>`);
        return send(res, 302, '', { Location: '/app?open=' + encodeURIComponent(r.id) });
      }
      let si = /^\/api\/signup-invite\/([\w-]{10,64})$/.exec(path);
      if (si && req.method === 'GET') { const info = db.signupInvite(si[1]); return info ? send(res, 200, info) : send(res, 410, { error: 'This invite link has been used or has expired.' }); }
      let im = /^\/api\/invite\/([\w-]{10,64})$/.exec(path);
      if (im && req.method === 'GET') { const info = db.inviteInfo(im[1]); return info ? send(res, 200, info) : send(res, 404, { error: 'This invite link is no longer active.' }); }
      // a read-only link: the same app, which then asks for the tree behind the link
      if (req.method === 'GET' && /^\/s\/[\w-]{10,64}$/.test(path)) return send(res, 200, page('dist/index.html'));
      let hs = /^\/api\/shared\/([\w-]{10,64})\/history$/.exec(path);
      if (hs && req.method === 'GET') { const at = db.shareTarget(hs[1]); return at ? send(res, 200, historyOf(at.owner, at.tree)) : send(res, 404, { error: 'This link is no longer shared.' }); }
      let sm = /^\/api\/shared\/([\w-]{10,64})$/.exec(path);
      if (sm && req.method === 'GET') { const sh = db.sharedTree(sm[1]); return sh ? send(res, 200, sh) : send(res, 404, { error: 'This link is no longer shared.' }); }
      if (path === '/healthz') return send(res, 200, { ok: true });

      // ---- signing Claude in with OAuth (server/oauth.mjs)
      if (await handleOAuth(req, res, path, url, { db, send, ip, regLimited, secure: secure(req), designCss, sameOrigin: () => sameOrigin(req), sessionUser: () => db.sessionUser(cookieOf(req)), signOut: () => { db.endSession(cookieOf(req)); return sessionCookie(req, '', 0); } })) return;

      // ---- the Claude connection
      if (path === '/mcp') {
        if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' }, { Allow: 'POST', ...CORS });
        const key = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization || '');
        const user = key && db.tokenUser(key[1]);
        // no or a bad token: point the client at how to sign in (RFC 9728), so it can start OAuth
        if (!user) return send(res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing or invalid Hilbase connection key.' } },
          { ...CORS, 'WWW-Authenticate': `Bearer resource_metadata="${baseUrl(req, secure(req))}/.well-known/oauth-protected-resource/mcp"` });
        const msg = await readJson(req);
        if (mcpLimited(user.id, Array.isArray(msg) ? Math.max(1, msg.length) : 1)) return send(res, 429, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Too many requests to Hilbase in the last 10 minutes. Wait a few minutes and try again.' } }, { ...CORS, 'Retry-After': '120' });
        if (Array.isArray(msg) && msg.length > 20) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Send at most 20 requests in one batch.' } }, CORS);
        // which Claude session this is: an id issued at "initialize". No id, or one we do not know,
        // still works, as a session without a name, so older clients keep working.
        const sid = req.headers['mcp-session-id'], told = String(req.headers['x-trailnote-tools'] || '');
        const ctx = { session: sid ? db.agentSession(sid, user.id, user.keyId) : null, sessionSent: !!sid, clientTools: /^[0-9a-f]{6,32}$/.test(told) ? told : null, base: publicBase(req) };
        const out = Array.isArray(msg) ? msg.map((m) => handleMcp(db, user, notifyTree, m, ctx)).filter(Boolean) : handleMcp(db, user, notifyTree, msg, ctx);
        const headers = ctx.newSessionId ? { 'Mcp-Session-Id': ctx.newSessionId } : {};
        return out && (!Array.isArray(out) || out.length) ? send(res, 200, out, { ...CORS, ...headers }) : send(res, 202, '', { ...CORS, ...headers });
      }

      if (!path.startsWith('/api/')) return send(res, 404, '<h1>Not found</h1><p><a href="/">Hilbase</a></p>');
      if (req.method !== 'GET' && !sameOrigin(req)) return send(res, 403, { error: 'Cross-site request refused.' });

      // ---- asking for an invite (public). The answer is the same whether or not the email has an account.
      if (path === '/api/invite-requests' && req.method === 'POST') {
        if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        const b = await readJson(req), email = String(b.email || '').trim().toLowerCase();
        if (!EMAIL.test(email)) return send(res, 400, { error: 'Enter a valid email address.' });
        db.requestInvite(email, b.note);
        return send(res, 200, { ok: true });
      }

      // ---- accounts
      if (path === '/api/signup' || path === '/api/signin') {
        if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
        if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        const b = await readJson(req), email = String(b.email || '').trim().toLowerCase(), password = String(b.password || '');
        if (!EMAIL.test(email)) return send(res, 400, { error: 'Enter a valid email address.' });
        let user;
        if (path === '/api/signup') {
          if (password.length < 10 || password.length > 200) return send(res, 400, { error: 'Use a password of at least 10 characters.' });
          // an invite link lets one person in whatever the invite list says; it is used up only once the account exists
          const link = b.invite && db.signupInvite(b.invite);
          if (b.invite && !link) return send(res, 410, { error: 'This invite link has been used or has expired. Ask the person who sent it for a new one.' });
          if (!link && allowed.length && !allowed.includes(email) && !db.isInvited(email)) return send(res, 403, { error: 'Hilbase is open to a small group of testers for now. Ask the person who invited you for an invite link.' });
          user = await db.createUser(email, password, !canEmail());   // with no way to send email, there is nothing to confirm
          if (!user) return send(res, 409, { error: 'There is already an account with that email. Sign in instead.' });
          if (link && !db.useSignupInvite(b.invite, user.id)) { db.deleteUser(user.id); return send(res, 410, { error: 'This invite link was used a moment ago. Ask for a new one.' }); }
          track(user.id, 'signed up', { route: link ? 'invite link' : allowed.length ? 'invite list' : 'open' });
          if (!user.verified) { checkSent.set(user.id, Date.now()); sendEmail({ to: user.email, ...verifyEmail(publicBase(req) + '/verify?token=' + db.createEmailCheck(user.id)) }); }
        } else {
          if (accountLocked(email, ip)) return send(res, 429, { error: 'Too many wrong passwords for this account. Wait 15 minutes, or reset your password.' });
          user = await db.verifyUser(email, password);
          if (!user) { failedSignIn(email, ip); return send(res, 401, { error: 'That email and password do not match.' }); }
          failed.delete(email + '|' + ipKey(ip));
          track(user.id, 'signed in');
        }
        markPerson(user.id, isAdmin(user));
        return send(res, 200, { user: { id: user.id, email: user.email, name: user.name, plan: user.plan } }, { 'Set-Cookie': sessionCookie(req, db.createSession(user.id), SESSION_DAYS * 86400) });
      }
      // ---- forgotten password: an emailed one-time link (an hour), then a new password signs you in everywhere else out.
      // The answer never says whether an account exists for an email.
      if (path === '/api/forgot' && req.method === 'POST') {
        if (!canEmail()) return send(res, 503, { error: 'Password reset by email is not set up on this server yet.' });
        if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        const email = String((await readJson(req)).email || '').trim().toLowerCase();
        if (!EMAIL.test(email)) return send(res, 400, { error: 'Enter a valid email address.' });
        const who = db.userByEmail(email), last = resetSent.get(email) || 0;
        if (who && Date.now() - last > 60e3) {   // at most one email a minute per address
          resetSent.set(email, Date.now());
          const link = publicBase(req) + '/reset?token=' + db.createPasswordReset(who.id);
          sendEmail({ to: email, ...resetEmail(link) });
          track(who.id, 'password reset requested');
        }
        return send(res, 200, { ok: true });
      }
      if (path === '/api/reset' && req.method === 'GET') return send(res, 200, { ok: db.checkPasswordReset(url.searchParams.get('token')) });
      if (path === '/api/reset' && req.method === 'POST') {
        if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        const b = await readJson(req), password = String(b.password || '');
        if (password.length < 10 || password.length > 200) return send(res, 400, { error: 'Use a password of at least 10 characters.' });
        const uid = db.takePasswordReset(b.token);
        if (!uid) return send(res, 410, { error: 'This link has been used or has expired. Ask for a new one.' });
        await db.setPassword(uid, password);   // signs out every session
        db.setVerified(uid);   // the reset link reached this address, so it is confirmed
        const disconnected = db.revokeAccess(uid);   // and every key and AI app: whoever had the account before keeps no way in
        const who = db.userById(uid); if (who) clearFailed(who.email);
        closeStreams(uid);
        track(uid, 'password reset completed', { disconnected });
        return send(res, 200, { ok: true, disconnected }, { 'Set-Cookie': sessionCookie(req, db.createSession(uid), SESSION_DAYS * 86400) });
      }
      if (path === '/api/signout' && req.method === 'POST') {
        db.endSession(cookieOf(req));
        return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
      }
      const user = db.sessionUser(cookieOf(req));
      if (user) markPerson(user.id, isAdmin(user));
      if (path === '/api/me' && req.method === 'GET') return send(res, 200, { user: user ? { id: user.id, email: user.email, name: user.name, plan: user.plan, verified: user.verified, ...(isAdmin(user) ? { admin: true, waiting: db.pendingRequestCount() } : { invitesLeft: Math.max(0, PEER_INVITES - db.invitesMadeBy(user.id)), ...(db.shouldAskFeedback(user.id) ? { askFeedback: true } : {}) }) } : null, hosted: true, live });
      if (!user) return send(res, 401, { error: 'Sign in first.' });

      if (path === '/api/verify/resend' && req.method === 'POST') {
        if (user.verified) return send(res, 200, { ok: true, verified: true });
        if (!canEmail()) return send(res, 503, { error: 'Email is not set up on this server yet.' });
        if (Date.now() - (checkSent.get(user.id) || 0) < 60e3) return send(res, 429, { error: 'A link was sent a moment ago. Check your inbox and spam folder, or try again in a minute.' });
        checkSent.set(user.id, Date.now());
        sendEmail({ to: user.email, ...verifyEmail(publicBase(req) + '/verify?token=' + db.createEmailCheck(user.id)) });
        return send(res, 200, { ok: true });
      }
      if (path === '/api/name' && req.method === 'POST') {
        const name = String((await readJson(req)).name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (!name) return send(res, 400, { error: 'Enter a name.' });
        db.setName(user.id, name);
        return send(res, 200, { name });
      }
      // the one-time question after someone's first day: an answer is stored as feedback; either way it is not asked again
      if (path === '/api/feedback-prompt' && req.method === 'POST') {
        const b = await readJson(req), text = String(b.answer || '').trim().slice(0, 4000);
        db.markAskedFeedback(user.id);
        if (text && !db.addFeedback(user.id, { text: 'Asked what almost made them give up: ' + text, via: 'hand', trail: null })) return send(res, 429, { error: 'That is a lot of feedback for one day. Thank you! Try again tomorrow.' });
        track(user.id, 'feedback question answered', { answered: !!text });
        return send(res, 200, { ok: true });
      }
      // what people use in the app and what breaks there, in small batches; only events on the list in analytics.mjs get through
      if (path === '/api/event' && req.method === 'POST') {
        const b = await readJson(req), list = Array.isArray(b.events) ? b.events.slice(0, 20) : [];
        const now = Date.now(), q = eventQuota.get(user.id);
        if (eventQuota.size > 20000) for (const [k, v] of eventQuota) if (v.reset < now) eventQuota.delete(k);
        const used = q && q.reset > now ? q : { n: 0, reset: now + 3600e3 };
        for (const raw of list) {
          if (used.n >= 600) break;   // at most 600 an hour per person: enough for real use, not enough to flood
          const e = cleanAppEvent(raw);
          if (e) { used.n++; track(user.id, e.name, { ...e.props, source: 'app' }); }
        }
        eventQuota.set(user.id, used);
        return send(res, 200, { ok: true });
      }
      if (path === '/api/feedback' && req.method === 'POST') {
        const b = await readJson(req), text = String(b.text || '').trim().slice(0, 4000);
        if (!text) return send(res, 400, { error: 'Write what you would like to tell us.' });
        if (!db.addFeedback(user.id, { text, via: 'hand', trail: typeof b.trail === 'string' ? b.trail.slice(0, 120) : null })) return send(res, 429, { error: 'That is a lot of feedback for one day. Thank you! Try again tomorrow.' });
        track(user.id, 'feedback sent', { via: 'hand' });
        return send(res, 200, { ok: true });
      }
      if (path === '/api/password' && req.method === 'POST') {
        if (limited(ip)) return send(res, 429, { error: 'Too many attempts. Wait ten minutes and try again.' });
        const b = await readJson(req), next = String(b.next || '');
        if (!(await db.checkUserPassword(user.id, String(b.current || '')))) return send(res, 403, { error: 'The current password is not right.' });
        if (next.length < 10 || next.length > 200) return send(res, 400, { error: 'Use a new password of at least 10 characters.' });
        await db.setPassword(user.id, next, cookieOf(req));
        // as after a reset: every key and AI app is disconnected, so whoever knew the old password keeps no way in
        const disconnected = db.revokeAccess(user.id);
        closeStreams(user.id);
        track(user.id, 'password changed', { disconnected });
        return send(res, 200, { ok: true, disconnected });
      }
      if (path === '/api/account' && req.method === 'DELETE') {
        const b = await readJson(req);
        if (!(await db.checkUserPassword(user.id, String(b.password || '')))) return send(res, 403, { error: 'That password is not right.' });
        db.deleteUser(user.id);
        track(user.id, 'account deleted');
        for (const s of streams.get(user.id) || []) s.end();
        return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req, '', 0) });
      }

      // ---- connection keys
      if (path === '/api/tokens') {
        if (req.method === 'GET') return send(res, 200, { tokens: db.listTokens(user.id) });
        if (req.method === 'POST') {
          const t = db.createToken(user.id, (await readJson(req)).name);
          if (t) track(user.id, 'connection key created');
          return t ? send(res, 200, { token: t }) : send(res, 400, { error: `You can have up to ${LIMITS.tokens} connection keys. Remove one first.` });
        }
      }
      let m = /^\/api\/tokens\/([\w-]+)$/.exec(path);
      if (m && req.method === 'DELETE') return db.deleteToken(user.id, m[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No such key.' });

      // ---- invite requests (admins only): approve makes a link, dismiss hides the request
      if (path === '/api/invite-requests' || /^\/api\/invite-requests\/[\w-]+\/(approve|dismiss)$/.test(path)) {
        if (!isAdmin(user)) return send(res, 404, { error: 'Not found.' });
        if (path === '/api/invite-requests' && req.method === 'GET') return send(res, 200, { requests: db.listInviteRequests() });
        const [, , , rid, act] = path.split('/');
        if (req.method === 'POST' && act === 'approve') { const r = db.approveInviteRequest(rid, user.id, 14); return r ? send(res, 200, r) : send(res, 404, { error: 'No such request.' }); }
        if (req.method === 'POST' && act === 'dismiss') return db.dismissInviteRequest(rid) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No such request.' });
      }
      // ---- invite links: an admin makes as many as they like; everyone else up to PEER_INVITES, so people bring people
      if (path === '/api/signup-invites' || /^\/api\/signup-invites\/[\w-]+$/.test(path)) {
        const admin = isAdmin(user), left = () => Math.max(0, PEER_INVITES - db.invitesMadeBy(user.id));
        if (path === '/api/signup-invites' && req.method === 'GET') return send(res, 200, { invites: db.listSignupInvites(admin ? null : user.id), ...(admin ? {} : { left: left() }) });
        if (path === '/api/signup-invites' && req.method === 'POST') {
          if (!admin && !left()) return send(res, 403, { error: `You have used your ${PEER_INVITES} invites. Cancel an unused one to make another.` });
          const t = db.createSignupInvite(user.id, (await readJson(req)).note, 14);
          track(user.id, 'invite link created', { admin });
          return send(res, 200, { invite: t, ...(admin ? {} : { left: left() }) });
        }
        if (req.method === 'DELETE') return db.cancelSignupInvite(path.split('/').pop(), admin ? null : user.id) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No unused invite with that link.' });
      }

      // ---- live updates: tells open pages when a tree changed somewhere else
      if (path === '/api/events' && req.method === 'GET') {
        if (!live) return send(res, 404, { error: 'Live updates are turned off on this server.' });
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(': connected\n\n');
        if (!streams.has(user.id)) streams.set(user.id, new Set());
        const mine = streams.get(user.id);
        if (mine.size >= 5) { const oldest = mine.values().next().value; mine.delete(oldest); oldest.end(); }   // at most 5 open pages per person
        mine.add(res);
        const beat = setInterval(() => res.write(': ping\n\n'), 25000);
        req.on('close', () => { clearInterval(beat); const set = streams.get(user.id); if (set) { set.delete(res); if (!set.size) streams.delete(user.id); } });
        return;
      }

      // ---- trees: a person's own, and those shared with them
      const client = String(req.headers['x-client'] || '');
      if (path === '/api/trees' && req.method === 'GET') return send(res, 200, { trees: db.treesFor(user), pending: db.pendingShares(user) });
      // a trail shared by email, waiting: accept it (it joins the list) or decline it (it goes, and the owner sees them no longer invited)
      const pm = /^\/api\/shares\/([\w-]{1,64})\/(accept|decline)$/.exec(path);
      if (pm && req.method === 'POST') {
        const ok = pm[2] === 'accept' ? db.acceptShare(user, pm[1]) : db.declineShare(user, pm[1]);
        if (!ok) return send(res, 404, { error: 'That invitation is no longer waiting.' });
        track(user.id, pm[2] === 'accept' ? 'share accepted' : 'share declined');
        if (pm[2] === 'accept') { const acc = db.resolve(user, pm[1]); if (acc) notifyTree(acc.owner, acc.id, { type: 'tree', rev: db.getTree(acc.owner, acc.id).rev, by: 'web', who: user.name }); }
        return send(res, 200, { ok: true, id: pm[1] });
      }
      m = /^\/api\/trees\/([\w-]{1,64})$/.exec(path);
      if (m) {
        const id = m[1], acc = db.resolve(user, id);
        if (req.method === 'GET') { const t = acc && db.treeAs(user, acc); return t ? send(res, 200, { tree: t }) : send(res, 404, { error: 'No such tree.' }); }
        if (req.method === 'PUT') {
          const b = await readJson(req), bad = validTree(b.doc, id);
          if (bad) return send(res, 400, { error: bad });
          if (acc && acc.role === 'viewer') return send(res, 403, { error: 'This trail is shared with you to read only.' });
          if (!acc && db.countTrees(user.id) >= LIMITS.trees) return send(res, 400, { error: `An account can hold up to ${LIMITS.trees} trees.` });
          const at = acc || { owner: user.id, id, role: 'owner', seenId: id }, stored = db.getTree(at.owner, at.id);
          if (stored && stored.rev !== (Number(b.baseRev) || 0)) return send(res, 409, { error: 'This trail was changed somewhere else.', tree: db.treeAs(user, at) });
          const doc = { ...b.doc, id: at.id }, actor = { who: user.name, uid: user.id, via: 'hand' };
          if (db.accountBytes(at.owner) - (stored ? JSON.stringify(stored).length : 0) + JSON.stringify(doc).length > LIMITS.accountBytes) return send(res, 400, { error: 'This account is full: its trails can hold up to 20 MB in all. Delete or shorten some to make room.' });
          keepPositions(stored, doc, actor);                      // a save can only change the saver's own position
          keepStickers(stored, doc, actor);                       // and only the saver's own stickers
          hereStore(stored, doc, user.id, at.role === 'owner');   // and only the saver's own "You are here"
          // Hilbase's own example trail, saved for the first time: its cards were written by Hilbase, not this person,
          // so they get no "added by you" stamps and no history; anything the person changes later is stamped as usual
          const firstExample = at.id === 'example' && !stored;
          // and nothing the page sent may stand in for those stamps: without this, anyone could save cards "added by" someone else
          if (firstExample) { delete doc.removed; doc.nodes = doc.nodes.map((n) => { if (!n || typeof n !== 'object' || !n.meta) return n; const { meta, ...rest } = n; return rest; }); }
          const meta = firstExample ? {} : stampChanges(stored, doc, actor);          // who changed what; the client cannot set this
          const events = firstExample ? [] : changeEvents(stored, doc, actor);        // and the same, for the history
          const saved = db.putTree(at.owner, doc, Number(b.baseRev) || 0);
          if (saved.conflict) return send(res, 409, { error: 'This trail was changed somewhere else.', tree: db.treeAs(user, at) });
          db.logEvents(at.owner, at.id, saved.rev, events);
          if (firstExample) track(user.id, 'example opened');
          else { if (!stored) track(user.id, 'trail created', { via: 'hand' }); trackSave(user.id, events, { shared: at.owner !== user.id }); }
          notifyTree(at.owner, at.id, { type: 'tree', rev: saved.rev, by: 'web', who: user.name, client });
          return send(res, 200, { ...saved, meta });
        }
        if (req.method === 'DELETE') {
          if (!acc) return send(res, 404, { error: 'No such tree.' });
          if (acc.role !== 'owner') { db.leave(user, id); notify(user.id, { type: 'gone', id, by: 'web', client }); return send(res, 200, { ok: true, left: true }); }
          const audience = db.audience(acc.owner, acc.id);
          db.deleteTree(acc.owner, acc.id);
          for (const a of audience) notify(a.userId, { type: 'gone', id: a.seenId, by: 'web', client });
          return send(res, 200, { ok: true });
        }
      }

      // ---- history: every change to a tree, oldest first; for a tree saved before the log, what its stamps say
      m = /^\/api\/trees\/([\w-]{1,64})\/history$/.exec(path);
      if (m && req.method === 'GET') {
        const acc = db.resolve(user, m[1]); if (!acc) return send(res, 404, { error: 'No such tree.' });
        return send(res, 200, historyOf(acc.owner, acc.id));
      }

      // ---- sharing, by the owner only: a read-only link, and people by email
      m = /^\/api\/trees\/([\w-]{1,64})\/(sharing|link|people|invite)(?:\/([\w-]+))?$/.exec(path);
      if (m) {
        const acc = db.resolve(user, m[1]);
        if (!acc) return send(res, 404, { error: 'No such tree.' });
        if (acc.role !== 'owner') return send(res, 403, { error: 'Only the owner can change who a trail is shared with.' });
        const state = () => ({ link: db.shareLink(user.id, acc.id), invite: db.invite(user.id, acc.id), people: db.listMembers(user.id, acc.id) });
        if (m[2] === 'sharing' && req.method === 'GET') return send(res, 200, state());
        if (m[2] === 'link' && req.method === 'POST') { db.createShareLink(user.id, acc.id); track(user.id, 'trail shared', { how: 'read-only link' }); return send(res, 200, state()); }
        if (m[2] === 'link' && req.method === 'DELETE') { db.deleteShareLink(user.id, acc.id); return send(res, 200, state()); }
        if (m[2] === 'invite' && req.method === 'POST') { const b = await readJson(req); db.createInvite(user.id, acc.id, b.role === 'viewer' ? 'viewer' : 'editor'); track(user.id, 'trail shared', { how: 'invite link', role: b.role === 'viewer' ? 'viewer' : 'editor' }); return send(res, 200, state()); }
        if (m[2] === 'invite' && req.method === 'DELETE') { db.deleteInvite(user.id, acc.id); return send(res, 200, state()); }
        if (m[2] === 'people' && req.method === 'POST') {
          const b = await readJson(req), email = String(b.email || '').trim().toLowerCase(), role = b.role === 'viewer' ? 'viewer' : 'editor';
          if (!EMAIL.test(email)) return send(res, 400, { error: 'Enter a valid email address.' });
          if (email === user.email) return send(res, 400, { error: 'That is your own email. You already own this trail.' });
          const key = db.addMember(user.id, acc.id, email, role);
          if (!key) return send(res, 400, { error: `A trail can be shared with up to ${LIMITS.members} people.` });
          const them = db.userByEmail(email);
          if (them) notify(them.id, { type: 'tree', id: key, rev: db.getTree(user.id, acc.id).rev, by: 'web', who: user.name });
          track(user.id, 'trail shared', { how: 'by email', role, has_account: !!them });
          return send(res, 200, state());
        }
        if (m[2] === 'people' && req.method === 'DELETE' && m[3]) {
          const them = db.removeMember(user.id, acc.id, m[3]);
          if (them === undefined) return send(res, 404, { error: 'No such person.' });
          if (them) notify(them, { type: 'gone', id: m[3], by: 'web' });
          return send(res, 200, state());
        }
      }
      return send(res, 404, { error: 'Not found.' });
    } catch (e) {
      if (!e.status) console.error(e);
      if (!res.headersSent) send(res, e.status || 500, { error: e.status === 413 ? 'That is too large to save.' : e.status === 400 ? 'That request could not be read.' : 'Something went wrong.' });
    }
  });

  return new Promise((resolve) => server.listen(port, () => {
    const actual = server.address().port;
    if (!quiet) console.log(`Hilbase is running on http://localhost:${actual}  (data: ${dbFile})`);
    resolve({ port: actual, url: `http://localhost:${actual}`, close: () => new Promise((r) => {
      // let requests in progress finish (a save half-written is the worry); cut anything still open after 5 seconds
      for (const set of streams.values()) for (const s of set) s.end();
      server.close(() => { db.close(); r(); });
      server.closeIdleConnections?.();
      setTimeout(() => server.closeAllConnections?.(), 5000).unref();
    }) });
  }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Fly stops an idle machine with SIGINT (Docker with SIGTERM): finish what is in progress, close the database, then exit
  startServer().then((srv) => {
    let stopping = false;
    const stop = (sig) => { if (stopping) return; stopping = true; console.log(`${sig}: finishing requests and closing the database.`); srv.close().then(() => process.exit(0)); setTimeout(() => process.exit(1), 8000).unref(); };
    process.once('SIGINT', () => stop('SIGINT')); process.once('SIGTERM', () => stop('SIGTERM'));
  });
}
