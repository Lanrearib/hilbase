// OAuth 2.1 for the Claude connection, as the MCP authorization spec asks: Claude on the web, in the
// desktop app and on phones adds Hilbase once as a connector by its address, the person signs in and
// allows it, and Claude gets a token. No key to copy. Pasted connection keys keep working beside it.
//
// What is here: discovery documents (RFC 9728 protected resource, RFC 8414 authorization server),
// dynamic client registration (RFC 7591, public clients only), the authorization code flow with
// PKCE S256 (required), and refresh tokens. Grants are rows in the tokens table (see db.mjs).
import { createHash, timingSafeEqual } from 'node:crypto';
import { track } from './analytics.mjs';

export const ACCESS_MS = 60 * 60e3;          // an access token lasts an hour
export const REFRESH_MS = 90 * 24 * 60 * 60e3; // a grant unused for 90 days needs signing in again
const REG_LIMIT = 30;                          // registrations per address per ten minutes

const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const b64url = (buf) => buf.toString('base64url');

/** Where this server is reached from outside: TRAILNOTE_URL if set, else the request's own host. */
export function baseUrl(req, secure) {
  if (process.env.TRAILNOTE_URL) return process.env.TRAILNOTE_URL.replace(/\/+$/, '');
  return `${secure ? 'https' : 'http'}://${req.headers.host}`;
}

/** Redirects a client may register: https anywhere, or http only back to this computer (Claude Code). */
export function okRedirect(u) {
  if (typeof u !== 'string' || u.length > 500) return false;
  let p; try { p = new URL(u); } catch { return false; }
  if (p.hash) return false;
  if (p.protocol === 'https:') return true;
  return p.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(p.hostname);
}

function readBody(req, max = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8'), type = String(req.headers['content-type'] || '');
      try { resolve(type.includes('application/json') ? (text ? JSON.parse(text) : {}) : Object.fromEntries(new URLSearchParams(text))); }
      catch { reject(Object.assign(new Error('bad body'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version', 'Access-Control-Expose-Headers': 'Mcp-Session-Id, WWW-Authenticate' };
export { CORS };

/**
 * Handles the OAuth paths. Returns true when it answered the request.
 * ctx: { db, send, sessionUser, secure, sameOrigin, ip, designCss }
 */
export async function handleOAuth(req, res, path, url, ctx) {
  const { db, send } = ctx, base = baseUrl(req, ctx.secure);
  const json = (status, body, extra = {}) => send(res, status, body, { ...CORS, ...extra });
  const isOAuthPath = path.startsWith('/.well-known/oauth-') || path.startsWith('/oauth/');
  if (!isOAuthPath) return false;
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return true; }

  // ---- discovery
  if (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp') {
    json(200, { resource: base + '/mcp', authorization_servers: [base], bearer_methods_supported: ['header'], scopes_supported: ['trails'], resource_name: 'Hilbase' });
    return true;
  }
  if (path === '/.well-known/oauth-authorization-server' || path === '/.well-known/oauth-authorization-server/mcp') {
    json(200, { issuer: base, authorization_endpoint: base + '/oauth/authorize', token_endpoint: base + '/oauth/token', registration_endpoint: base + '/oauth/register',
      response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'], scopes_supported: ['trails'] });
    return true;
  }

  // ---- dynamic client registration: public clients, PKCE required
  if (path === '/oauth/register') {
    if (req.method !== 'POST') { json(405, { error: 'invalid_request', error_description: 'Use POST.' }); return true; }
    if (ctx.regLimited(ctx.ip)) { json(429, { error: 'too_many_requests', error_description: 'Too many registrations. Wait ten minutes.' }); return true; }
    const b = await readBody(req), uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
    if (!uris.length || uris.length > 10 || !uris.every(okRedirect)) { json(400, { error: 'invalid_redirect_uri', error_description: 'Give one to ten redirect_uris: https, or http to localhost.' }); return true; }
    const c = db.registerClient(b.client_name, uris);
    json(201, { client_id: c.id, client_name: c.name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', client_id_issued_at: Math.floor(c.created / 1000) });
    return true;
  }

  // ---- "not you?" on the allow page: sign out here, then sign in again and come back to it
  if (path === '/oauth/switch' && req.method === 'GET') {
    const next = url.searchParams.get('next') || '';
    const back = /^\/oauth\/authorize\?[^\\]*$/.test(next) ? next : null;
    send(res, 302, '', { Location: back ? '/signin?next=' + encodeURIComponent(back) : '/signin', 'Set-Cookie': ctx.signOut() });
    return true;
  }

  // ---- the person signs in (if needed) and allows the client
  if (path === '/oauth/authorize') {
    const p = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
    const client = db.getClient(p.client_id);
    const uris = client ? client.redirectUris : [];
    const redirect = p.redirect_uri || (uris.length === 1 ? uris[0] : '');
    // a bad client or redirect address must not be redirected to: say so on the page instead
    if (!client || !uris.includes(redirect)) { send(res, 400, pageHtml(ctx, 'This sign-in link does not work', '<p class="tn-auth__text">The app that sent you here is not registered with Hilbase, or it asked to send you somewhere it did not register. Go back to it and try connecting again.</p>')); return true; }
    const back = (params) => { const u = new URL(redirect); for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v); send(res, 302, '', { Location: u.toString() }); return true; };
    if (p.response_type !== 'code') return back({ error: 'unsupported_response_type', state: p.state });
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge || '') || p.code_challenge_method !== 'S256') return back({ error: 'invalid_request', error_description: 'PKCE with S256 is required.', state: p.state });
    if (p.resource && p.resource.replace(/\/+$/, '') !== base + '/mcp' && p.resource.replace(/\/+$/, '') !== base) return back({ error: 'invalid_target', state: p.state });

    const who = ctx.sessionUser();
    if (req.method === 'GET') {
      if (!who) { send(res, 302, '', { Location: '/signin?next=' + encodeURIComponent(url.pathname + url.search) }); return true; }
      send(res, 200, consentHtml(ctx, client, who, redirect, p));
      return true;
    }
    // POST: the person's answer. Same-site only, and the session cookie (SameSite=Lax) is not sent cross-site.
    if (!ctx.sameOrigin() || !who) { send(res, 403, pageHtml(ctx, 'That did not work', '<p class="tn-auth__text">Open the connection from Claude again and sign in.</p>')); return true; }
    if (p.decision !== 'allow') return back({ error: 'access_denied', error_description: 'The person did not allow access.', state: p.state });
    const code = db.createAuthCode(client.id, who.id, redirect, p.code_challenge);
    return back({ code, state: p.state, iss: base });
  }

  // ---- tokens
  if (path === '/oauth/token') {
    if (req.method !== 'POST') { json(405, { error: 'invalid_request', error_description: 'Use POST.' }); return true; }
    const b = await readBody(req), noStore = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
    const fail = (error, description, status = 400) => { json(status, { error, error_description: description }, noStore); return true; };
    const reply = (t) => { json(200, { access_token: t.access, token_type: 'Bearer', expires_in: Math.floor(ACCESS_MS / 1000), refresh_token: t.refresh, scope: 'trails' }, noStore); return true; };
    if (b.grant_type === 'authorization_code') {
      const c = db.takeAuthCode(b.code);
      if (!c) return fail('invalid_grant', 'The code is unknown, used or expired.');
      if (b.client_id && b.client_id !== c.client) return fail('invalid_grant', 'The code was issued to another client.');
      if ((b.redirect_uri || c.redirect_uri) !== c.redirect_uri) return fail('invalid_grant', 'The redirect_uri does not match.');
      const verifier = String(b.code_verifier || '');
      if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return fail('invalid_grant', 'code_verifier is missing or malformed.');
      const want = Buffer.from(c.challenge), got = Buffer.from(b64url(createHash('sha256').update(verifier).digest()));
      if (want.length !== got.length || !timingSafeEqual(want, got)) return fail('invalid_grant', 'code_verifier does not match.');
      const client = db.getClient(c.client);
      track(c.user, 'ai connected', { ai_app: client ? client.name : 'unknown' });
      return reply(db.grantTokens(c.user, c.client, ACCESS_MS, REFRESH_MS));
    }
    if (b.grant_type === 'refresh_token') {
      const t = db.refreshTokens(b.refresh_token, b.client_id, ACCESS_MS, REFRESH_MS);
      return t ? reply(t) : fail('invalid_grant', 'The refresh token is unknown, expired or was revoked. Sign in again.');
    }
    return fail('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  }
  send(res, 404, '<h1>Not found</h1><p><a href="/">Hilbase</a></p>');
  return true;
}

/** A small page on the design system, the same frame as sign-in. */
export function pageHtml(ctx, title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · Hilbase</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"><style>${ctx.designCss()}</style>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:var(--space-7) var(--space-5);background:var(--bg)}.box{display:flex;flex-direction:column;align-items:center;gap:var(--space-5);width:min(420px,100%)}.tn-auth{width:100%}.row{display:flex;gap:var(--space-3)}.row .tn-btn{flex:1}ul.can{margin:0;padding-left:1.2em;font:var(--type-body);color:var(--text)}ul.can li{margin:4px 0}.who{font:var(--type-caption);color:var(--muted);margin:0}</style></head>
<body class="tn"><div class="box"><a class="tn-brand" href="/"><span class="tn-logo" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><g fill="currentColor" stroke="none"><circle cx="2.6" cy="11.7" r="1.25" opacity=".55"/><circle cx="4.9" cy="8.6" r="1.45" opacity=".72"/><circle cx="7.6" cy="6" r="1.65" opacity=".88"/><circle cx="11.1" cy="3.6" r="2.35"/></g></svg></span>Hilbase</a>
<div class="tn-auth"><h1 class="tn-auth__title">${esc(title)}</h1>${body}</div></div></body></html>`;
}

function consentHtml(ctx, client, who, redirect, p) {
  const u = new URL(redirect), loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  // an app may call itself anything. Only one that sends you back to Claude's own sites, or to this computer, is
  // trusted with a known name; any other is shown as unverified, with the address it sends you to up front
  const claudeHost = /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(u.hostname);
  const known = loopback || claudeHost || /(^|\.)(openai\.com|chatgpt\.com|cursor\.com|cursor\.sh)$/.test(u.hostname);
  const app = /claude/i.test(client.name) && (claudeHost || loopback) ? 'Claude' : known ? client.name : client.name + ' (an unverified app)';   // how its changes are marked
  const warn = known ? '' : `<p class="tn-banner tn-banner--warn">Unverified app. It sends you on to <b>${esc(u.host)}</b>. Only choose Allow if you started this connection yourself, from that app.</p>`;
  const hidden = ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource']
    .map((k) => (k === 'redirect_uri' ? redirect : p[k]) != null ? `<input type="hidden" name="${k}" value="${esc(k === 'redirect_uri' ? redirect : p[k])}">` : '').join('');
  // "not you": sign out here and come straight back to this page to sign in as someone else
  const again = '/oauth/authorize?' + new URLSearchParams(Object.fromEntries(['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'].filter((k) => p[k] != null || k === 'redirect_uri').map((k) => [k, k === 'redirect_uri' ? redirect : p[k]])));
  // an unverified app never gets its own chosen name in the heading or as the subject: it could call itself anything
  const shown = known ? esc(client.name) : `An app calling itself <b>“${esc(client.name)}”</b>`;
  const backTo = known ? esc(client.name) : 'that app';
  return pageHtml(ctx, known ? `Connect ${client.name} to Hilbase?` : 'Connect an unverified app to Hilbase?', `
${warn}<p class="tn-auth__text">${shown} is asking to use your trails. You are signed in as <b>${esc(who.name)}</b>. <a class="tn-link" href="/oauth/switch?next=${encodeURIComponent(again)}">Not you? Sign in as someone else</a></p>
<ul class="can"><li>See every trail you have, and ones shared with you</li><li>Add, change, settle and drop cards for you, marked as made through ${esc(app)}</li></ul>
<p class="who">After you choose Allow, you go back to ${backTo}${loopback ? ' on this computer' : ` (${esc(u.host)})`}. Keep ${backTo} open until it says it is connected. You can disconnect it any time in Settings, where it is listed with your connection keys.</p>
<form method="post" action="/oauth/authorize">${hidden}<div class="row"><button class="tn-btn tn-btn--lg" type="submit" name="decision" value="deny">Cancel</button><button class="tn-btn tn-btn--lg tn-btn--primary" type="submit" name="decision" value="allow" autofocus>Allow</button></div></form>`);
}
