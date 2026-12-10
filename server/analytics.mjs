/**
 * Product analytics, sent from the server to PostHog (EU).
 *
 * Off unless POSTHOG_KEY is set, so development and the tests send nothing.
 * What is sent: the account's internal id, the event's name and counts or labels
 * (by hand or through which AI). Never an email, a trail's title, a card's text or
 * any other content. No cookies are involved: these events come from the server.
 */
const KEY = () => process.env.POSTHOG_KEY || '';
const HOST = () => (process.env.POSTHOG_HOST || 'https://eu.i.posthog.com').replace(/\/+$/, '');
let sink = null;   // tests replace the network with a function that collects events

export function setAnalyticsSink(fn) { sink = fn; }

/** Records one event for a person (their internal id). Fire and forget: analytics never slows or breaks a request. */
export function track(distinctId, event, properties = {}) {
  if (!distinctId) return;
  const body = { event, distinct_id: String(distinctId), properties: { ...properties, $lib: 'trailnote-server' }, timestamp: new Date().toISOString() };
  if (sink) { sink(body); return; }
  const key = KEY();
  if (!key) return;
  fetch(HOST() + '/i/v0/e/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, api_key: key }), signal: AbortSignal.timeout(5000) })
    .catch(() => {});
}

/* ---- events from the app (POST /api/event): what people use and what breaks ----
   Only names on this list get through, and each property is either one of a few fixed labels ([...]), a number ('n'),
   true/false ('b') or, for errors only, a short code-level string ('s') with anything quoted taken out. So no title,
   card text or email can reach PostHog through here, whatever a page sends. */
const STATUS = ['open', 'done', 'turning', 'ended'], KINDS = ['idea', 'decision', 'question', 'finding', 'event', 'task'], STICK = ['star', 'trophy', 'spark', 'flag'];
const VIEWS = ['tree', 'history', 'outline', 'map'];
export const APP_EVENTS = {
  'app opened': { view: VIEWS, trails: 'n', cards: 'n', phone: 'b' },
  'card moved': { how: ['drag', 'keys'] },
  'status set': { status: STATUS, how: ['key', 'form'] },
  'kind set': { kind: KINDS, how: ['key', 'form', 'quick'] },
  'sticker added': { kind: STICK },
  'sticker removed': { kind: STICK },
  'view given': { status: STATUS },
  'link added': {},
  'auto setup copied': { app: ['claude', 'claudecode', 'chatgpt', 'other'] },
  'code added': { count: 'n' },
  'view switched': { view: VIEWS },
  'fold used': { choice: ['levels', 'all', 'finished'], levels: 'n' },
  'minimap used': {},
  'search used': {},
  'undo used': { redo: 'b' },
  'trail exported': {},
  'backup downloaded': {},
  'file imported': { kind: ['trail', 'backup'] },
  'share opened': {},
  'settings viewed': { page: ['profile', 'security', 'connect', 'invite'] },
  'code project opened': {},
  'repo set': {},
  'feedback opened': {},
  'tip closed': { tip: ['create', 'kind', 'status', 'link'] },
  'app error': { where: ['script', 'promise', 'api'], status: 'n', path: 's', message: 's' },
};
// cards added, changed and removed are not here: the server already counts them on every save ('trail saved')
const scrub = (v) => String(v).replace(/(["'“”‘’`]).*?\1/g, '…').replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 100);
/** One event from the app, cleaned to the list above, or null if it is not on it. */
export function cleanAppEvent(e) {
  const spec = e && typeof e.name === 'string' && Object.prototype.hasOwnProperty.call(APP_EVENTS, e.name) ? APP_EVENTS[e.name] : null;
  if (!spec) return null;
  const out = {}, p = e.props && typeof e.props === 'object' ? e.props : {};
  for (const [k, t] of Object.entries(spec)) {
    const v = p[k];
    if (v == null) continue;
    if (Array.isArray(t)) { if (t.includes(v)) out[k] = v; }
    else if (t === 'n') { const n = Number(v); if (Number.isFinite(n) && n >= 0) out[k] = Math.min(Math.round(n), 1e6); }
    else if (t === 'b') out[k] = !!v;
    else if (t === 's') { const s = scrub(v); if (s) out[k] = s; }
  }
  return { name: e.name, props: out };
}

/** Marks the people who run Hilbase, once per process, so PostHog can leave them out of the numbers. */
const marked = new Set();
export function markPerson(userId, internal) {
  if (!userId || marked.has(userId)) return;
  marked.add(userId);
  track(userId, '$set', { $set: { internal: !!internal } });
}

/** One save of a trail, summed up from the events it logged: how many cards were added, changed or removed, and by which route. */
export function trackSave(userId, events, extra = {}) {
  if (!events || !events.length) return;
  const n = (t) => events.filter((e) => e.type === t).length, e = events[0];
  track(userId, 'trail saved', {
    via: e.via === 'claude' ? 'ai' : 'hand', ...(e.via === 'claude' ? { ai_app: e.app || 'Claude' } : {}),
    cards_added: n('added'), cards_changed: n('changed'), cards_removed: n('removed'), views_set: n('view'), ...extra,
  });
}

/**
 * PostHog's loader for the public pages (never the app), in cookieless mode: nothing is stored in the browser
 * (no cookie, no localStorage), so no consent banner is needed. PostHog counts visitors with a daily-salted hash
 * of IP, browser and site, computed on its side; "Cookieless server hash mode" must be on in the PostHog project.
 */
export function analyticsSnippet() {
  const key = KEY();
  if (!key) return '';
  // invite, join and reset tokens, the OAuth return address and emails ride in some page addresses: never send them
  return `<script>(function(){
function scrub(u){return typeof u==='string'?u.replace(/([?&](?:join|invite|token|next|email)=)[^&#]*/gi,'$1x'):u;}
function clean(e){var p=e&&e.properties;if(p)for(var k in p)if(/url|referrer|pathname|href/i.test(k))p[k]=scrub(p[k]);return e;}
!function(t,e){var o,n,p,r;e.__SV||(window.posthog=e,e._i=[],e.init=function(i,s,a){function g(t,e){var o=e.split(".");2==o.length&&(t=t[o[0]],e=o[1]),t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}}(p=t.createElement("script")).type="text/javascript",p.crossOrigin="anonymous",p.async=!0,p.src=s.api_host.replace(".i.posthog.com","-assets.i.posthog.com")+"/static/array.js",(r=t.getElementsByTagName("script")[0]).parentNode.insertBefore(p,r);var u=e;for(void 0!==a?u=e[a]=[]:a="posthog",u.people=u.people||[],u.toString=function(t){var e="posthog";return"posthog"!==a&&(e+="."+a),t||(e+=" (stub)"),e},u.people.toString=function(){return u.toString(1)+".people (stub)"},o="init capture register register_once unregister set_config".split(" "),n=0;n<o.length;n++)g(u,o[n]);e._i.push([i,s,a])},e.__SV=1)}(document,window.posthog||[]);
window.posthog.init(${JSON.stringify(key)},{api_host:${JSON.stringify(HOST())},cookieless_mode:'always',persistence:'memory',person_profiles:'never',capture_pageview:true,capture_pageleave:true,autocapture:false,disable_session_recording:true,disable_surveys:true,before_send:clean,sanitize_properties:function(p){clean({properties:p});return p;}});
})();</script>`;
}
