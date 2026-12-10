(function(){
"use strict";
/* ---------- model ---------- */
var KINDS = {idea:'Idea', decision:'Decision', question:'Question', finding:'Finding', event:'Event', task:'Task'};
var STATUS = {open:'Open', done:'Settled', turning:'Turning point', ended:'Dropped'};
var PILL = {done:'Settled', turning:'Turning point', ended:'Dropped', open:'Open', replaced:'Replaced'};
var VIEW_WORDS = {open:'Would keep it open', done:'Would settle it', ended:'Would drop it'};
var PILL_TN = {open:'open', done:'done', turning:'turn', ended:'end', replaced:'rep'};
/* Section labels per kind: [first text, second text, third text]. The fields are
   always stored as decision / reason / outcome; only the labels change. */
var LABELS = {
  idea:     ['The idea', 'Why it came up', 'Where it went'],
  decision: ['Decision', 'Reason', 'Outcome'],
  question: ['The question', 'Why it matters', 'Answer so far'],
  finding:  ['Finding', 'Where it came from', 'What it changed'],
  event:    ['What happened', 'Context', 'Effect'],
  task:     ['Task', 'Why', 'Result']
};
/* Lanes are per tree (doc.lanes). These defaults seed trees that have none, matched by the lane ids their nodes use. */
var DEFAULT_LANES = [{id:'general',name:'General',color:'#5B6B82'},{id:'supervisor',name:'Supervisor',color:'#1090E0'},{id:'scope',name:'Scope',color:'#A875FF'},{id:'design',name:'Design',color:'#0AC2B0'},{id:'theory',name:'Theory',color:'#FFA12F'},{id:'form',name:'Form',color:'#8C96A8'}];
var LANE_PALETTE = ['#7B68EE','#1090E0','#0AC2B0','#FFA12F','#A875FF','#D9363E','#E8A0BF','#5B6B82'];
var COLOR_RE = /^#[0-9a-fA-F]{6}$/;
function laneId(){ return 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2,5); }
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function narrow(){ return window.matchMedia('(max-width:960px)').matches; }
/* On a phone the Tree view is an outline (an indented list of cards) or the map; the choice is kept per browser. */
function phone(){ return window.matchMedia('(max-width:700px)').matches; }
var phoneView = (function(){ try { return localStorage.getItem('dtree-phoneview') === 'map' ? 'map' : 'outline'; } catch (e) { return 'outline'; } })();
function isOutline(){ return view === 'tree' && phone() && phoneView === 'outline'; }

function newId(){ return 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2,6); }
function treeId(){ return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2,6); }
function clone(x){ return JSON.parse(JSON.stringify(x)); }
/* Turns any tree-shaped object (including the old "decisions" shape with a
   `type` field and no id/title) into a tree document. Mutates and returns a copy. */
/* ---------- code: what a card is about in a code project (commits, #42, file paths, web addresses) ---------- */
function cleanRefs(v){
  var list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[\n,]+/), out = [];
  list.forEach(function(x){ var r = String(x == null ? '' : x).trim().replace(/\s+/g, ' ').slice(0, 300); if (r && out.indexOf(r) < 0) out.push(r); });
  return out.slice(0, 20);
}
function cleanRepo(v){
  var r = String(v == null ? '' : v).trim().replace(/\.git$/, '').replace(/\/+$/, '');
  return /^https?:\/\/[^\s\/]+\/\S+$/.test(r) && r.length <= 200 ? r : '';
}
/* A ref as a link: a web address as it is; with the trail's repository, a commit hash, #42 and a file path
   (with :line) open there. GitHub's /issues/ address also opens pull requests. Anything else stays text. */
function refLink(ref, repo){
  var m;
  if (/^https?:\/\//.test(ref)) return {url:ref, label:ref.replace(/^https?:\/\/(www\.)?/, '').replace(/^github\.com\//, '')};
  if (!repo) return {url:null, label:ref};
  if ((m = /^(?:pr\s*|pull\s*|issue\s*)?#(\d+)$/i.exec(ref))) return {url:repo + '/issues/' + m[1], label:'#' + m[1]};
  if (/^[0-9a-f]{7,40}$/.test(ref)) return {url:repo + '/commit/' + ref, label:ref.slice(0, 7)};
  if ((m = /^([\w.\-]+(?:\/[\w.\-]+)*\.[\w]+|[\w.\-]+(?:\/[\w.\-]+)+)(?::(\d+)(?:-(\d+))?)?$/.exec(ref))) return {url:repo + '/blob/HEAD/' + m[1] + (m[2] ? '#L' + m[2] + (m[3] ? '-L' + m[3] : '') : ''), label:ref};
  return {url:null, label:ref};
}
function migrateTree(raw, fallbackId, fallbackTitle){
  var t = raw && typeof raw === 'object' ? clone(raw) : {};
  var nodes = (Array.isArray(t.nodes) ? t.nodes : []).filter(function(n){ return n && typeof n === 'object'; });
  var links = (Array.isArray(t.links) ? t.links : []).filter(function(l){ return l && typeof l === 'object' && l.from && l.to; });
  var legacy = nodes.some(function(n){ return n.type != null && n.kind == null; });
  var doc = {
    id: typeof t.id === 'string' && t.id ? t.id : fallbackId,
    title: typeof t.title === 'string' && t.title.trim() ? t.title.trim().slice(0, 120) : fallbackTitle,
    here: typeof t.here === 'string' ? t.here : null,
    nodes: nodes, links: links
  };
  if (typeof t.deadline === 'string' && DATE_RE.test(t.deadline)) doc.deadline = t.deadline;
  var repo = cleanRepo(t.repo); if (repo) doc.repo = repo;   /* the code repository a trail is about; makes its cards' code into links */
  if (typeof t.updated === 'number') doc.updated = t.updated;
  if (typeof t.rev === 'number') doc.rev = t.rev;   /* server revision, when signed in */
  if (t.shared && typeof t.shared === 'object') doc.shared = t.shared;     /* a tree someone shared with me: { role, owner, ownerId } */
  if (t.sharing && typeof t.sharing === 'object') doc.sharing = t.sharing;  /* my tree, shared: { people, link } */
  var gone = keepRemoved(t.removed); if (gone) doc.removed = gone;            /* cards removed, written by the server; not shown yet */
  var lanes = (Array.isArray(t.lanes) ? t.lanes : []).filter(function(l){ return l && typeof l === 'object' && typeof l.id === 'string' && l.id; }), lseen = {};
  lanes = lanes.filter(function(l){ if (lseen[l.id]) return false; lseen[l.id] = 1; return true; }).map(function(l, i){
    return {id:l.id, name:String(l.name == null ? '' : l.name).trim().slice(0, 40) || 'Lane', color: COLOR_RE.test(String(l.color)) ? String(l.color).toUpperCase() : LANE_PALETTE[i % LANE_PALETTE.length]};
  });
  if (!lanes.length){
    var usedL = {}; nodes.forEach(function(n){ if (typeof n.lane === 'string') usedL[n.lane] = 1; });
    lanes = clone(DEFAULT_LANES.filter(function(l){ return usedL[l.id]; }));
    if (!lanes.length) lanes = [clone(DEFAULT_LANES[0])];
  }
  doc.lanes = lanes;
  var laneOk = {}; lanes.forEach(function(l){ laneOk[l.id] = 1; });
  var ids = {};
  nodes.forEach(function(n){
    if (typeof n.id !== 'string' || !n.id || ids[n.id]) n.id = newId();
    ids[n.id] = 1;
    if (n.kind == null && n.type != null) n.kind = n.type;
    delete n.type;
    if (!KINDS[n.kind]) n.kind = legacy ? 'decision' : 'idea';
    if (!STATUS[n.status]) n.status = 'open';
    if (typeof n.parent !== 'string') n.parent = null;
    n.title = String(n.title == null ? '' : n.title).trim() || 'Untitled';
    ['decision','reason','outcome'].forEach(function(k){ n[k] = n[k] == null ? '' : String(n[k]); });
    if (n.refs != null){ var rf = cleanRefs(n.refs); if (rf.length) n.refs = rf; else delete n.refs; }
    if (n.lane != null && !laneOk[n.lane]) delete n.lane;
    if (n.stickers != null){
      var stk = {};
      if (typeof n.stickers === 'object') ['star', 'trophy', 'spark', 'flag'].forEach(function(kd){
        var set = n.stickers[kd], keep = {};
        if (set && typeof set === 'object') Object.keys(set).forEach(function(key){ var x = set[key]; if (x && typeof x === 'object') keep[key] = {name:String(x.name == null ? '' : x.name).slice(0, 60), at:typeof x.at === 'number' ? x.at : 0, via:x.via === 'claude' ? 'claude' : 'hand'}; if (x && x.agent && keep[key]) keep[key].agent = String(x.agent).slice(0, 40); });
        if (Object.keys(keep).length) stk[kd] = keep;
      });
      if (Object.keys(stk).length) n.stickers = stk; else delete n.stickers;
    }
    if (n.date != null && !DATE_RE.test(String(n.date))) delete n.date;
  });
  nodes.forEach(function(n){ if (n.parent && !ids[n.parent]) n.parent = null; if (n.replacedBy && !ids[n.replacedBy]) delete n.replacedBy; });
  doc.links = links.filter(function(l){ return ids[l.from] && ids[l.to]; }).map(function(l){ return {from:l.from, to:l.to, note:l.note == null ? '' : String(l.note)}; });
  if (doc.here && !ids[doc.here]) doc.here = null;
  return doc;
}
/* Tombstones: { id, title, parent, at, by, via, agent? } for each removed card, newest last, at most 200.
   The server writes them; the app keeps them in saves, leaves them out of undo, and merges them as a union. */
function keepRemoved(list){
  if (!Array.isArray(list)) return null;
  var seen = {}, out = list.filter(function(r){ if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id || seen[r.id]) return false; seen[r.id] = 1; return true; });
  return out.length ? out.slice(-200) : null;
}
function unionRemoved(a, b){
  var all = (a || []).concat(b || []), seen = {}, out = [];
  all.forEach(function(r){ if (r && r.id && !seen[r.id]){ seen[r.id] = 1; out.push(r); } });
  out.sort(function(x, y){ return (x.at || 0) - (y.at || 0); });
  return out.length ? clone(out.slice(-200)) : null;
}
function blankTree(title){ return {id:treeId(), title:title || 'Untitled trail', here:null, lanes:[clone(DEFAULT_LANES[0])], nodes:[], links:[], updated:Date.now()}; }

/* ---------- storage (IndexedDB) ---------- */
var DB_NAME = 'thinking-trees', DB_STORE = 'trees', dbp = null, storageOK = true;
function openDB(){
  if (dbp) return dbp;
  dbp = new Promise(function(res, rej){
    var r;
    try { r = indexedDB.open(DB_NAME, 1); } catch (e) { rej(e); return; }
    r.onupgradeneeded = function(){ r.result.createObjectStore(DB_STORE, {keyPath:'id'}); };
    r.onsuccess = function(){ res(r.result); };
    r.onerror = function(){ rej(r.error); };
    r.onblocked = function(){ rej(new Error('blocked')); };
  });
  return dbp;
}
function dbReq(modeName, fn){
  return openDB().then(function(db){ return new Promise(function(res, rej){
    var tx = db.transaction(DB_STORE, modeName), rq = fn(tx.objectStore(DB_STORE));
    tx.oncomplete = function(){ res(rq && rq.result); };
    tx.onerror = function(){ rej(tx.error); };
    tx.onabort = function(){ rej(tx.error); };
  }); });
}
function idbAll(){ return dbReq('readonly', function(s){ return s.getAll(); }); }
function idbPut(doc){ return dbReq('readwrite', function(s){ return s.put(doc); }); }
function idbDel(id){ return dbReq('readwrite', function(s){ return s.delete(id); }); }

/* ---------- account storage (hosted Hilbase) ----------
   Signed in, trees live in the account and every write names the revision it started from.
   Signed out, or opened as a plain file, everything stays in this browser as before. */
var viewer = null;   /* set when the page is a read-only share link: { owner } */
function canEdit(){ return !viewer && !(data && data.shared && data.shared.role === 'viewer'); }
function readOnlyNote(){ setFoot(viewer ? 'This is a read-only link.' : 'This trail is shared with you to read only.'); }
var liveOn = false;   /* instant updates; when off the page catches up each time you return to it */
var hosted = false, cloud = null, clientId = Math.random().toString(36).slice(2), putChains = {};
function api(method, path, body){
  var hd = {'X-Client': clientId}; if (body) hd['Content-Type'] = 'application/json';
  return fetch(path, {method:method, headers:hd, body: body ? JSON.stringify(body) : undefined, credentials:'same-origin'}).then(function(r){
    return r.json().then(null, function(){ return {}; }).then(function(j){
      if (!r.ok){ var e = new Error(j.error || 'That did not work. Try again.'); e.status = r.status; e.data = j; if (r.status >= 500) ev('app error', {where:'api', status:r.status, path:evPath(path)}); throw e; }
      return j;
    });
  }, function(err){ ev('app error', {where:'api', status:0, path:evPath(path)}); throw err; });
}
/* ---------- usage events: what people use and what breaks, so the makers can see which flows work ----------
   Only with an account. Names and fixed labels only (never a title, a card's text or an email); the server keeps
   only names on its list (server/analytics.mjs) and sends them to PostHog. Batched, sent in the background. */
var evQueue = [], evTimer = null;
function ev(name, props){
  if (!cloud || viewer) return;
  evQueue.push({name:name, props:props || {}});
  if (evQueue.length >= 20) evFlush(); else if (!evTimer) evTimer = setTimeout(evFlush, 4000);
}
function evFlush(){
  clearTimeout(evTimer); evTimer = null;
  if (!evQueue.length) return;
  var batch = evQueue.splice(0, 20);
  try { fetch('/api/event', {method:'POST', keepalive:true, credentials:'same-origin', headers:{'Content-Type':'application/json', 'X-Client':clientId}, body:JSON.stringify({events:batch})}).then(null, function(){}); } catch (e) {}
}
/* a request's route without its ids or query: /api/trees/:id/history */
function evPath(p){ return String(p || '').split('?')[0].split('/').map(function(x){ return /\d/.test(x) || x.length > 16 ? ':id' : x; }).join('/'); }
document.addEventListener('visibilitychange', function(){ if (document.visibilityState === 'hidden') evFlush(); });
window.addEventListener('error', function(e){ ev('app error', {where:'script', message:String(e.message || ''), path:String(e.filename || '').split('/').pop() + ':' + (e.lineno || 0)}); });
window.addEventListener('unhandledrejection', function(e){ var r = e.reason; if (r && r.status) return; ev('app error', {where:'promise', message:String(r && r.message || r || '')}); });
/* ---------- merging: two people (or you and Claude) changing the same trail ----------
   `synced` holds the last version of each tree the server is known to have. When a save is refused
   because the tree moved on, or a change arrives while this page has its own unsaved edits, the two
   sets of changes are combined card by card and field by field against that common starting point.
   Only a real clash (both sides changed the same field of the same card) needs a person: the other
   side's value stays, and this side's is set aside with a "Use mine" button. */
var synced = {};
function plain(doc){ var o = clone(doc); delete o.rev; delete o.updated; delete o.shared; delete o.sharing; return o; }
function canon(v, top){
  if (Array.isArray(v)) return '[' + v.map(function(x){ return canon(x); }).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).filter(function(k){ return k !== 'meta' && v[k] !== undefined && !(top && (k === 'rev' || k === 'updated' || k === 'shared' || k === 'sharing' || k === 'removed')); }).sort().map(function(k){ return JSON.stringify(k) + ':' + canon(v[k]); }).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
function same(x, y){ return canon(x) === canon(y); }
function merge3(base, mine, theirs){
  var out = clone(theirs), aside = [], B = {}, M = {}, T = {}, k, me = cloud ? cloud.id : null;
  (base.nodes || []).forEach(function(n){ B[n.id] = n; }); mine.nodes.forEach(function(n){ M[n.id] = n; }); theirs.nodes.forEach(function(n){ T[n.id] = n; });
  function pick(b, m, t, clash){ if (same(m, b)) return t; if (same(t, b) || same(m, t)) return m; return clash(); }
  [['title', 'the trail’s title'], ['here', 'which card is “You are here”'], ['deadline', 'the deadline'], ['lanes', 'the lanes'], ['repo', 'the repository']].forEach(function(f){
    var v = pick(base[f[0]], mine[f[0]], theirs[f[0]], function(){ aside.push({what:'tree', key:f[0], mine:mine[f[0]], label:f[1]}); return theirs[f[0]]; });
    if (v === undefined) delete out[f[0]]; else out[f[0]] = clone(v);
  });
  var nodes = [];
  function at(id){ for (var i = 0; i < nodes.length; i++) if (nodes[i].id === id) return i; return -1; }
  theirs.nodes.forEach(function(t){
    var m = M[t.id], b = B[t.id];
    if (!m){
      if (b && same(t, b)) return;                                   /* I deleted it and they had not touched it */
      if (b) aside.push({what:'kept', title:t.title});               /* I deleted it, but they changed it: keep theirs */
      nodes.push(clone(t)); return;
    }
    var n = clone(t), keys = {};
    for (k in m) keys[k] = 1; for (k in t) keys[k] = 1; if (b) for (k in b) keys[k] = 1;
    Object.keys(keys).forEach(function(key){
      if (key === 'id' || key === 'meta') return;
      var v;
      if (key === 'positions'){                                      /* each person owns only their own position */
        v = clone(t.positions || {});
        if (me && !same(m.positions && m.positions[me], b && b.positions && b.positions[me])){ if (m.positions && m.positions[me]) v[me] = m.positions[me]; else delete v[me]; }
        if (!Object.keys(v).length) v = undefined;
      } else if (key === 'refs'){                                     /* code merges as a set: their list, plus what I added, less what I took off */
        var br = (b && b.refs) || [], mr = m.refs || [];
        v = (t.refs || []).filter(function(r){ return mr.indexOf(r) >= 0 || br.indexOf(r) < 0; });
        mr.forEach(function(r){ if (br.indexOf(r) < 0 && v.indexOf(r) < 0) v.push(r); });
        if (!v.length) v = undefined;
      } else if (key === 'stickers'){                                 /* each person owns only their own stickers, kind by kind */
        v = clone(t.stickers || {});
        if (me) ['star', 'trophy', 'spark', 'flag'].forEach(function(kd){
          var mm = m.stickers && m.stickers[kd] && m.stickers[kd][me], bb = b && b.stickers && b.stickers[kd] && b.stickers[kd][me];
          if (same(mm, bb)) return;
          v[kd] = v[kd] || {}; if (mm) v[kd][me] = mm; else delete v[kd][me];
          if (!Object.keys(v[kd]).length) delete v[kd];
        });
        if (!Object.keys(v).length) v = undefined;
      } else v = pick(b ? b[key] : undefined, m[key], t[key], function(){ aside.push({what:'field', id:t.id, key:key, mine:m[key], title:t.title, kind:t.kind}); return t[key]; });
      if (v === undefined) delete n[key]; else n[key] = v;
    });
    nodes.push(n);
  });
  mine.nodes.forEach(function(m, i){
    if (T[m.id]) return;
    var b = B[m.id];
    if (b && same(m, b)) return;                                     /* they deleted it and I had not touched it */
    if (b) aside.push({what:'restored', title:m.title});             /* they deleted it, but I changed it: keep mine */
    var n = clone(m), pos = nodes.length; delete n.meta;
    for (var j = i - 1; j >= 0; j--){ var x = at(mine.nodes[j].id); if (x >= 0){ pos = x + 1; break; } }
    nodes.splice(pos, 0, n);                                         /* after the card it followed on my side */
  });
  /* repair anything the combination left dangling */
  var has = {}; nodes.forEach(function(n){ has[n.id] = n; });
  nodes.forEach(function(n){
    var p = n.parent, g = 0; while (p && !has[p] && g++ < 200) p = B[p] ? B[p].parent : null;
    n.parent = p && has[p] ? p : null;
    if (n.replacedBy && !has[n.replacedBy]) delete n.replacedBy;
    if (n.lane && !(out.lanes || []).some(function(l){ return l.id === n.lane; })) delete n.lane;
  });
  nodes.forEach(function(n){                                         /* two moves can form a loop: undo mine */
    var seen = {}, x = n, g = 0;
    while (x && x.parent && g++ < 5000){ if (seen[x.id]){ n.parent = T[n.id] && has[T[n.id].parent] ? T[n.id].parent : null; aside.push({what:'loop', title:n.title}); break; } seen[x.id] = 1; x = has[x.parent]; }
  });
  out.nodes = nodes;
  var gone = unionRemoved(theirs.removed, mine.removed); if (gone) out.removed = gone; else delete out.removed;
  if (out.here && !has[out.here]) out.here = null;
  var key = function(l){ return l.from + '>' + l.to; }, BL = {}, ML = {}, TL = {};
  (base.links || []).forEach(function(l){ BL[key(l)] = l; }); mine.links.forEach(function(l){ ML[key(l)] = l; }); theirs.links.forEach(function(l){ TL[key(l)] = l; });
  out.links = theirs.links.filter(function(l){ return !(BL[key(l)] && !ML[key(l)]); }).map(function(l){ var m = ML[key(l)], b = BL[key(l)]; return m && !same(m.note, b ? b.note : undefined) && same(l.note, b ? b.note : undefined) ? {from:l.from, to:l.to, note:m.note} : clone(l); })
    .concat(mine.links.filter(function(l){ return !TL[key(l)] && !BL[key(l)]; }).map(clone))
    .filter(function(l){ return has[l.from] && has[l.to]; });
  return {doc:out, aside:aside};
}
/* Brings the server's version of a tree into this page. Returns true when this page still has
   changes of its own to send afterwards. `fromOther` means another person made the change. */
function absorb(loc, raw, msg, fromOther){
  var theirs = migrateTree(raw, raw.id, 'Untitled trail'), base = synced[loc.id], before = {};
  loc.nodes.forEach(function(n){ before[n.id] = true; });
  var mineChanged = !!base && canon(loc, true) !== canon(base, true);
  synced[loc.id] = plain(theirs);
  if (loc === data && inline) finishInline(mineChanged);
  if (!mineChanged){
    if (loc === data && !fromOther){ histFor(data); fillDoc(data, theirs); record(); }      /* my own change from elsewhere, such as Claude: one undo step */
    else { fillDoc(loc, theirs); delete hist[loc.id]; if (loc === data) histFor(data); }    /* someone else's: undo must never remove their work */
    if (loc === data){ dirty = false; clearTimeout(saveT); }
  } else {
    var r = merge3(base, plain(loc), plain(theirs));
    r.doc.rev = theirs.rev; r.doc.updated = theirs.updated; if (theirs.shared) r.doc.shared = theirs.shared; if (theirs.sharing) r.doc.sharing = theirs.sharing;
    fillDoc(loc, r.doc); loc.rev = theirs.rev;
    delete hist[loc.id]; if (loc === data) histFor(data);
    msg = 'Your changes and ' + (msg && msg.who ? msg.who + '’s' : 'the ones made elsewhere') + ' were merged.' + (r.aside.length ? ' Some need a look.' : '');
    if (r.aside.length) asideNotice(loc, r.aside, msg && msg.who);
  }
  if (loc === data){ if (selected && !byId(selected)) selected = null; trace = null; mode = 'view'; render(); if (selected) bringIntoView(selected); }
  else renderSidebar();
  setFoot(typeof msg === 'string' ? msg : msg && msg.text || '');
  /* someone else's change to the open trail: say who, with their face, and offer to show it */
  if (loc === data && fromOther && msg && msg.who && !mineChanged){
    var fresh = data.nodes.filter(function(n){ return !before[n.id]; });
    var what = fresh.length ? 'added ' + (fresh.length === 1 ? 'a card' : fresh.length + ' cards') : 'changed the trail';
    showToast(msg.who + (msg.claude ? '’s Claude ' : ' ') + what, fresh.length ? 'Show' : '', fresh.length ? function(){ select(fresh[0].id); } : null, 8000, {face:{uid:msg.uid, name:msg.who}});
  }
  return mineChanged && canon(loc, true) !== canon(synced[loc.id], true);
}
function cloudPut(doc){
  function run(tries){
    var body = plain(doc);
    return api('PUT', '/api/trees/' + encodeURIComponent(doc.id), {doc:body, baseRev:doc.rev || 0}).then(function(r){
      doc.rev = r.rev; synced[doc.id] = body;
      if (r.meta){ doc.nodes.forEach(function(n){ if (r.meta[n.id]) n.meta = r.meta[n.id]; }); if (doc === data){ updateWho(); if (selected && r.meta[selected] && mode === 'view' && !trace) renderPanel(); } }
    }, function(e){
      if (e.status === 409 && e.data && e.data.tree){
        var again = absorb(doc, e.data.tree, {text:'This trail was changed somewhere else, so the newer version is shown.'}, true);
        if (again && (tries || 0) < 4) return run((tries || 0) + 1);      /* send the combined version */
        return;
      }
      throw e;
    });
  }
  /* one write at a time per tree, so each carries the revision the last one produced */
  var p = (putChains[doc.id] || Promise.resolve()).then(function(){ return run(0); }, function(){ return run(0); });
  putChains[doc.id] = p.then(null, function(){});
  return p;
}
function treeById(id){ for (var i = 0; i < trees.length; i++) if (trees[i].id === id) return trees[i]; return null; }
/* A newer version of a tree has arrived from the server. */
function takeServerCopy(raw, msg, fromOther){
  var loc = treeById(raw.id);
  if (!loc){ var d = migrateTree(raw, raw.id, 'Untitled trail'); synced[d.id] = plain(d); trees.push(d); renderSidebar(); setFoot(typeof msg === 'string' ? msg : msg.text); return; }
  if (absorb(loc, raw, msg, fromOther)) dbPut(loc).then(function(){ if (loc === data && foot.textContent === 'Saving…') setFoot('Saved'); }, function(e){ setFoot(e.message); });
}
function dropLocal(loc, msg){
  trees = trees.filter(function(x){ return x !== loc; }); delete synced[loc.id];
  if (loc === data){ data = null; if (!trees.length){ var nb = blankTree('Untitled trail'); trees.push(nb); dbPut(nb).then(null, function(){}); } openTree(sortedTrees()[0].id); }
  else renderSidebar();
  setFoot(msg);
}
/* Things a merge could not decide. Nothing is thrown away: this side's value is offered back. */
var asideBox = null;
/* Put this side's value back after a clash. Returns false if the card is gone. */
function useMine(doc, it){
  if (it.what === 'tree'){ if (it.mine === undefined) delete doc[it.key]; else doc[it.key] = clone(it.mine); }
  else { var n = null; doc.nodes.forEach(function(x){ if (x.id === it.id) n = x; }); if (!n) return false; if (it.mine === undefined) delete n[it.key]; else n[it.key] = clone(it.mine); }
  if (doc === data){ render(); save(); } else { doc.updated = Date.now(); dbPut(doc).then(null, function(){}); renderSidebar(); }
  return true;
}
/* One field clash is a warning toast with Use mine; several, or a kept or restored card, open the list. */
function asideNotice(doc, items, who){
  var it = items[0];
  if (items.length !== 1 || !it.key || it.what === 'tree' || it.what === 'kept' || it.what === 'restored' || it.what === 'loop') return showAside(doc, items);
  var L = LABELS[it.kind] || LABELS.idea, f = {title:'title', decision:L[0], reason:L[1], outcome:L[2], status:'status', kind:'kind', parent:'place', date:'date'}[it.key] || it.key;
  showToast((who || 'Someone') + ' changed the ' + String(f).toLowerCase() + ' of “' + it.title + '” too. Theirs is kept.', 'Use mine', function(){ useMine(doc, it); }, 15000, {tone:'warn'});
}
function showAside(doc, items){
  if (asideBox) asideBox.remove();
  var body = h('div', {'class':'dialog share tn-dialog', role:'dialog', 'aria-modal':'true', 'aria-label':'Changes that need a look'});
  asideBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  asideBox.addEventListener('keydown', function(e){ e.stopPropagation(); if (e.key === 'Escape'){ asideBox.remove(); asideBox = null; } });
  function words(it){
    if (it.key === 'status') return PILL[it.mine] || String(it.mine);
    if (it.key === 'kind') return KINDS[it.mine] || String(it.mine);
    if (it.key === 'parent' || it.key === 'replacedBy' || it.key === 'here'){ var n = null; doc.nodes.forEach(function(x){ if (x.id === it.mine) n = x; }); return n ? '“' + n.title + '”' : it.mine ? 'a card that is no longer there' : 'none'; }
    if (it.key === 'lanes') return (it.mine || []).map(function(l){ return l.name; }).join(', ');
    return it.mine == null || it.mine === '' ? '(empty)' : String(typeof it.mine === 'object' ? JSON.stringify(it.mine) : it.mine);
  }
  function fieldName(it){ var L = LABELS[it.kind] || LABELS.idea; return {title:'title', decision:L[0], reason:L[1], outcome:L[2], status:'status', kind:'kind', parent:'place in the trail', lane:'lane', date:'date', approx:'approximate date', replacedBy:'“replaced by”', table:'table'}[it.key] || it.key; }
  body.appendChild(h('h2', {'class':'tn-dialog__title', text:'Merged, with ' + (items.length === 1 ? 'one thing' : items.length + ' things') + ' to check'}));
  body.appendChild(h('p', {'class':'hint', text:'You and someone else changed the same thing. Theirs is in the trail now. Yours is kept here so nothing is lost.'}));
  var ul = h('ul', {'class':'asides'});
  items.forEach(function(it){
    var li = h('li');
    if (it.what === 'kept') li.appendChild(h('span', {text:'“' + it.title + '” stays: you removed it, but it had been changed by someone else.'}));
    else if (it.what === 'restored') li.appendChild(h('span', {text:'“' + it.title + '” stays: someone else removed it, but you had changed it.'}));
    else if (it.what === 'loop') li.appendChild(h('span', {text:'“' + it.title + '” was left where it was: your move and theirs would have put two cards inside each other.'}));
    else {
      li.appendChild(h('span', null, [h('b', {text: it.what === 'tree' ? it.label : '“' + it.title + '”, ' + String(fieldName(it)).toLowerCase()}), h('br'), 'Yours: ', h('span', {'class':'mine', text:words(it)})]));
      li.appendChild(h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:'Use mine', on:{click:function(e){
        if (!useMine(doc, it)){ e.target.textContent = 'Card is gone'; e.target.disabled = true; return; }
        e.target.textContent = 'Used'; e.target.disabled = true;
      }}}));
    }
    ul.appendChild(li);
  });
  body.appendChild(ul);
  body.appendChild(h('div', {'class':'actions tn-dialog__actions'}, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Done', on:{click:function(){ asideBox.remove(); asideBox = null; }}})]));
  document.body.appendChild(asideBox);
  body.querySelector('.btn.primary').focus();
}
function incomingMsg(m, tree, isNew){
  var other = !!(m.who && cloud && m.who !== cloud.name);
  var text = (isNew && tree.shared ? tree.shared.owner + ' shared “' : m.by === 'claude' ? (other ? m.who + '’s Claude updated “' : 'Claude updated “') : other ? m.who + ' updated “' : 'Updated in another window: “') + tree.title + '”' + (isNew && tree.shared ? ' with you.' : '.') +
    (m.by === 'claude' && !other && data && data.id === m.id ? ' Ctrl or ⌘ + Z undoes it.' : '');
  return {text:text, who: other ? m.who : null, other:other, claude: m.by === 'claude', uid: m.uid || null};
}
function listenForChanges(){
  var es; try { es = new EventSource('/api/events'); } catch (e) { return; }
  es.onmessage = function(ev){
    var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || m.client === clientId) return;
    var loc = treeById(m.id);
    if (m.type === 'gone'){ if (loc) dropLocal(loc, '“' + loc.title + '” ' + (loc.shared ? 'is no longer shared with you.' : 'was deleted somewhere else.')); }
    else if (m.type === 'tree'){
      if (loc && (loc.rev || 0) >= m.rev) return;
      api('GET', '/api/trees/' + encodeURIComponent(m.id)).then(function(r){ var im = incomingMsg(m, r.tree, !treeById(m.id)); takeServerCopy(r.tree, im, im.other); }, function(){});
    }
  };
}
/* Without live updates, or after the page has been asleep, compare with the server and bring in what changed. */
var lastCatchUp = 0;
function catchUp(){
  if (!cloud || viewer || Date.now() - lastCatchUp < 4000) return;
  lastCatchUp = Date.now();
  api('GET', '/api/trees').then(function(r){
    var seen = {}, waitingBefore = pendingShares.map(function(p){ return p.id; }).join();
    pendingShares = r.pending || [];
    if (pendingShares.map(function(p){ return p.id; }).join() !== waitingBefore) renderSidebar();
    r.trees.forEach(function(raw){
      seen[raw.id] = 1;
      var loc = treeById(raw.id);
      if (!loc) takeServerCopy(raw, {text: raw.shared ? raw.shared.owner + ' shared “' + raw.title + '” with you.' : '“' + raw.title + '” was added elsewhere.'}, true);
      else if (raw.rev > (loc.rev || 0)){ var sharedTree = !!(raw.shared || (raw.sharing && raw.sharing.people)); takeServerCopy(raw, {text:'Caught up: “' + raw.title + '” changed while you were away.'}, sharedTree); }
    });
    trees.slice().forEach(function(loc){ if (loc.rev && !seen[loc.id]) dropLocal(loc, '“' + loc.title + '” ' + (loc.shared ? 'is no longer shared with you.' : 'was deleted somewhere else.')); });
  }, function(){});
}
window.addEventListener('focus', catchUp);
document.addEventListener('visibilitychange', function(){ if (document.visibilityState === 'visible') catchUp(); });
function dbAll(){ return cloud ? api('GET', '/api/trees').then(function(r){ pendingShares = r.pending || []; r.trees.forEach(function(t){ synced[t.id] = plain(migrateTree(t, t.id, 'Untitled trail')); }); return r.trees; }) : idbAll(); }
function dbPut(doc){ return cloud ? cloudPut(doc) : idbPut(doc); }
function dbDel(id){ return cloud ? api('DELETE', '/api/trees/' + encodeURIComponent(id)) : idbDel(id); }

var trees = [], data = null;           /* trees: every document; data: the open one */
var pendingShares = [];               /* trails shared with you by email, waiting for Accept or Decline: {id, title, owner, role} */
var saveT = null, dirty = false;
/* Undo history: one stack of document snapshots per tree, kept in memory for the session.
   save() is the single choke point for changes, so it records them. A `key` lets a burst
   of the same edit (dragging a colour picker) collapse into one step. */
var hist = {};
function snap(doc){ return JSON.stringify(doc, function(k, v){ return ((k === 'updated' || k === 'rev' || k === 'shared' || k === 'sharing' || k === 'removed') && this === doc) || k === 'meta' ? undefined : v; }); }   /* meta and removed: who changed or removed a card, set by the server */
function histFor(doc){ var hh = hist[doc.id]; if (!hh) hh = hist[doc.id] = {undo:[], redo:[], last:snap(doc), key:null, at:0}; return hh; }
function record(key){
  var hh = histFor(data), now = snap(data), t = Date.now();
  if (now === hh.last) return;
  if (!(key && key === hh.key && t - hh.at < 2000)){ hh.undo.push(hh.last); if (hh.undo.length > 100) hh.undo.shift(); }
  hh.redo = []; hh.last = now; hh.key = key || null; hh.at = t;
  updateUndoUi();
}
function fillDoc(target, src){ var k, rev = target.rev, keepS = target.shared, keepG = target.sharing; for (k in target) if (k !== 'id') delete target[k]; for (k in src) if (k !== 'id') target[k] = src[k]; if (src.rev == null && rev != null) target.rev = rev; if (src.shared == null && keepS) target.shared = keepS; if (src.sharing == null && keepG) target.sharing = keepG; }
function undo(redoing){
  if (!data || !scrim.hidden) return;
  ev('undo used', {redo:!!redoing});
  if (inline) finishInline(true);
  var hh = histFor(data), from = redoing ? hh.redo : hh.undo, to = redoing ? hh.undo : hh.redo;
  if (!from.length){ setFoot(redoing ? 'Nothing to redo.' : 'Nothing to undo.'); return; }
  to.push(hh.last); hh.last = from.pop(); hh.key = null;
  var metas = {}, gone = data.removed; data.nodes.forEach(function(n){ if (n.meta) metas[n.id] = n.meta; });
  fillDoc(data, JSON.parse(hh.last));
  data.nodes.forEach(function(n){ if (metas[n.id]) n.meta = metas[n.id]; });
  if (gone) data.removed = gone;
  if (selected && !byId(selected)) selected = null;
  trace = null; mode = 'view'; panelMsg = '';
  data.updated = Date.now(); dirty = true; clearTimeout(saveT); saveT = setTimeout(flush, 150);
  render();
  if (selected) bringIntoView(selected);
  setFoot(redoing ? 'Redone.' : 'Undone.');
}
function updateUndoUi(){
  var hh = data ? histFor(data) : null, u = document.getElementById('undobtn'), r = document.getElementById('redobtn');
  if (!u) return;
  u.disabled = !hh || !hh.undo.length; r.disabled = !hh || !hh.redo.length;
}
function save(key){
  if (!data || !canEdit()) return;
  record(key); requestPersist();
  data.updated = Date.now(); dirty = true;
  clearTimeout(saveT); saveT = setTimeout(flush, 150);
  setFoot('Saving…');
}
function flush(){
  clearTimeout(saveT);
  if (!dirty || !data) return;
  if (!storageOK){ setFoot('Browser storage is unavailable here, so changes last only until you close the page.'); return; }
  var doc = data; dirty = false;
  dbPut(doc).then(function(){ updateBackupUi(); if (!dirty && foot.textContent === 'Saving…') setFoot('Saved'); }, function(){ dirty = true; setFoot('Couldn’t save this change. Try again in a moment.'); });
}
document.addEventListener('visibilitychange', function(){ if (document.visibilityState === 'hidden') flush(); });
window.addEventListener('pagehide', flush);

/* ---------- view state ---------- */
var selected = null, mode = 'view', modeArg = null, panelMsg = '', trace = null;
var zoom = 1, collapsed = {}, lastL = null, reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
try { var zs = parseFloat(localStorage.getItem('dtree-zoom')); if (zs >= 0.2 && zs <= 1.5) zoom = zs; } catch (e) {}
var view = location.hash === '#history' ? 'history' : location.hash === '#tree' ? 'tree' : (function(){ try { return localStorage.getItem('dtree-view') === 'history' ? 'history' : 'tree'; } catch (e) { return 'tree'; } })();
var zooms = {tree: zoom, route: 1};
zoom = zooms[view];
var firstRender = true, inline = null;
var sbOpen = (function(){ try { var v = localStorage.getItem('dtree-sidebar'); if (v === '0') return false; if (v === '1') return true; } catch (e) {} return !window.matchMedia('(max-width:960px)').matches; })();
function collapsedKey(){ return 'dtree-collapsed:' + data.id; }
function loadCollapsed(){
  collapsed = {};
  try { collapsed = JSON.parse(localStorage.getItem(collapsedKey()) || (data.id === 'phd' ? localStorage.getItem('dtree-collapsed') : '') || '{}') || {}; } catch (e) { collapsed = {}; }
}
function saveCollapsed(){ try { localStorage.setItem(collapsedKey(), JSON.stringify(collapsed)); } catch (e) {} }

var I = {
  eye:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 7s2.2-4 6-4 6 4 6 4-2.2 4-6 4-6-4-6-4z"/><circle cx="7" cy="7" r="1.8"/></svg>',
  search:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="6" r="4"/><path d="M9 9l3 3"/></svg>',
  tree:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="1" y="4.5" width="4" height="5" rx="1"/><rect x="9" y="1" width="4" height="4" rx="1"/><rect x="9" y="9" width="4" height="4" rx="1"/><path d="M5 7h2v-4h2M7 7v4h2"/></svg>',
  route:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M1 4h12M1 10h12"/><circle cx="5" cy="4" r="1.6" fill="currentColor" stroke="none"/><circle cx="9.5" cy="10" r="1.6" fill="currentColor" stroke="none"/></svg>',
  logo:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><g fill="currentColor" stroke="none"><circle cx="2.6" cy="11.7" r="1.25" opacity=".55"/><circle cx="4.9" cy="8.6" r="1.45" opacity=".72"/><circle cx="7.6" cy="6" r="1.65" opacity=".88"/><circle cx="11.1" cy="3.6" r="2.35"/></g></svg>',
  share:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="4.5" r="2.2"/><path d="M1.5 12c.4-2.3 2-3.6 4-3.6s3.6 1.3 4 3.6M11 4.5v4M9 6.5h4"/></svg>',
  funnel:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h10L8.2 7.6V11L5.8 12V7.6z"/></svg>',
  user:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="4.6" r="2.4"/><path d="M2.2 12.3c.5-2.3 2.4-3.7 4.8-3.7s4.3 1.4 4.8 3.7"/></svg>',
  help:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="5.6"/><path d="M5.3 5.5a1.7 1.7 0 1 1 2.5 1.5c-.5.3-.8.6-.8 1.2M7 10.2h.01"/></svg>',
  fold:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M2 3h10M4.5 7H12M7 11h5"/><circle cx="2.5" cy="7" r=".9" fill="currentColor" stroke="none"/><circle cx="5" cy="11" r=".9" fill="currentColor" stroke="none"/></svg>',
  fit:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 1.5H1.5V5M9 1.5h3.5V5M5 12.5H1.5V9M9 12.5h3.5V9"/><rect x="4.5" y="4.5" width="5" height="5" rx="1"/></svg>',
  fs:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8.5 1.5h4v4M5.5 12.5h-4v-4M12.5 1.5L8 6M1.5 12.5L6 8"/></svg>',
  menu:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><path d="M1.5 3.5h11M1.5 7h11M1.5 10.5h11"/></svg>',
  plus:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M7 2.5v9M2.5 7h9"/></svg>',
  undo:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 2.5L2 5l2.5 2.5"/><path d="M2 5h6a3.5 3.5 0 0 1 0 7H5"/></svg>',
  redo:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 2.5L12 5 9.5 7.5"/><path d="M12 5H6a3.5 3.5 0 0 0 0 7h3"/></svg>',
  bulb:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.2 10.2h3.6M5.7 12.3h2.6M4.6 8.4a4 4 0 1 1 4.8 0c-.5.4-.7.9-.7 1.4H5.3c0-.5-.2-1-.7-1.4z"/></svg>',
  grip:'<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><circle cx="4" cy="2.5" r="1.1"/><circle cx="8" cy="2.5" r="1.1"/><circle cx="4" cy="6" r="1.1"/><circle cx="8" cy="6" r="1.1"/><circle cx="4" cy="9.5" r="1.1"/><circle cx="8" cy="9.5" r="1.1"/></svg>',
  more:'<svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor" aria-hidden="true"><circle cx="3" cy="7" r="1.3"/><circle cx="7" cy="7" r="1.3"/><circle cx="11" cy="7" r="1.3"/></svg>',
  cal:'<svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="1.5" y="2.5" width="11" height="10" rx="1.5"/><path d="M1.5 6h11M4.5 1v3M9.5 1v3"/></svg>',
  flag:'<svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 13V2h8l-2 3 2 3H3"/></svg>',
  dot:'<svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="7" cy="7" r="5"/></svg>',
  tag:'<svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 1.5h5l6 6-5 5-6-6z"/><circle cx="4.5" cy="4.5" r=".8" fill="currentColor"/></svg>',
  pinpanel:'<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 1.5h4M6 1.5v4L3.5 8h7L8 5.5v-4M7 8v4.5"/></svg>',
  pin:'<svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M7 13s4-4.2 4-7.3A4 4 0 0 0 3 5.7C3 8.8 7 13 7 13z"/><circle cx="7" cy="5.7" r="1.3"/></svg>'
};
document.body.insertAdjacentHTML('beforeend', stickerSprite());   /* the sticker art, drawn once and used by id */
var app = document.getElementById('app');
app.innerHTML =
 '<header class="topbar tn-topbar"><button class="tbtn icon tn-btn tn-btn--icon" type="button" id="sbtoggle" aria-label="Show or hide the trail list" aria-pressed="false" title="Trails">' + I.menu + '</button>' +
 '<span class="logo tn-logo">' + I.logo + '</span><nav class="tn-topbar__crumb" aria-label="Where you are"><span class="brand tn-topbar__crumb-parent">Hilbase</span><span class="crumb" aria-hidden="true">›</span><input class="ttitle tn-topbar__title" id="ttitle" type="text" maxlength="120" aria-label="Trail title" placeholder="Untitled trail" spellcheck="false"></nav>' +
 '<div class="seg tn-topbar__tabs" role="group" aria-label="View"><button class="segb tn-tab" type="button" data-view="tree" aria-pressed="false">' + I.tree + 'Tree</button><button class="segb tn-tab" type="button" data-view="history" aria-pressed="false">' + I.route + 'History</button></div>' +
 '<div class="tb-right tn-topbar__right"><button class="tbtn tn-btn tn-btn--sm" type="button" id="xall" hidden>Expand all</button>' +
 '<button class="tbtn icon tn-btn tn-btn--icon" type="button" id="undobtn" aria-label="Undo" title="Undo (Ctrl/⌘ Z)" disabled>' + I.undo + '</button>' +
 '<button class="tbtn icon tn-btn tn-btn--icon" type="button" id="redobtn" aria-label="Redo" title="Redo (Ctrl/⌘ Shift Z)" disabled>' + I.redo + '</button>' +
 '<span class="tn-avstack topfaces" id="topfaces" role="img" hidden></span>' +
 '<button class="tbtn tn-btn tn-btn--sm tn-btn--primary" type="button" id="sharebtn" aria-label="Share this trail" title="Share this trail" hidden>' + I.share + '<span class="tb-label">Share</span></button>' +
 '<button class="tbtn whobtn tn-btn tn-btn--sm" type="button" id="whobtn" aria-label="Whose cards to show" title="Whose cards to show" aria-expanded="false" aria-controls="whop" hidden>' + I.funnel + '<span class="tb-label" id="wholabel">Everyone</span></button>' +
 '<div class="help whop tn-popover" id="whop" hidden><div id="whorows"></div><div class="lfoot"><button class="btn tn-btn tn-btn--sm" type="button" id="whoall">Show everyone’s</button><span class="hint">Tick people to focus on their cards; the rest fade.</span></div></div>' +
 '<span class="chip ro tn-pill tn-pill--open" id="rochip" hidden></span>' +
 '<a class="tbtn tn-btn tn-btn--sm" id="signinlink" href="/signin" hidden>Sign in</a>' +
 '<button class="tbtn icon tn-btn tn-btn--icon" type="button" id="acctbtn" aria-label="Settings and account" title="Settings and account" aria-expanded="false" hidden>' + I.user + '</button>' +
 '<div class="acct" id="acct" role="region" aria-label="Settings" hidden></div>' +
 '<button class="tbtn icon tn-btn tn-btn--icon" type="button" id="helpbtn" aria-label="About this page" aria-expanded="false">' + I.help + '</button>' +
 '<div class="help helpdlg tn-popover" id="help" role="dialog" aria-label="Help" hidden><div class="helphead"><h2 class="tn-dialog__title">Help</h2><button class="closex" type="button" id="helpx" aria-label="Close help" title="Close (Esc)">×</button></div>' +
 '<div class="tn-tabs" id="helptabs" role="tablist"><button class="tn-tab" role="tab" type="button" data-hp="guide" aria-selected="true">How it works</button><button class="tn-tab" role="tab" type="button" data-hp="keys" id="helpkeystab" aria-selected="false">Shortcuts</button></div>' +
 '<div class="helppane" data-pane="guide"><p id="lede"></p>' +
 '<ul class="guide"><li><b>A trail is a tree.</b> The question first, options under it.</li><li><b>Dropped options stay</b>, with the reason.</li><li><b>You are here</b> marks the card you’re working from.</li><li><b>Share</b> to work together. Each person can add their own view.</li><li><b>Claude</b> can log as you talk. Everything also works by hand.</li></ul><p id="fbrow" hidden><button class="btn tn-btn" type="button" id="fbbtn">Send feedback</button></p><h4>Your data</h4><p id="datainfo"></p>' +
 '<div id="touchhelp" hidden><h4>On a phone</h4><p>Tap a card to open it, then use Add under, Add next to and Edit below the trail. Double-tap a card to rename it. Dragging and shortcuts work on a computer.</p></div>' +
 '</div><div class="helppane" data-pane="keys" hidden><div id="keyhelp">' +
 '<div class="tn-shortcut">Add a card beside this one<span class="tn-shortcut__keys"><kbd class="tn-kbd">Enter</kbd></span></div>' +
 '<div class="tn-shortcut">Add a card under this one<span class="tn-shortcut__keys"><kbd class="tn-kbd">Tab</kbd></span></div>' +
 '<div class="tn-shortcut">Move between cards<span class="tn-shortcut__keys"><kbd class="tn-kbd">←</kbd><kbd class="tn-kbd">→</kbd><kbd class="tn-kbd">↑</kbd><kbd class="tn-kbd">↓</kbd></span></div>' +
 '<div class="tn-shortcut">Rename<span class="tn-shortcut__keys"><kbd class="tn-kbd">F2</kbd> or double-click</span></div>' +
 '<div class="tn-shortcut">Kind: idea, decision, question, finding, event, task<span class="tn-shortcut__keys"><kbd class="tn-kbd">1</kbd>–<kbd class="tn-kbd">6</kbd></span></div>' +
 '<div class="tn-shortcut">Next status, or back<span class="tn-shortcut__keys"><kbd class="tn-kbd">S</kbd> <kbd class="tn-kbd">Shift</kbd><kbd class="tn-kbd">S</kbd></span></div>' +
 '<div class="tn-shortcut">Delete the card and its branch<span class="tn-shortcut__keys"><kbd class="tn-kbd">Delete</kbd></span></div>' +
 '<div class="tn-shortcut">Reorder, or move out and in<span class="tn-shortcut__keys"><kbd class="tn-kbd">Alt</kbd><kbd class="tn-kbd">↑</kbd><kbd class="tn-kbd">↓</kbd> <kbd class="tn-kbd">Alt</kbd><kbd class="tn-kbd">←</kbd><kbd class="tn-kbd">→</kbd></span></div>' +
 '<div class="tn-shortcut">Undo, and redo<span class="tn-shortcut__keys"><kbd class="tn-kbd">Ctrl</kbd><kbd class="tn-kbd">Z</kbd> <kbd class="tn-kbd">Ctrl</kbd><kbd class="tn-kbd">Shift</kbd><kbd class="tn-kbd">Z</kbd></span></div>' +
 '<div class="tn-shortcut">Cancel, or clear the selection<span class="tn-shortcut__keys"><kbd class="tn-kbd">Esc</kbd></span></div>' +
 '<div class="tn-shortcut">Zoom<span class="tn-shortcut__keys"><kbd class="tn-kbd">+</kbd> <kbd class="tn-kbd">−</kbd></span></div>' +
 '<p class="hint" style="margin-top:8px">Drag a card onto another to move it: the middle puts it inside, the top or bottom edge beside. On a Mac, use ⌘ for Ctrl.</p></div></div><p class="help-foot"><button class="linkbtn tn-link" type="button" id="tipsreset">Show tips again</button></p></div></div></header>' +
 '<div class="mseg" id="mseg"><div class="tn-seg" role="tablist" aria-label="View"><button class="tn-seg__opt" role="tab" type="button" data-pv="outline">Outline</button><button class="tn-seg__opt" role="tab" type="button" data-pv="map">Map</button><button class="tn-seg__opt" role="tab" type="button" data-pv="history">History</button></div></div>' +
 '<div class="stage"><div class="sbscrim" id="sbscrim"></div><aside class="sidebar tn-sidebar" id="sidebar" aria-label="Trails"><div class="sbbrand"><span class="tn-logo">' + I.logo + '</span><span>Hilbase</span><button class="closex" type="button" id="sbclose" aria-label="Close the trail list">×</button></div><div class="sb-head tn-sidebar__head"><span class="tn-section__label">My trails</span><button class="tbtn icon tn-btn tn-btn--icon" type="button" id="newtree" title="New trail" aria-label="New trail">' + I.plus + '</button></div>' +
 '<label class="tn-search sb-search">' + I.search + '<input type="search" id="trailsearch" placeholder="Search trails" aria-label="Search trails" autocomplete="off"></label>' +
 '<div class="sb-lists"><ul class="sb-list tn-sidebar__group" id="treelist" aria-label="My trails"></ul>' +
 '<div class="sb-group" id="sharedgroup" hidden><div class="tn-sidebar__head"><span class="tn-section__label">Shared with me</span></div><ul class="sb-list tn-sidebar__group" id="sharedlist" aria-label="Shared with me"></ul></div>' +
 '<p class="sb-none hint" id="sbnone" hidden>No trails match.</p></div>' +
 '<div class="sb-foot"><div class="sb-links"><button class="sb-link tn-link tn-link--quiet" type="button" id="importbtn">Import a file…</button><button class="sb-link tn-link tn-link--quiet" type="button" id="examplebtn">Example trail</button></div><input type="file" id="importfile" accept="application/json,.json" hidden>' +
 '<div class="sb-backup tn-sidebar__foot" id="sbbackup"><span class="bk-dot tn-dot" aria-hidden="true"></span><span id="bktext"></span><button class="xbtn tn-btn tn-btn--sm" type="button" id="backupbtn" title="Download one file with all your trails">Back up</button></div></div></aside>' +
 '<div class="treecol"><div class="focusbar tn-focusbar" id="focusbar" role="status" hidden></div><div class="canvas tn-canvas" id="canvas" tabindex="-1"></div>' +
 "<div class=\"minimap\" id=\"minimap\" hidden role=\"img\" aria-label=\"Map of the whole trail. Click or drag to move there.\"><canvas width=\"0\" height=\"0\"></canvas></div>" +
 '<div class="zoomer tn-zoom" role="toolbar" aria-label="Zoom">' +
 '<button class="zb tn-btn tn-btn--icon" type="button" id="zout" aria-label="Zoom out">−</button>' +
 '<button class="zb zlabel tn-zoom__level" type="button" id="zlabel" title="Actual size" aria-label="Zoom level, select for actual size" aria-live="polite">100%</button>' +
 '<button class="zb tn-btn tn-btn--icon" type="button" id="zin" aria-label="Zoom in">+</button>' +
 '<span class="sep"></span><button class="zb tn-btn tn-btn--icon" type="button" id="foldbtn" aria-haspopup="menu" aria-label="Fold to a level" title="Fold to a level">' + I.fold + '</button>' +
 '<button class="zb tn-btn tn-btn--icon" type="button" id="zfit" title="Show everything">' + I.fit + '</button>' +
 '<span class="sep"></span><button class="zb tn-btn tn-btn--icon" type="button" id="fsbtn" aria-pressed="false" aria-label="Full screen" title="Full screen">' + I.fs + '</button>' +
 '</div><div class="tip tn-tip" id="tip" role="note" hidden><span class="tip-ico">' + I.bulb + '</span><p id="tip-text"></p><button class="tip-x tn-tip__close" type="button" id="tip-x" aria-label="Dismiss this tip" title="Dismiss">×</button></div>' +
 '</div><aside class="panel tn-panel" id="panel" aria-live="polite"></aside></div>' +
 '<div class="menu tn-menu" id="treemenu" role="menu" hidden></div>' +
 '<div class="scrim tn-scrim" id="scrim" hidden><div class="dialog tn-dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-text"><h2 class="tn-dialog__title" id="dlg-title"></h2><p class="tn-dialog__text" id="dlg-text"></p><div class="actions tn-dialog__actions"><button class="btn tn-btn" type="button" id="dlg-cancel">Cancel</button><button class="btn danger tn-btn tn-btn--danger-solid" type="button" id="dlg-ok"></button></div></div></div>' +
 '<div class="toast tn-toast" id="toast" role="status" hidden><span id="toast-text"></span><button class="linkbtn tn-toast__action" type="button" id="toast-act"></button></div>' +
 '<p class="foot" id="foot" role="status"></p>';
(function(){
  var hb = document.getElementById('helpbtn'), hp = document.getElementById('help');
  function setHelp(on){ hp.hidden = !on; hb.setAttribute('aria-expanded', String(on)); }
  hb.addEventListener('click', function(){ setHelp(hp.hidden); });
  document.getElementById('helpx').addEventListener('click', function(){ setHelp(false); hb.focus(); });
  document.getElementById('helptabs').addEventListener('click', function(e){
    var t = e.target.closest && e.target.closest('[data-hp]'); if (!t) return;
    [].forEach.call(this.children, function(b){ b.setAttribute('aria-selected', String(b === t)); });
    [].forEach.call(hp.querySelectorAll('.helppane'), function(pn){ pn.hidden = pn.getAttribute('data-pane') !== t.getAttribute('data-hp'); });
  });
  document.addEventListener('click', function(e){ if (!hp.hidden && !hp.contains(e.target) && e.target !== hb && !hb.contains(e.target)) setHelp(false); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !hp.hidden) setHelp(false); });
})();
var canvas = document.getElementById('canvas');
var panel = document.getElementById('panel');
var foot = document.getElementById('foot');
var ttitle = document.getElementById('ttitle');

function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function byId(id){ for (var i=0;i<data.nodes.length;i++) if (data.nodes[i].id === id) return data.nodes[i]; return null; }
function kidsOf(id){ return data.nodes.filter(function(n){ return n.parent === id; }); }
function h(tag, attrs, kids){
  var el = document.createElement(tag);
  if (attrs) for (var k in attrs){
    if (k === 'text') el.textContent = attrs[k];
    else if (k === 'on') for (var ev in attrs.on) el.addEventListener(ev, attrs.on[ev]);
    else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
  }
  (kids || []).forEach(function(c){ if (c) el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
  return el;
}
function wrap(text, max, lines){
  var words = String(text || 'Untitled').split(/\s+/), out = [], cur = '';
  words.forEach(function(w){ if ((cur + ' ' + w).trim().length > max && cur){ out.push(cur); cur = w; } else cur = (cur + ' ' + w).trim(); });
  if (cur) out.push(cur);
  if (out.length > lines){ out = out.slice(0, lines); out[lines-1] = out[lines-1].replace(/\s*\S*$/, '') + '…'; }
  return out;
}

/* ---------- in-app confirm ---------- */
var scrim = document.getElementById('scrim'), dlgOk = document.getElementById('dlg-ok'), dlgCancel = document.getElementById('dlg-cancel'), dlgDone = null, dlgPrev = null;
function askConfirm(o, cb){
  document.getElementById('dlg-title').textContent = o.title;
  document.getElementById('dlg-text').textContent = o.text;
  dlgOk.textContent = o.ok || 'Delete'; dlgOk.className = 'btn tn-btn ' + (o.danger === false ? 'primary tn-btn--primary' : 'danger tn-btn--danger-solid');
  dlgPrev = document.activeElement; dlgDone = cb; scrim.hidden = false;
  setTimeout(function(){ dlgCancel.focus(); }, 0);
}
function closeConfirm(yes){
  if (scrim.hidden) return;
  scrim.hidden = true; var cb = dlgDone; dlgDone = null;
  var prev = dlgPrev; dlgPrev = null;
  if (prev && prev.focus && document.contains(prev)) prev.focus({preventScroll:true});
  if (cb) cb(!!yes);
}
dlgOk.addEventListener('click', function(){ closeConfirm(true); });
dlgCancel.addEventListener('click', function(){ closeConfirm(false); });
scrim.addEventListener('click', function(e){ if (e.target === scrim) closeConfirm(false); });
scrim.addEventListener('keydown', function(e){
  if (e.key === 'Tab'){ e.preventDefault(); (document.activeElement === dlgOk ? dlgCancel : dlgOk).focus(); }
});
document.addEventListener('keydown', function(e){
  if (scrim.hidden) return;
  if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); closeConfirm(false); }
  else if (!scrim.contains(e.target)) e.stopPropagation();
}, true);

/* ---------- sidebar: many trees ---------- */
var sidebar = document.getElementById('sidebar'), treelist = document.getElementById('treelist'), treemenu = document.getElementById('treemenu');
function setSidebar(on){
  sbOpen = on; document.body.classList.toggle('sb-off', !on);
  document.getElementById('sbtoggle').setAttribute('aria-pressed', String(on));
  if (!phone()) try { localStorage.setItem('dtree-sidebar', on ? '1' : '0'); } catch (e) {}   /* the phone drawer never changes the desktop choice */
  document.body.classList.toggle('drawer-open', on && phone());
}
document.getElementById('sbtoggle').addEventListener('click', function(){ setSidebar(!sbOpen); });
document.getElementById('sbscrim').addEventListener('click', function(){ setSidebar(false); });
document.getElementById('sbclose').addEventListener('click', function(){ setSidebar(false); document.getElementById('sbtoggle').focus(); });
document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && document.body.classList.contains('drawer-open')){ setSidebar(false); e.stopPropagation(); } }, true);
var searchCounted = false;
document.getElementById('trailsearch').addEventListener('input', function(){ if (!searchCounted){ searchCounted = true; ev('search used'); } renderSidebar(); });
document.getElementById('trailsearch').addEventListener('keydown', function(e){
  if (e.key === 'Escape' && this.value){ e.preventDefault(); e.stopPropagation(); this.value = ''; renderSidebar(); }
  else if (e.key === 'Enter'){ var first = document.querySelector('#sidebar .sb-name'); if (first){ e.preventDefault(); first.click(); } }
});
function sortedTrees(){ return trees.slice().sort(function(a, b){ return (b.updated || 0) - (a.updated || 0); }); }
var renaming = null;
function renderSidebar(){
  updateBackupUi();
  treelist.innerHTML = '';
  var sharedlist = document.getElementById('sharedlist'), q = (document.getElementById('trailsearch').value || '').trim().toLowerCase(), shown = 0, nShared = 0;
  sharedlist.innerHTML = '';
  sortedTrees().forEach(function(t){
    if (q && String(t.title || '').toLowerCase().indexOf(q) < 0 && !(data && t.id === data.id && renaming === t.id)) return;
    shown++; if (t.shared) nShared++;
    var list = t.shared ? sharedlist : treelist;
    var active = data && t.id === data.id;
    var li = h('li', {'class':'sb-item tn-siderow' + (active ? ' is-active' : ''), 'data-tree':t.id});
    if (renaming === t.id){
      var inp = h('input', {type:'text', 'class':'sb-rename', value:t.title, maxlength:'120', 'aria-label':'Trail title'});
      function done(ok){ if (renaming !== t.id) return; renaming = null; var v = inp.value.trim(); if (ok && v && v !== t.title){ t.title = v; t.updated = Date.now(); if (t === data) save(); else dbPut(t); } renderSidebar(); syncTitle(); if (phone() && t === data) setSidebar(false); }
      inp.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); done(true); } else if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); done(false); } });
      inp.addEventListener('blur', function(){ done(true); });
      li.appendChild(inp);
      list.appendChild(li);
      setTimeout(function(){ inp.focus(); inp.select(); }, 0);
      return;
    }
    li.appendChild(h('button', {'class':'sb-name', type:'button', 'aria-current': active ? 'true' : null, on:{click:function(){ openTree(t.id); if (phone()) setSidebar(false); }}}, [
      t.shared ? h('span', {'class':'tn-av tn-av--sm', style:'--av:' + avatarColor(t.shared.ownerId || t.shared.owner || '?'), title:'Shared with you by ' + t.shared.owner, 'aria-hidden':'true', text:initials(t.shared.owner)})
        : h('span', {'class':'tn-dot' + (active ? ' tn-dot--on' : ''), 'aria-hidden':'true'}),
      h('span', {'class':'sb-title tn-siderow__name', text:t.title || 'Untitled trail'}),
      t.shared && t.shared.role === 'viewer' ? h('span', {'class':'sb-tag tn-pill tn-pill--sm', title:'Shared with you to read', text:'Read'}) : null,
      t.sharing && (t.sharing.people || t.sharing.link) ? h('span', {'class':'sb-tag mine tn-pill tn-pill--sm', title: (t.sharing.people ? 'Shared with ' + t.sharing.people + (t.sharing.people === 1 ? ' person' : ' people') : '') + (t.sharing.people && t.sharing.link ? ', and ' : '') + (t.sharing.link ? 'has a read-only link' : ''), text:'Shared'}) : null,
      h('span', {'class':'sb-count tn-siderow__count', text:String(t.nodes.length)})
    ]));
    li.appendChild(h('button', {'class':'sb-more tn-btn tn-btn--icon', type:'button', 'aria-label':'Options for ' + t.title, 'aria-haspopup':'menu', on:{click:function(e){ e.stopPropagation(); openMenu(t, e.currentTarget); }}}));
    li.lastChild.innerHTML = I.more;
    list.appendChild(li);
  });
  /* invitations waiting: shown first under Shared with me, with Accept and a quiet Decline; nothing of the trail opens until accepted */
  pendingShares.forEach(function(p){
    if (q && String(p.title || '').toLowerCase().indexOf(q) < 0) return;
    shown++; nShared++;
    var li = h('li', {'class':'sb-item sb-pending tn-siderow'}, [
      h('span', {'class':'tn-av tn-av--sm', style:'--av:' + avatarColor(p.owner || '?'), 'aria-hidden':'true', text:initials(p.owner)}),
      h('span', {'class':'sb-pending__text'}, [
        h('span', {'class':'sb-title tn-siderow__name', text:p.title || 'Untitled trail'}),
        h('span', {'class':'sb-pending__from', text:p.owner + ' invited you to ' + (p.role === 'viewer' ? 'read' : 'edit')}),
        h('span', {'class':'sb-pending__acts'}, [
          h('button', {'class':'tn-btn tn-btn--sm tn-btn--primary', type:'button', text:'Accept', on:{click:function(){ answerShare(p, true); }}}),
          h('button', {'class':'tn-link tn-link--quiet sb-pending__no', type:'button', text:'Decline', 'aria-label':'Decline ' + (p.title || 'this trail'), on:{click:function(){ answerShare(p, false); }}})
        ])
      ])
    ]);
    sharedlist.insertBefore(li, sharedlist.firstChild);
  });
  document.getElementById('sharedgroup').hidden = !nShared;
  document.getElementById('sbnone').hidden = shown > 0 || !q;
}
/* accepting brings the trail in and opens it; declining removes the invitation (the owner sees it gone) */
function answerShare(p, yes){
  api('POST', '/api/shares/' + encodeURIComponent(p.id) + '/' + (yes ? 'accept' : 'decline')).then(function(){
    pendingShares = pendingShares.filter(function(x){ return x.id !== p.id; });
    if (!yes){ renderSidebar(); showToast('Declined “' + p.title + '”.'); return; }
    return api('GET', '/api/trees/' + encodeURIComponent(p.id)).then(function(r){
      var raw = r.tree || r; if (!treeById(raw.id)){ var d = migrateTree(raw, raw.id, 'Untitled trail'); synced[d.id] = plain(d); trees.push(d); }
      renderSidebar(); openTree(raw.id); if (phone()) setSidebar(false);
    });
  }).then(null, function(e){ pendingShares = pendingShares.filter(function(x){ return x.id !== p.id; }); renderSidebar(); showToast(e.message, null, null, 8000, {tone:'warn'}); });
}
function openMenu(t, btn){
  if (!treemenu.hidden && treemenu.getAttribute('data-for') === t.id){ closeMenu(); return; }
  treemenu.innerHTML = '';
  treemenu.setAttribute('data-for', t.id);
  function item(label, fn, cls){ treemenu.appendChild(h('button', {'class':'mi tn-menu__item' + (cls ? ' ' + cls + ' tn-menu__item--' + cls : ''), type:'button', role:'menuitem', text:label, on:{click:function(){ closeMenu(); fn(); }}})); }
  var ro = t.shared && t.shared.role === 'viewer';
  if (!ro) item('Rename', function(){ renaming = t.id; renderSidebar(); });
  if (cloud && !t.shared) item('Share…', function(){ openShare(t); });
  item('Save as file', function(){ exportTree(t); });
  item('Use in a code project…', function(){ if (t.id !== data.id) openTree(t.id); openCodeProject(); });
  if (!ro) item('Replace from file…', function(){ pickFile(function(doc){ replaceTree(t, doc); }); });
  item(t.shared ? 'Leave this trail' : 'Delete', function(){ deleteTree(t); }, 'danger');
  var r = btn.getBoundingClientRect();
  treemenu.hidden = false;
  treemenu.style.top = (r.bottom + window.scrollY + 4) + 'px';
  treemenu.style.left = Math.min(r.left + window.scrollX, window.innerWidth - treemenu.offsetWidth - 8) + 'px';
  treemenu.firstChild.focus();
}
function closeMenu(){ treemenu.hidden = true; treemenu.removeAttribute('data-for'); }
function openCardMenu(n, btn){
  var key = 'card:' + n.id;
  if (!treemenu.hidden && treemenu.getAttribute('data-for') === key){ closeMenu(); return; }
  treemenu.innerHTML = ''; treemenu.setAttribute('data-for', key);
  function item(label, fn, cls){ treemenu.appendChild(h('button', {'class':'mi tn-menu__item' + (cls ? ' ' + cls + ' tn-menu__item--' + cls : ''), type:'button', role:'menuitem', text:label, on:{click:function(){ closeMenu(); fn(); }}})); }
  item('Add with details…', function(){ mode='add'; modeArg=n.id; render(); });
  if (data.nodes.length > 1) item('Connect to another card', function(){ mode='link'; render(); });
  if (kidsOf(n.id).length) item(collapsed[n.id] ? 'Expand branch' : 'Collapse branch', function(){ toggleBranch(n.id); });
  if (data.here !== n.id) item('Mark “You are here”', function(){ commit(function(){ data.here = n.id; }); });
  treemenu.appendChild(h('div', {'class':'tn-menu__sep', role:'separator'}));
  item(kidsOf(n.id).length ? 'Delete branch' : 'Delete', function(){ deleteBranch(n.id, false); }, 'danger');
  var r = btn.getBoundingClientRect();
  treemenu.hidden = false;
  treemenu.style.top = (r.bottom + window.scrollY + 4) + 'px';
  treemenu.style.left = Math.max(8, Math.min(r.right + window.scrollX - treemenu.offsetWidth, window.innerWidth - treemenu.offsetWidth - 8)) + 'px';
  treemenu.firstChild.focus();
}
document.addEventListener('click', function(e){ if (!treemenu.hidden && !treemenu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !treemenu.hidden){ closeMenu(); e.stopPropagation(); } }, true);
function syncTitle(){ if (data && document.activeElement !== ttitle) ttitle.value = data.title; document.title = (data ? data.title + ' · ' : '') + 'Hilbase'; }
ttitle.addEventListener('change', function(){ var v = ttitle.value.trim(); if (!v){ ttitle.value = data.title; return; } if (v !== data.title){ data.title = v; save(); renderSidebar(); } document.title = v + ' · Hilbase'; });
ttitle.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); ttitle.blur(); } else if (e.key === 'Escape'){ ttitle.value = data.title; ttitle.blur(); } });
function openTree(id){
  var t = null; trees.forEach(function(x){ if (x.id === id) t = x; }); if (!t || t === data) return;
  flush();
  data = t; selected = data.here; trace = null; mode = 'view'; panelMsg = ''; inline = null; firstRender = true; lastL = null;
  loadCollapsed(); histFor(data);
  var foldedBefore = false; try { foldedBefore = localStorage.getItem(collapsedKey()) != null; } catch (e) { foldedBefore = true; }
  if (!foldedBefore && data.nodes.length > BIG_TRAIL){
    var dm = depthMap();
    data.nodes.forEach(function(n){ if (dm[n.id] >= 2 && kidsOf(n.id).length) collapsed[n.id] = true; });
    if (data.here && byId(data.here)) revealPath(data.here);
    saveCollapsed(); bigOpened = true;
  }
  zooms.tree = treeZoom(); if (view === 'tree') zoom = zooms.tree;
  try { localStorage.setItem('dtree-open', id); } catch (e) {}
  render();
  if (bigOpened){ bigOpened = false; setFoot('A long trail, so it opens at 3 levels. Fold to a level, by the zoom, shows more.'); }
}
function treeZoom(){ try { var z = parseFloat(localStorage.getItem('dtree-zoom:' + data.id)); if (z >= 0.2 && z <= 1.5) return z; } catch (e) {} return 1; }
function addTree(doc){ trees.push(doc); dbPut(doc).then(null, function(){}); openTree(doc.id); }
document.getElementById('newtree').addEventListener('click', function(){ var d = blankTree('Untitled trail'); addTree(d); renaming = d.id; renderSidebar(); });
function download(name, obj){
  var blob = new Blob([JSON.stringify(obj, null, 2) + '\n'], {type:'application/json'});
  var a = h('a', {href:URL.createObjectURL(blob), download:name});
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function(){ URL.revokeObjectURL(a.href); }, 1000);
}
function exportTree(t){
  ev('trail exported');
  var out = clone(t); delete out.updated; delete out.rev; delete out.shared; delete out.sharing;
  download((t.title || 'tree').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 80) + '.json', out);
}

/* ---------- data safety: backup of everything, and where the data lives ---------- */
var DAY = 864e5, persisted = null, askedPersist = false;
function backupAt(){ try { return +localStorage.getItem('dtree-backup-at') || 0; } catch (e) { return 0; } }
function backupAll(){
  ev('backup downloaded');
  flush();
  var now = new Date();
  download('trailnote-backup-' + isoD(now) + '.json', {app:'trailnote', format:1, exported:now.toISOString(), trees:sortedTrees().map(function(t){ var o = clone(t); delete o.updated; delete o.rev; delete o.shared; delete o.sharing; return o; })});
  try { localStorage.setItem('dtree-backup-at', String(now.getTime())); } catch (e) {}
  updateBackupUi();
  setFoot('Backup of ' + trees.length + (trees.length === 1 ? ' trail' : ' trails') + ' saved to your downloads. Keep the file somewhere safe.');
}
function restoreBackup(doc){
  ev('file imported', {kind:'backup'});
  var added = [], same = 0;
  doc.trees.forEach(function(raw){
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.nodes)) return;
    var d = migrateTree(raw, treeId(), 'Restored trail'), have = null;
    trees.forEach(function(t){ if (t.id === d.id) have = t; });
    if (have){
      if (snap(migrateTree(have, have.id, have.title)) === snap(d)){ same++; return; }
      d.id = treeId(); d.title = (d.title + ' (restored)').slice(0, 120);
    }
    d.updated = Date.now(); trees.push(d); dbPut(d).then(null, function(){}); added.push(d);
  });
  if (added.length) openTree(added[0].id);
  renderSidebar();
  setFoot(added.length ? 'Restored ' + added.length + (added.length === 1 ? ' trail' : ' trails') + ' from the backup' + (same ? '; ' + same + ' already here and unchanged.' : '.') : same ? 'Nothing to restore: every trail in that backup is already here, unchanged.' : 'That backup has no trails in it.');
}
function agoText(t){
  var d = Math.floor((Date.now() - t) / DAY);
  return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d + ' days ago';
}
function updateBackupUi(){
  var box = document.getElementById('sbbackup'); if (!box) return;
  if (cloud){
    box.classList.remove('due');
    document.getElementById('bktext').textContent = 'Saved to your account';
    box.title = 'Your trails are saved to your Hilbase account. “Back up” still downloads a copy of all of them as one file.';
    var ci = document.getElementById('datainfo');
    if (ci) ci.textContent = 'Signed in as ' + cloud.email + '. Saved to your account. “Back up” downloads a copy.';
    return;
  }
  var at = backupAt(), nodes = 0, changed = false;
  trees.forEach(function(t){ nodes += t.nodes.length; if (t.nodes.length && (t.updated || 0) > at) changed = true; });
  var due = changed && (at ? Date.now() - at > 7 * DAY : nodes >= 10);
  box.classList.toggle('due', due);
  document.getElementById('bktext').textContent = at ? 'Backed up ' + agoText(at) + (changed ? ', changed since' : '') : (nodes ? 'Not backed up yet' : 'Saved in this browser only');
  box.title = 'Saved in this browser only. A backup is one file you can import here or on another device.';
  var info = document.getElementById('datainfo');
  if (info) info.textContent = 'Saved in this browser only, never sent anywhere. ' +
    (persisted === true ? '' : 'The browser may clear them if space runs low. ') + 'Use “Back up” to keep a copy.';
}
function requestPersist(){
  if (askedPersist) return; askedPersist = true;
  try {
    if (!navigator.storage || !navigator.storage.persist) return;
    navigator.storage.persisted().then(function(p){ return p || navigator.storage.persist(); }).then(function(v){ persisted = !!v; updateBackupUi(); }, function(){});
  } catch (e) {}
}
var fileCb = null, importfile = document.getElementById('importfile');
function pickFile(cb){ fileCb = cb; importfile.value = ''; importfile.click(); }
importfile.addEventListener('change', function(){
  var f = importfile.files && importfile.files[0], cb = fileCb; fileCb = null; if (!f || !cb) return;
  var rd = new FileReader();
  rd.onload = function(){ var doc; try { doc = JSON.parse(rd.result); } catch (e) { setFoot('That file can’t be read. It needs to be a file saved from Hilbase.'); return; }
    if (doc && typeof doc === 'object' && Array.isArray(doc.trees)){
      if (cb.acceptsBackup) restoreBackup(doc); else setFoot('That file is a backup of several trees. Use “Import a file…” at the bottom of the trail list to restore it.');
      return;
    }
    if (!doc || typeof doc !== 'object' || !Array.isArray(doc.nodes)){ setFoot('That file isn’t a Hilbase trail or backup.'); return; }
    cb(doc, f.name.replace(/\.json$/i, '')); };
  rd.onerror = function(){ setFoot('Couldn’t read that file.'); };
  rd.readAsText(f);
});
document.getElementById('importbtn').addEventListener('click', function(){
  function one(raw, name){ var d = migrateTree(raw, treeId(), name || 'Imported trail'); if (trees.some(function(t){ return t.id === d.id; })) d.id = treeId(); d.updated = Date.now(); addTree(d); setFoot('Imported “' + d.title + '” with ' + d.nodes.length + (d.nodes.length === 1 ? ' card.' : ' cards.')); }
  one.acceptsBackup = true; pickFile(one);
});
document.getElementById('backupbtn').addEventListener('click', backupAll);
var seedRaw = null;
try { seedRaw = JSON.parse(document.getElementById('data').textContent); } catch (e) { seedRaw = null; }
function openExample(){
  var has = null; trees.forEach(function(t){ if (t.id === 'example') has = t; });
  if (has) openTree(has.id);
  else {
    if (!seedRaw || !Array.isArray(seedRaw.nodes)){ setFoot('The example trail isn’t available in this build.'); return; }
    var d = migrateTree(seedRaw, 'example', 'Example trail'); d.id = 'example'; d.updated = Date.now();
    addTree(d); setFoot('Opened the example. It is yours to edit or delete.');
  }
  /* someone asking for the example wants to see the whole trail first: fit it, with no card open over it */
  if (data.id === 'example'){ selected = null; trace = null; render(); if (view === 'tree' && !isOutline()) fitZoom(); }
}
document.getElementById('examplebtn').addEventListener('click', openExample);
function replaceTree(t, raw){
  var d = migrateTree(raw, t.id, t.title); d.id = t.id;
  if (t === data){ fillDoc(data, d); selected = data.here; trace = null; mode = 'view'; save(); }
  else { d.updated = Date.now(); trees[trees.indexOf(t)] = d; delete hist[t.id]; dbPut(d).then(null, function(){}); }
  render(); setFoot('Replaced the contents of “' + d.title + '”.' + (t === data ? ' Undo brings the old contents back.' : ''));
}
function deleteTree(t){
  if (t.shared){
    askConfirm({title:'Leave “' + t.title + '”?', text:'It will go from your list. The trail itself stays with ' + t.shared.owner + ', who can share it with you again.', ok:'Leave'}, function(yes){ if (yes) reallyDeleteTree(t); });
    return;
  }
  askConfirm({title:'Delete “' + t.title + '”?', text:'Its ' + t.nodes.length + (t.nodes.length === 1 ? ' card' : ' cards') + ' and ' + t.links.length + (t.links.length === 1 ? ' connection' : ' connections') + ' will be removed from this browser. This cannot be undone. Use “Save as file” first if you want a copy.', ok:'Delete trail'}, function(yes){ if (yes) reallyDeleteTree(t); });
}
function reallyDeleteTree(t){
  trees = trees.filter(function(x){ return x !== t; });
  dbDel(t.id).then(null, function(){});
  try { localStorage.removeItem('dtree-collapsed:' + t.id); localStorage.removeItem('dtree-celebrated:' + t.id); } catch (e) {}
  if (t === data){ data = null; if (!trees.length){ var nb = blankTree('Untitled trail'); trees.push(nb); dbPut(nb).then(null, function(){}); } openTree(sortedTrees()[0].id); }
  else renderSidebar();
  if (t.shared){ setFoot('You left “' + t.title + '”.'); return; }
  showToast('Deleted “' + t.title + '”.', 'Undo', function(){
    if (trees.indexOf(t) < 0) trees.push(t);
    t.updated = Date.now(); dbPut(t).then(null, function(){});
    openTree(t.id); renderSidebar(); setFoot('Restored “' + t.title + '”.');
  });
}
var toastEl = document.getElementById('toast'), toastT = null, toastFn = null;
function showToast(text, label, fn, ms, o){
  o = o || {};
  document.getElementById('toast-text').textContent = text;
  var act = document.getElementById('toast-act'); act.textContent = label || ''; act.hidden = !label; toastFn = fn;
  toastEl.classList.toggle('tn-toast--warn', o.tone === 'warn');
  var old = toastEl.querySelector('.toast-face'); if (old) old.remove();
  if (o.face && !o.face.uid && data) peopleOnTree().forEach(function(p){ if (p.name === o.face.name) o.face.uid = p.uid; });
  if (o.face) toastEl.insertBefore(h('span', {'class':'tn-av toast-face', style:'--av:' + avatarColor(o.face.uid || o.face.name || '?'), 'aria-hidden':'true', text:initials(o.face.name)}), toastEl.firstChild);
  toastEl.hidden = false; clearTimeout(toastT); toastT = setTimeout(hideToast, ms || 10000);
}
function hideToast(){ toastEl.hidden = true; toastFn = null; clearTimeout(toastT); }
document.getElementById('toast-act').addEventListener('click', function(){ var fn = toastFn; hideToast(); if (fn) fn(); });

/* ---------- tracing ---------- */
function ancestors(id){ var out = [], n = byId(id), seen = {}; while (n && n.parent && !seen[n.parent] && byId(n.parent)){ seen[n.parent] = 1; out.push(n.parent); n = byId(n.parent); } return out; }
function descendants(id){ var out = []; (function walk(x){ kidsOf(x).forEach(function(k){ if (out.indexOf(k.id) < 0 && k.id !== id){ out.push(k.id); walk(k.id); } }); })(id); return out; }
function traceInfo(t){
  var on = {}, near = {};
  [t.from, t.to].forEach(function(id){ on[id] = 1; ancestors(id).forEach(function(a){ on[a] = 1; }); });
  var after = descendants(t.to); after.forEach(function(d){ on[d] = 1; });
  var touching = [];
  data.links.forEach(function(l, i){
    if (on[l.from] || on[l.to]){ touching.push(i); if (!on[l.from]) near[l.from] = 1; if (!on[l.to]) near[l.to] = 1; }
  });
  return {on:on, near:near, after:after, touching:touching};
}
function sameTrace(a, b){ return a && b && a.kind === b.kind && a.from === b.from && a.to === b.to && a.i === b.i; }

/* ---------- tree ---------- */
var W = 224, H = 78, GX = 64, GY = 20, P = 28, PT = 28;
function elbow(x1, y1, x2, y2, r){
  if (Math.abs(y2 - y1) < 1) return 'M' + x1 + ',' + y1 + ' H' + x2;
  var mx = (x1 + x2) / 2, sx = x2 > x1 ? 1 : -1, sy = y2 > y1 ? 1 : -1;
  r = Math.min(r || 8, Math.abs(y2 - y1) / 2, Math.abs(mx - x1));
  return 'M' + x1 + ',' + y1 + ' H' + (mx - sx*r) + ' Q' + mx + ',' + y1 + ' ' + mx + ',' + (y1 + sy*r) + ' V' + (y2 - sy*r) + ' Q' + mx + ',' + y2 + ' ' + (mx + sx*r) + ',' + y2 + ' H' + x2;
}
function pillSvg(cls, label, x, y){
  var w = Math.round(label.length * 6.1 + 16);
  return '<g class="pillg ' + cls + '"><rect class="pr" x="' + x + '" y="' + y + '" width="' + w + '" height="20" rx="4"/><text class="pt" x="' + (x + w/2) + '" y="' + (y + 14) + '">' + esc(label) + '</text></g>';
}
function shortD(n){ var ds = rDate(n); if (!ds) return ''; var d = parseD(ds); return d.getDate() + ' ' + MON[d.getMonth()] + (n.approx ? ' ~' : ''); }
function isHidden(id){ var n = byId(id), seen = {}; while (n && n.parent && byId(n.parent) && !seen[n.parent]){ seen[n.parent] = 1; if (collapsed[n.parent]) return true; n = byId(n.parent); } return false; }
function countDesc(id){ var c = 0; (function walk(x, seen){ kidsOf(x).forEach(function(k){ if (!seen[k.id]){ seen[k.id] = 1; c++; walk(k.id, seen); } }); })(id, {}); return c; }
/* ---------- fold to a level: show only the first few levels of a long trail, in one click ---------- */
/* what a folded branch holds, by status: for the small bar on its count and a sentence */
function foldSummary(id){
  var c = {done:0, turning:0, open:0, ended:0}, words = {done:'settled', turning:'turning point', open:'open', ended:'dropped'}, seen = {};
  (function walk(x){ kidsOf(x).forEach(function(k){ if (seen[k.id]) return; seen[k.id] = 1; c[c.hasOwnProperty(k.status) ? k.status : 'open']++; walk(k.id); }); })(id);
  var parts = ['done', 'turning', 'open', 'ended'].filter(function(k){ return c[k]; }).map(function(k){ return {k:k, n:c[k]}; });
  return {parts:parts, text:parts.map(function(p){ return p.n + ' ' + words[p.k] + (p.k === 'turning' && p.n > 1 ? 's' : ''); }).join(', ')};
}
/* every branch whose cards are all settled or dropped: the work that is finished */
function finishedBranches(){
  var out = [];
  data.nodes.forEach(function(n){
    if (!kidsOf(n.id).length) return;
    var done = true, seen = {};
    (function walk(x){ kidsOf(x).forEach(function(k){ if (!done || seen[k.id]) return; seen[k.id] = 1; if (k.status !== 'done' && k.status !== 'ended') done = false; else walk(k.id); }); })(n.id);
    if (done) out.push(n.id);
  });
  return out.filter(function(id){ var p = byId(id).parent; return !(p && out.indexOf(p) >= 0); });   /* the outermost ones */
}
function foldFinished(){
  ev('fold used', {choice:'finished'});
  var ids = finishedBranches();
  ids.forEach(function(id){ collapsed[id] = true; });
  if (selected && isHidden(selected)) selected = null;
  saveCollapsed(); render();
  setFoot(ids.length ? 'Folded ' + ids.length + ' finished ' + (ids.length === 1 ? 'branch' : 'branches') + ': everything in them is settled or dropped.' : 'No finished branches: every branch still has something open.');
}
var BIG_TRAIL = 40, bigOpened = false;
function depthMap(){
  var d = {};
  data.nodes.forEach(function(n){ var k = 0, p = n.parent, seen = {}; while (p && byId(p) && !seen[p]){ seen[p] = 1; k++; p = byId(p).parent; } d[n.id] = k; });
  return d;
}
/* Show `levels` levels (1 = the top cards only); null shows everything. Folded cards open one level at a time. */
function foldTo(levels){
  ev('fold used', levels ? {choice:'levels', levels:levels} : {choice:'all'});
  var d = depthMap(), total = data.nodes.length, shown = 0;
  collapsed = {};
  if (levels) data.nodes.forEach(function(n){ if (d[n.id] >= levels - 1 && kidsOf(n.id).length) collapsed[n.id] = true; });
  data.nodes.forEach(function(n){ if (!levels || d[n.id] <= levels - 1) shown++; });
  if (selected && isHidden(selected)) selected = null;
  saveCollapsed(); render();
  if (view === 'tree' && !isOutline()) fitZoom();
  setFoot(levels ? 'Showing ' + levels + (levels === 1 ? ' level' : ' levels') + ': ' + shown + ' of ' + total + ' cards. A folded card’s + opens it.' : 'Showing every card.');
}
function openFoldMenu(btn){
  if (!treemenu.hidden && treemenu.getAttribute('data-for') === 'fold'){ closeMenu(); return; }
  treemenu.innerHTML = ''; treemenu.setAttribute('data-for', 'fold');
  var d = depthMap(), max = 0, count = {};
  data.nodes.forEach(function(n){ max = Math.max(max, d[n.id]); count[d[n.id]] = (count[d[n.id]] || 0) + 1; });
  treemenu.appendChild(h('p', {'class':'tn-menu__label', text:'Fold to a level'}));
  var upto = 0;
  for (var L = 1; L <= Math.min(max, 4); L++){
    upto += count[L - 1] || 0;
    (function(L, n){
      treemenu.appendChild(h('button', {'class':'mi tn-menu__item foldmi', type:'button', role:'menuitem', on:{click:function(){ closeMenu(); foldTo(L); }}},
        [h('span', {text: L === 1 ? 'Top cards only' : 'Show ' + L + ' levels'}), h('span', {'class':'foldmi__n', text:n + (n === 1 ? ' card' : ' cards')})]));
    })(L, upto);
  }
  treemenu.appendChild(h('button', {'class':'mi tn-menu__item foldmi', type:'button', role:'menuitem', on:{click:function(){ closeMenu(); foldTo(null); }}},
    [h('span', {text:'Show everything'}), h('span', {'class':'foldmi__n', text:data.nodes.length + ' cards'})]));
  var fin = finishedBranches().length;
  if (fin){
    treemenu.appendChild(h('div', {'class':'tn-menu__sep', role:'separator'}));
    treemenu.appendChild(h('button', {'class':'mi tn-menu__item foldmi', type:'button', role:'menuitem', on:{click:function(){ closeMenu(); foldFinished(); }}},
      [h('span', {text:'Fold finished branches'}), h('span', {'class':'foldmi__n', text:String(fin)})]));
  }
  treemenu.hidden = false;
  var r = btn.getBoundingClientRect();
  treemenu.style.top = Math.max(8, r.top + window.scrollY - treemenu.offsetHeight - 8) + 'px';   /* above the zoom bar */
  treemenu.style.left = Math.max(8, Math.min(r.left + window.scrollX + r.width / 2 - treemenu.offsetWidth / 2, window.innerWidth - treemenu.offsetWidth - 8)) + 'px';
  var first = treemenu.querySelector('.mi'); if (first) first.focus();
}
document.getElementById('foldbtn').addEventListener('click', function(e){ e.stopPropagation(); if (!data.nodes.length) return; openFoldMenu(e.currentTarget); });
function toggleBranch(id){ if (collapsed[id]) delete collapsed[id]; else collapsed[id] = true; saveCollapsed(); render(); var t = canvas.querySelector('[data-tog="' + CSS.escape(id) + '"]'); if (t) t.focus({preventScroll:true}); }
function revealPath(id){ var n = byId(id), changed = false, seen = {}; while (n && n.parent && !seen[n.parent]){ seen[n.parent] = 1; if (collapsed[n.parent]){ delete collapsed[n.parent]; changed = true; } n = byId(n.parent); } if (changed) saveCollapsed(); return changed; }
function layout(){
  var pos = {}, leaf = 0, maxD = 0, seen = {};
  function place(n, d){
    if (seen[n.id]) return; seen[n.id] = true;
    maxD = Math.max(maxD, d);
    var ks = collapsed[n.id] ? [] : kidsOf(n.id).filter(function(k){ return !seen[k.id]; });
    if (!ks.length){ pos[n.id] = {d:d, y:leaf++}; return; }
    ks.forEach(function(k){ place(k, d+1); });
    var ys = ks.map(function(k){ return pos[k.id] ? pos[k.id].y : 0; });
    pos[n.id] = {d:d, y:(Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2};
  }
  data.nodes.filter(function(n){ return !n.parent || !byId(n.parent); }).forEach(function(r){ place(r, 0); });
  data.nodes.forEach(function(n){ if (!pos[n.id] && !isHidden(n.id)) place(n, 0); });
  for (var id in pos){ pos[id].x = P + pos[id].d * (W + GX); pos[id].py = PT + pos[id].y * (H + GY); }
  return {pos:pos, w: P*2 + (maxD+1)*W + maxD*GX, h: PT + P + Math.max(leaf,1)*H + Math.max(leaf-1,0)*GY + 30};
}
function renderTree(){
  if (view === 'history'){ renderHistory(); updateChrome(); updateMinimap(); return; }
  renderTreeView(); updateChrome(); updateMinimap();
}
/* ---------- minimap: the whole trail small in a corner, with the part in view; click or drag it to move ---------- */
var minimap = document.getElementById('minimap'), mmCanvas = minimap.querySelector('canvas'), mm = null;
function minimapWanted(){
  if (view !== 'tree' || isOutline() || !lastL || !data.nodes.length || window.innerWidth <= 700) return false;
  return lastL.w * zoom > canvas.clientWidth * 1.1 || lastL.h * zoom > visibleH() * 1.1;
}
function updateMinimap(){
  if (!minimapWanted()){ minimap.hidden = true; mm = null; return; }
  var L = lastL, k = Math.min(200 / L.w, 130 / L.h), mw = Math.max(40, Math.round(L.w * k)), mh = Math.max(30, Math.round(L.h * k)), dpr = Math.min(window.devicePixelRatio || 1, 2);
  minimap.hidden = false;
  if (mmCanvas.width !== mw * dpr || mmCanvas.height !== mh * dpr){ mmCanvas.width = mw * dpr; mmCanvas.height = mh * dpr; mmCanvas.style.width = mw + 'px'; mmCanvas.style.height = mh + 'px'; }
  mm = {k:k, w:mw, h:mh};
  var css = getComputedStyle(document.documentElement), col = function(v){ return css.getPropertyValue(v).trim() || '#999'; };
  var fill = {open:col('--line-strong'), done:col('--mark-settled'), turning:col('--turn'), ended:col('--mark-dropped')};
  var ctx = mmCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, mw, mh);
  data.nodes.forEach(function(n){
    var q = L.pos[n.id]; if (!q) return;
    ctx.globalAlpha = n.id === selected || n.id === data.here ? 1 : .55;
    ctx.fillStyle = n.id === selected || n.id === data.here ? col('--accent') : (fill[n.status] || fill.open);
    ctx.fillRect(q.x * k, q.py * k, Math.max(2, W * k), Math.max(1.5, H * k));
  });
  ctx.globalAlpha = 1;
  /* the part of the trail on screen */
  var ox = L.offX || 0, oy = L.offY || 0;
  var vx = (canvas.scrollLeft - ox) / zoom * k, vy = (canvas.scrollTop - oy) / zoom * k, vw = canvas.clientWidth / zoom * k, vh = visibleH() / zoom * k;
  ctx.fillStyle = col('--accent-soft'); ctx.strokeStyle = col('--accent'); ctx.lineWidth = 1.5;
  ctx.fillRect(vx, vy, vw, vh); ctx.strokeRect(vx + .75, vy + .75, Math.max(0, vw - 1.5), Math.max(0, vh - 1.5));
}
function minimapGo(e){
  if (!mm || !lastL) return;
  var r = mmCanvas.getBoundingClientRect(), x = (e.clientX - r.left) / mm.k, y = (e.clientY - r.top) / mm.k;
  canvas.scrollLeft = Math.max(0, (lastL.offX || 0) + x * zoom - canvas.clientWidth / 2);
  canvas.scrollTop = Math.max(0, (lastL.offY || 0) + y * zoom - visibleH() / 2);
}
var mmDrag = null;
minimap.addEventListener('pointerdown', function(e){ if (e.button !== 0) return; e.preventDefault(); ev('minimap used'); mmDrag = e.pointerId; try { minimap.setPointerCapture(e.pointerId); } catch (x) {} minimapGo(e); });
minimap.addEventListener('pointermove', function(e){ if (mmDrag === e.pointerId) minimapGo(e); });
minimap.addEventListener('pointerup', function(){ mmDrag = null; });
minimap.addEventListener('pointercancel', function(){ mmDrag = null; });
canvas.addEventListener('scroll', function(){ if (!minimap.hidden) updateMinimap(); }, {passive:true});
window.addEventListener('resize', function(){ if (lastL) updateMinimap(); });
/* An empty trail asks the one question that starts it, in the middle of the canvas. The answer becomes the first card. */
function renderEmptyTrail(){
  canvas.innerHTML = '';
  if (!canEdit()){ canvas.appendChild(h('p', {'class':'canvas-empty', text:'This trail is empty.'})); return; }
  var q = h('input', {'class':'tn-input tn-input--lg', type:'text', maxlength:'80', 'aria-label':'The question this trail decides', placeholder:'For example: Which pricing do we launch with?'});
  var form = h('form', {'class':'canvas-empty tn-empty', on:{submit:function(e){
    e.preventDefault();
    var t = q.value.trim(); if (!t){ q.focus(); return; }
    commit(function(){ var n = {id:newId(), parent:null, kind:'question', status:'open', title:t, decision:'', reason:'', outcome:''}; data.nodes.push(n); selected = n.id; });
    setFoot('Started the trail. Add options under it with Tab.');
  }}}, [
    h('h2', {'class':'tn-empty__title', text:'What are you deciding?'}),
    h('p', {'class':'tn-dialog__text', text:'Write the question. Options branch from it.'}),
    q,
    h('div', {'class':'empty-go'}, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'submit', text:'Start the trail'}), h('span', {'class':'hint', text: isTouch() ? '' : 'or press Enter'})]),
    data.id !== 'example' ? h('p', {'class':'empty-example'}, [h('span', {text:'Not sure what a trail looks like? '}), h('button', {'class':'linkbtn tn-link', type:'button', text:'See an example trail', on:{click:openExample}})]) : null,
    h('p', {'class':'tn-empty__foot'}, [h('button', {'class':'linkbtn tn-link', type:'button', id:'addfirst', text:'Start with a blank card', on:{click:function(){ addNode(null, null); }}})]),
    cloud ? h('div', {'class':'empty-ai'}, [h('p', {'class':'hint', text:'Or let your AI write it as you talk:'}),
      h('button', {'class':'welcome-way', type:'button', id:'connectai', on:{click:function(){ showWelcome(true); }}}, [h('span', {'class':'welcome-way__title', text:'Connect your AI'}), h('span', {'class':'welcome-way__text', text:'Claude, ChatGPT, Codex, Cursor and others. About a minute.'})])]) : null  ]);
  canvas.appendChild(h('div', {'class':'empty-wrap'}, [form]));
}
function renderOutline(){
  lastL = null;
  var F = focusInfo(), shared = isShared(), list = h('div', {'class':'outline', role:'list', 'aria-label':'The trail as a list'}), seen = {};
  function row(n, d){
    if (seen[n.id]) return; seen[n.id] = true;
    var st = STATUS[n.status] ? n.status : 'open', kids = kidsOf(n.id), who = shared ? cardOwner(n) : null, nviews = differing(n);
    var cls = 'orow tn-card tn-card--row' + (selected === n.id ? ' is-selected' : '') + (data.here === n.id ? ' is-here' : '') + (st === 'ended' ? ' is-dropped' : '') + (F ? (F.mine[n.id] ? '' : F.keep[n.id] ? ' is-context' : ' is-faded') : '');
    var meta = KINDS[rKind(n)] + (kids.length ? ' · ' + kids.length + ' under it' : '');
    list.appendChild(h('div', {'class':cls, 'data-id':n.id, role:'listitem', tabindex:'0', style:'margin-left:' + Math.min(d, 4) * 16 + 'px', 'aria-label':n.title + ', ' + KINDS[rKind(n)] + ', ' + STATUS[st] + (data.here === n.id ? ', you are here' : '')}, [
      h('div', {'class':'tn-card__title', text:n.title || 'Untitled'}),
      h('div', {'class':'tn-card__row'}, [
        h('span', {'class':'tn-pill tn-pill--sm tn-pill--' + PILL_TN[st], text:PILL[st]}),
        data.here === n.id ? h('span', {'class':'tn-pill tn-pill--sm tn-pill--here', text:'You are here'}) : nviews ? h('span', {'class':'tn-pill tn-pill--sm tn-pill--view', text:viewsLabel(n, nviews)}) : null,
        h('span', {'class':'tn-card__kind', text:meta}),
        n.stickers ? stickerRow(n) : null,
        who ? h('span', {'class':'tn-av tn-av--sm', style:'--av:' + avatarColor(who.uid), title:'Added by ' + (who.me ? 'you' : who.name), 'aria-hidden':'true', text:initials(who.name)}) : null
      ])
    ]));
    if (!collapsed[n.id]) kids.forEach(function(k){ row(k, d + 1); });
  }
  data.nodes.filter(function(n){ return !n.parent || !byId(n.parent); }).forEach(function(r){ row(r, 0); });
  canvas.innerHTML = ''; canvas.appendChild(list);
}
/* ---------- stickers: a person's own feeling about a card (star, trophy, spark, flag) ---------- */
/* node.stickers = { star: { <person>: { name, at, via, agent? } }, ... }. Each person owns their own; counts show only when 2+ agree. */
var STICKERS = {
  star:   {label:'Gold star', means:'Golden: don’t let this go'},
  trophy: {label:'Trophy',    means:'It paid off'},
  spark:  {label:'Spark',     means:'This excites me'},
  flag:   {label:'Flag',      means:'Careful'}
};
var STICKER_ORDER = ['star', 'trophy', 'spark', 'flag'], lastStuck = null;
/* Each sticker is drawn three times: a soft shadow, a white die-cut edge, then the art with its outline. */
function stickerSymbol(id, sil, art, extra){
  var ink = 'stroke:var(--ink);stroke-width:3.6;stroke-linejoin:round;stroke-linecap:round';
  return '<symbol id="stk-' + id + '" viewBox="-6 -6 132 132">' +
    '<g transform="translate(3.5,5)" style="fill:var(--sticker-shadow);stroke:var(--sticker-shadow);stroke-width:15;stroke-linejoin:round;stroke-linecap:round">' + sil + '</g>' +
    '<g style="fill:#fff;stroke:#fff;stroke-width:15;stroke-linejoin:round;stroke-linecap:round">' + sil + '</g>' +
    '<g style="' + ink + '">' + art + '</g>' + (extra || '') + '</symbol>';
}
function stickerSprite(){
  var star = 'M60.0,16.0 L72.3,45.0 L103.7,47.8 L80.0,68.5 L87.0,99.2 L60.0,83.0 L33.0,99.2 L40.0,68.5 L16.3,47.8 L47.7,45.0 Z';
  var cup = 'M34 20 H86 V42 C86 61 74 71 60 71 C46 71 34 61 34 42 Z', hl = 'M34 27 H22 C13 27 12 53 34 55 V48 C21 46 20 34 24 33 H34 Z', hr = 'M86 27 H98 C107 27 108 53 86 55 V48 C99 46 100 34 96 33 H86 Z';
  var bolt = 'M68 10 L28 66 H55 L46 110 L92 48 H63 Z', cloth = 'M40 22 C54 13 66 31 80 24 C86 21 90 19 95 19 V58 C83 63 72 50 60 57 C51 62 45 62 40 60 Z';
  var shine = 'fill:none;stroke:#fff;stroke-width:5;stroke-linecap:round;opacity:.85';
  return '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">' +
    stickerSymbol('star', '<path d="' + star + '"/>', '<path d="' + star + '" style="fill:var(--sticker-gold)"/>',
      '<path d="M48 44 Q52 33 58 30" style="' + shine + '"/><circle cx="45" cy="52" r="2.6" style="fill:#fff;opacity:.85"/>') +
    stickerSymbol('trophy', '<path d="' + cup + '"/><path d="' + hl + '"/><path d="' + hr + '"/><rect x="53" y="70" width="14" height="16" rx="2"/><rect x="38" y="85" width="44" height="17" rx="5"/>',
      '<path d="' + hl + '" style="fill:var(--sticker-gold)"/><path d="' + hr + '" style="fill:var(--sticker-gold)"/><rect x="53" y="70" width="14" height="16" rx="2" style="fill:var(--sticker-gold-deep)"/><rect x="38" y="85" width="44" height="17" rx="5" style="fill:var(--accent)"/><path d="' + cup + '" style="fill:var(--sticker-gold)"/>',
      '<path d="M44 28 V44 Q45 54 51 60" style="' + shine + '"/><path d="M60 31 l3 6.5 7 .8 -5.2 4.8 1.4 7 -6.2-3.6 -6.2 3.6 1.4-7 -5.2-4.8 7-.8z" style="fill:#fff;opacity:.9"/>') +
    stickerSymbol('spark', '<path d="' + bolt + '"/>', '<path d="' + bolt + '" style="fill:var(--sticker-spark)"/>',
      '<path d="M58 24 L42 48" style="' + shine + '"/>') +
    stickerSymbol('flag', '<rect x="28" y="14" width="10" height="94" rx="5"/><path d="' + cloth + '"/>',
      '<rect x="28" y="14" width="10" height="94" rx="5" style="fill:var(--sticker-pole)"/><path d="' + cloth + '" style="fill:var(--sticker-flag)"/><circle cx="33" cy="14" r="6" style="fill:var(--sticker-gold)"/>',
      '<path d="M50 28 C56 26 61 30 66 31" style="' + shine + '"/>') + '</svg>';
}
function stickerRow(n){
  var span = h('span', {'class':'stkrow'});
  stickersOn(n).forEach(function(s){ span.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 34 34" role="img" aria-label="' + esc(STICKERS[s.kind].label + ': ' + stickerNames(s)) + '"><use href="#stk-' + s.kind + '" width="34" height="34"/></svg>' + (s.people.length > 1 ? '<b>' + s.people.length + '</b>' : '')); });
  return span;
}
function stickerMe(){ return cloud ? cloud.id : 'me'; }
/* who stuck each kind on a card: [{kind, people:[{key, name, mine}]}], in the set order */
function stickersOn(n){
  var out = [], st = n.stickers || {};
  STICKER_ORDER.forEach(function(k){
    var who = st[k] || {}, people = Object.keys(who).map(function(key){ return {key:key, name:(who[key] && who[key].name) || 'Someone', mine:key === stickerMe()}; });
    if (people.length) out.push({kind:k, people:people});
  });
  return out;
}
function stickerNames(x){ return x.people.map(function(p){ return p.mine ? 'you' : p.name; }).join(', '); }
function toggleSticker(n, kind){
  if (!canEdit() || !STICKERS[kind]) return;
  var me = stickerMe(), mine = n.stickers && n.stickers[kind] && n.stickers[kind][me];
  commit(function(){
    var st = n.stickers = n.stickers || {}, set = st[kind] = st[kind] || {};
    if (mine) delete set[me];
    else { set[me] = {name: cloud ? cloud.name : 'You', at: Date.now(), via: 'hand'}; lastStuck = {id: n.id, kind: kind, at: Date.now()}; }
    if (!Object.keys(set).length) delete st[kind];
    if (!Object.keys(st).length) delete n.stickers;
  });
  ev(mine ? 'sticker removed' : 'sticker added', {kind:kind});
  setFoot(mine ? 'Took off your ' + STICKERS[kind].label.toLowerCase() + '.' : 'Stuck a ' + STICKERS[kind].label.toLowerCase() + ' on “' + n.title + '”.');
}
/* on a card in the tree: tilted on the top right corner, one per kind; a count only when 2+ people agree */
function stickersSvg(n){
  var on = stickersOn(n), out = '', x = W - 16;
  on.forEach(function(s, i){
    var fresh = lastStuck && lastStuck.id === n.id && lastStuck.kind === s.kind && Date.now() - lastStuck.at < 900;
    var cx = x - i * 26, cy = -20, sz = 36;
    out += '<g class="stk' + (fresh ? ' stk-pop' : '') + '" transform="rotate(' + (i % 2 ? -7 : 8) + ' ' + (cx + sz / 2) + ' ' + (cy + sz / 2) + ')"><title>' + esc(STICKERS[s.kind].label + ': ' + stickerNames(s)) + '</title>' +
      '<use href="#stk-' + s.kind + '" x="' + cx + '" y="' + cy + '" width="' + sz + '" height="' + sz + '"/>' +
      (s.people.length > 1 ? '<circle class="stk-n" cx="' + (cx + sz - 2) + '" cy="' + (cy + 6) + '" r="8"/><text class="stk-nt" x="' + (cx + sz - 2) + '" y="' + (cy + 9.5) + '" text-anchor="middle">' + s.people.length + '</text>' : '') + '</g>';
  });
  return out;
}
/* in the card panel: the four, each a toggle for your own; names and counts when others have stuck it too */
function stickersBox(n){
  var on = {}; stickersOn(n).forEach(function(s){ on[s.kind] = s; });
  if (!canEdit() && !Object.keys(on).length) return null;
  var row = h('div', {'class':'stkbtns', role:'group', 'aria-label':'Stickers'});
  STICKER_ORDER.forEach(function(k){
    var s = on[k], mine = !!(s && s.people.some(function(p){ return p.mine; })), count = s ? s.people.length : 0;
    if (!canEdit() && !s) return;
    var tip = STICKERS[k].means + (s ? '. Stuck by ' + stickerNames(s) : '');
    var b = h('button', {'class':'stkbtn', type:'button', 'aria-pressed':String(mine), title:tip, 'aria-label':STICKERS[k].label + (count ? ', ' + count + (count === 1 ? ' person' : ' people') : '') + (mine ? ', yours' : ''),
      on:{click:function(){ toggleSticker(n, k); }}});
    b.innerHTML = '<svg viewBox="0 0 34 34" aria-hidden="true"><use href="#stk-' + k + '" x="0" y="0" width="34" height="34"/></svg>';
    if (count > 1) b.appendChild(h('span', {'class':'stkbtn__n', text:String(count)}));
    if (!canEdit()) b.disabled = true;
    /* just the sticker; what it means shows underneath while it is pointed at or focused */
    var say = function(){ hint.textContent = STICKERS[k].label + ': ' + STICKERS[k].means.charAt(0).toLowerCase() + STICKERS[k].means.slice(1) + (s ? '. Stuck by ' + stickerNames(s) + '.' : '.'); };
    b.addEventListener('mouseenter', say); b.addEventListener('focus', say);
    b.addEventListener('mouseleave', rest); b.addEventListener('blur', rest);
    row.appendChild(b);
  });
  var idle = canEdit() ? 'Add how you feel about this idea.' : '', hint = h('p', {'class':'stkhint', text:idle});
  function rest(){ hint.textContent = idle; }
  return h('div', {'class':'stickers tn-section'}, [h('div', {'class':'tn-section__head'}, [h('h3', {'class':'tn-section__label', text:'Stickers'})]), row, hint]);
}
function renderTreeView(){
  if (!data.nodes.length){ lastL = null; document.getElementById('xall').hidden = true; renderEmptyTrail(); return; }
  if (isOutline()) return renderOutline();
  var L = layout(), p = L.pos, s = [];
  lastL = L;
  if (trace && (!byId(trace.from) || !byId(trace.to))) trace = null;
  var T = trace ? traceInfo(trace) : null, F = focusInfo(), shared = isShared();
  s.push('<svg xmlns="http://www.w3.org/2000/svg" class="' + (T ? 'tracing' : '') + '" width="' + Math.round(L.w * zoom) + '" height="' + Math.round(L.h * zoom) + '" viewBox="0 0 ' + L.w + ' ' + L.h + '" role="group" aria-label="Trail">');
  s.push('<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--accent)"/></marker></defs>');
  data.nodes.forEach(function(n){
    if (!n.parent || !p[n.parent] || !p[n.id]) return;
    var a = p[n.parent], b = p[n.id];
    var dd = elbow(a.x + W, a.py + H/2, b.x, b.py + H/2, 10);
    var ec = 'edgeg' + (F && !F.keep[n.id] ? ' dim' : '') + (T && T.on[n.parent] && T.on[n.id] ? ' on' : '') + (trace && trace.kind === 'tree' && trace.to === n.id ? ' cur' : '');
    s.push('<g class="' + ec + '" data-edge="tree" data-from="' + esc(n.parent) + '" data-to="' + esc(n.id) + '" tabindex="0" role="button" aria-label="' + esc('Trace the line from ' + byId(n.parent).title + ' to ' + n.title) + '"><path class="edge" d="' + dd + '"/><path class="hit" d="' + dd + '"/></g>');
  });
  data.links.forEach(function(l, li){
    var a = p[l.from], b = p[l.to]; if (!a || !b) return;
    var d;
    if (b.x > a.x + W) d = elbow(a.x + W, a.py + H*0.72, b.x, b.py + H*0.28, 8);
    else if (a.x > b.x + W) d = elbow(a.x, a.py + H*0.72, b.x + W, b.py + H*0.28, 8);
    else { var ox = Math.max(a.x, b.x) + W + 26, ya = a.py + H*0.72, yb = b.py + H*0.28, sy = yb > ya ? 1 : -1, rr = Math.min(8, Math.abs(yb - ya) / 2); d = 'M'+(a.x+W)+','+ya+' H'+(ox-rr)+' Q'+ox+','+ya+' '+ox+','+(ya+sy*rr)+' V'+(yb-sy*rr)+' Q'+ox+','+yb+' '+(ox-rr)+','+yb+' H'+(b.x+W); }
    var lc = 'edgeg' + (F && !(F.mine[l.from] || F.mine[l.to]) ? ' dim' : '') + (T && T.touching.indexOf(li) >= 0 ? ' on' : '') + (trace && trace.kind === 'link' && trace.i === li ? ' cur' : '');
    s.push('<g class="' + lc + '" data-edge="link" data-i="' + li + '" data-from="' + esc(l.from) + '" data-to="' + esc(l.to) + '" tabindex="0" role="button" aria-label="' + esc('Trace the connection from ' + (byId(l.from) || {}).title + ' to ' + (byId(l.to) || {}).title) + '"><path class="xlink" d="' + d + '" marker-end="url(#arr)"/><path class="hit" d="' + d + '"/></g>');
  });
  data.nodes.forEach(function(n){
    var q = p[n.id]; if (!q) return;
    var st = STATUS[n.status] ? n.status : 'open';
    var cls = 'node s-' + st + (F ? (F.mine[n.id] ? '' : F.keep[n.id] ? ' context' : ' faded') : '') + (data.here === n.id ? ' is-here' : '') + (selected === n.id && !T ? ' is-sel' : '') + (T && T.on[n.id] ? ' on' : '') + (T && T.near[n.id] ? ' near' : '');
    var tx = 14, lines = wrap(n.title, 30, 2), ty = lines.length > 1 ? 20 : 24;
    s.push('<g class="' + cls + '" data-id="' + esc(n.id) + '" transform="translate(' + q.x + ',' + q.py + ')" tabindex="0" role="button" aria-pressed="' + (selected === n.id) + '" aria-label="' + esc(n.title + ', ' + KINDS[rKind(n)] + ', ' + STATUS[st] + (data.here === n.id ? ', you are here' : '')) + '">');
    s.push('<rect class="box" width="' + W + '" height="' + H + '" rx="8"/>');
    s.push('<text class="lbl" x="' + tx + '" y="' + ty + '">');
    lines.forEach(function(t, i){ s.push('<tspan x="' + tx + '" dy="' + (i ? 16 : 0) + '">' + esc(t) + '</tspan>'); });
    s.push('</text>');
    var px = tx, py = H - 30;
    s.push(pillSvg('p-' + st, PILL[st], px, py)); px += Math.round(PILL[st].length * 6.1 + 16) + 6;
    var nviews = differing(n); if (nviews && data.here !== n.id){ var vl = viewsLabel(n, nviews); s.push(pillSvg('p-views', vl, px, py)); px += Math.round(vl.length * 6.1 + 16) + 6; }
    var who = shared ? cardOwner(n) : null, rx = W - tx;
    if (who){ s.push(avatarSvg(who, rx - 9, py + 10)); rx -= 24; }
    if (data.here === n.id) s.push(pillSvg('p-here', 'You are here', px, py));
    else s.push('<text class="dt" x="' + rx + '" y="' + (py + 14) + '" text-anchor="end">' + esc(ownDate(n) ? shortD(n) : KINDS[rKind(n)]) + '</text>');
    if (n.stickers) s.push(stickersSvg(n));
    s.push('</g>');
    var nk = kidsOf(n.id).length;
    if (nk){
      var isC = !!collapsed[n.id], hid = isC ? countDesc(n.id) : 0, fs = isC ? foldSummary(n.id) : null;
      var lab = isC ? 'Expand branch: ' + n.title + ', ' + hid + ' hidden: ' + fs.text : 'Collapse branch: ' + n.title;
      s.push('<g class="tog' + (isC ? ' col' : ' exp') + '" data-tog="' + esc(n.id) + '" transform="translate(' + (q.x + W) + ',' + (q.py + H/2) + ')" tabindex="0" role="button" aria-expanded="' + (!isC) + '" aria-label="' + esc(lab) + '">');
      if (isC){
        var tw = 20 + String(hid).length * 8, bx = 2, bw = tw - 4, at = bx;
        s.push('<title>' + esc(hid + ' folded: ' + fs.text) + '</title><rect class="tbg" x="-4" y="-11" width="' + (tw + 8) + '" height="22" rx="11"/><text class="tt" x="' + (tw/2 + 0) + '" y="4.5">+' + hid + '</text>');
        /* what is inside, as a small bar under the count: settled, turning points, open, dropped */
        fs.parts.forEach(function(p){ var w = Math.max(2, Math.round(bw * p.n / hid)); if (at + w > bx + bw) w = bx + bw - at; if (w > 0) s.push('<rect class="fb fb-' + p.k + '" x="' + at + '" y="15" width="' + w + '" height="3.5" rx="1.75"/>'); at += w; });
      }
      else s.push('<circle class="tbg" r="10"/><path class="tt" d="M-4.5,0 H4.5"/>');
      s.push('</g>');
    }
  });
  s.push('</svg>');
  /* room on every side (a share of the canvas), so any card can be scrolled or dragged to the middle,
     even one under the floating panel; a trail smaller than the canvas still starts centred */
  var EX = roomX(), EY = roomY();
  var offX = Math.max(EX, Math.floor((canvas.clientWidth - L.w * zoom) / 2)), offY = Math.max(EY, Math.floor((visibleH() - L.h * zoom) / 2));
  L.offX = offX; L.offY = offY;
  canvas.innerHTML = '<div class="t-inner" style="width:' + Math.round(L.w * zoom) + 'px;height:' + Math.round(L.h * zoom) + 'px;margin:' + offY + 'px ' + EX + 'px ' + EY + 'px ' + offX + 'px">' + s.join('') + '</div>';
  document.getElementById('zlabel').textContent = Math.round(zoom * 100) + '%';
  document.getElementById('xall').hidden = !Object.keys(collapsed).length;
  if (firstRender && !(selected && p[selected])){ firstRender = false; homeScroll(); }
  if (firstRender && selected && p[selected]){
    firstRender = false;
    var t = p[selected];
    canvas.scrollLeft = Math.max(0, offX + (t.x + W / 2) * zoom - canvas.clientWidth / 2);
    canvas.scrollTop = Math.max(0, offY + (t.py + H / 2) * zoom - canvas.clientHeight / 2);
  }
}
function edgeOf(el){ return {kind:el.getAttribute('data-edge'), from:el.getAttribute('data-from'), to:el.getAttribute('data-to'), i:el.hasAttribute('data-i') ? +el.getAttribute('data-i') : null}; }
function startTrace(t, keepFocus){
  panelHidden = false; applyFsPanel();
  trace = sameTrace(trace, t) ? null : t; mode = 'view'; panelMsg = ''; render();
  if (keepFocus){
    var sel = t.kind === 'link' ? '[data-edge="link"][data-i="' + t.i + '"]' : '[data-edge="tree"][data-to="' + CSS.escape(t.to) + '"]';
    var g = canvas.querySelector(sel); if (g) g.focus();
  } else if (window.matchMedia('(max-width:960px)').matches && trace) panel.scrollIntoView({block:'start'});
}
canvas.addEventListener('click', function(e){
  if (inline || justDragged) return;
  if (view === 'history'){ var hd = e.target.closest && e.target.closest('.h-dot'); if (hd) historyGo(+hd.getAttribute('data-i')); return; }
  var tg = e.target.closest && e.target.closest('[data-tog]');
  if (tg){ toggleBranch(tg.getAttribute('data-tog')); return; }
  var t = e.target.closest && e.target.closest('[data-edge]');
  if (t){ startTrace(edgeOf(t)); return; }
  var g = e.target.closest && e.target.closest('[data-id]');
  if (!g){ if ((selected || trace) && !(panelPinned && !narrow())) clearSelection(); return; }   /* pinned: a click on the map leaves the panel open; × or Esc closes it */
  select(g.getAttribute('data-id'));
});
canvas.addEventListener('dblclick', function(e){
  if (view !== 'tree' || inline) return;
  var g = e.target.closest && e.target.closest('[data-id]'); if (!g) return;
  e.preventDefault(); var id = g.getAttribute('data-id');
  if (selected !== id) select(id, true);
  startInline(id, false);
});
canvas.addEventListener('keydown', function(e){
  if (inline) return;
  if (view === 'history'){
    var hk = e.target.closest && e.target.closest('.h-dot');
    if (hk && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); historyGo(+hk.getAttribute('data-i')); }
    return;
  }
  if (e.target === canvas || canvas.contains(e.target)){
    if (e.key === '+' || e.key === '='){ e.preventDefault(); setZoom(zoom + 0.1); return; }
    if (e.key === '-' || e.key === '_'){ e.preventDefault(); setZoom(zoom - 0.1); return; }
  }
  if (e.key !== 'Enter' && e.key !== ' ') return;
  var tg = e.target.closest && e.target.closest('[data-tog]');
  if (tg){ e.preventDefault(); toggleBranch(tg.getAttribute('data-tog')); return; }
  var t = e.target.closest && e.target.closest('[data-edge]');
  if (t){ e.preventDefault(); startTrace(edgeOf(t), true); return; }
  var g = e.target.closest && e.target.closest('[data-id]'); if (!g) return;
  var gid = g.getAttribute('data-id');
  if (e.key === 'Enter' && gid === selected && mode === 'view') return;   /* already selected: the document handler adds a sibling */
  e.preventDefault(); select(gid, true);
});
function clearSelection(){
  selected = null; trace = null; mode = 'view'; panelMsg = '';
  if (fs){ panelHidden = true; applyFsPanel(); }
  render();
}
document.addEventListener('keydown', function(e){
  if (e.key !== 'Escape') return;
  if (inline) return;
  if (mode !== 'view'){ mode = 'view'; panelMsg = ''; render(); return; }
  if (selected || trace){ var had = document.activeElement; clearSelection(); if (had && canvas.contains(had)) canvas.focus({preventScroll:true}); return; }
  if (fs && !document.fullscreenElement) setFs(false);
});

/* ---------- first-run tips ---------- */
/* One tip at a time, shown only while it applies, and retired for good once the person uses
   the feature or dismisses it. Seen tips live in localStorage (a per-browser preference). */
/* Checked at use time: a phone, or a browser that switches to touch, gets touch wording. */
function isTouch(){ return window.matchMedia('(pointer: coarse)').matches; }
var tipsSeen = (function(){ try { return JSON.parse(localStorage.getItem('dtree-tips') || '{}') || {}; } catch (e) { return {}; } })();
function saveTips(){ try { localStorage.setItem('dtree-tips', JSON.stringify(tipsSeen)); } catch (e) {} }
function tipDone(k){ if (tipsSeen[k]) return; tipsSeen[k] = true; saveTips(); updateTip(); }
var TIPS = [
  {id:'create', when:function(){ return data.nodes.length < 5 && selected && byId(selected); },
   html:'<kbd class="tn-kbd">Tab</kbd> adds a card under the selected one. <kbd class="tn-kbd">Enter</kbd> adds one beside it. Type the title straight onto the card.',
   touch:'<b>Add under</b> puts a new card under the selected one. <b>Add next to</b> puts one beside it. Type the title straight onto the card.'},
  {id:'kind', when:function(){ return data.nodes.length >= 3 && data.nodes.every(function(n){ return n.kind === 'idea'; }); },
   html:'Everything starts as an <b>Idea</b>. Select a card and press <kbd class="tn-kbd">1</kbd> to <kbd class="tn-kbd">6</kbd> to make it a decision, question, finding, event or task.',
   touch:'Everything starts as an <b>Idea</b>. Use <b>Edit</b> on a card to make it a decision, question, finding, event or task.'},
  {id:'status', when:function(){ return data.nodes.length >= 6 && data.nodes.every(function(n){ return (n.status || 'open') === 'open'; }); },
   html:'Press <kbd class="tn-kbd">S</kbd> to mark a card settled, a turning point or dropped. Dropped ideas stay on the trail: that is the record of how your thinking changed.',
   touch:'Use <b>Edit</b> to mark a card settled, a turning point or dropped. Dropped ideas stay on the trail: that is the record of how your thinking changed.'},
  {id:'link', when:function(){ return data.nodes.length >= 6 && !data.links.length; },
   html:'Two cards related across branches? Select one and choose <b>Connect</b> in the panel. The dashed line keeps the connection without moving anything.'}
];
function updateTip(){
  var el = document.getElementById('tip'); if (!el || !data) return;
  var t = null;
  if (view === 'tree' && mode === 'view' && data.id !== 'example') TIPS.forEach(function(x){ if (!t && !tipsSeen[x.id] && x.when()) t = x; });
  if (!t){ el.hidden = true; el.removeAttribute('data-tip'); return; }
  if (el.getAttribute('data-tip') !== t.id){ document.getElementById('tip-text').innerHTML = isTouch() && t.touch ? t.touch : t.html; el.setAttribute('data-tip', t.id); }
  el.hidden = false;
}
document.getElementById('tip-x').addEventListener('click', function(){ var id = document.getElementById('tip').getAttribute('data-tip'); if (id){ ev('tip closed', {tip:id}); tipDone(id); } });
document.getElementById('tipsreset').addEventListener('click', function(){ tipsSeen = {}; saveTips(); updateTip(); setFoot('Tips will show again when they apply.'); });

/* ---------- keyboard-first creation ---------- */
function isTyping(t){ var tag = t && t.tagName; return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable); }
document.addEventListener('keydown', function(e){
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
  var k = String(e.key).toLowerCase();
  if (k !== 'z' && k !== 'y') return;
  if (isTyping(e.target) && e.target.type !== 'color') return;   /* text fields keep their own undo */
  e.preventDefault(); undo(k === 'y' || e.shiftKey);
});
document.getElementById('undobtn').addEventListener('click', function(){ undo(false); });
document.getElementById('redobtn').addEventListener('click', function(){ undo(true); });
document.addEventListener('keydown', function(e){
  if (!data || view !== 'tree' || inline || mode !== 'view') return;
  var t = e.target;
  if (isTyping(t) || !(t === document.body || t === canvas || canvas.contains(t))) return;
  if (e.altKey && !e.ctrlKey && !e.metaKey && /^Arrow/.test(e.key)){ moveKey(e); return; }
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (treeKey(e)) return;
  if (e.key === 'Tab' && !e.shiftKey){
    if (!selected || !byId(selected)) return;
    e.preventDefault(); addNode(selected, null);
  } else if (e.key === 'Enter' && !e.shiftKey){
    if (t.closest && t.closest('[data-tog],[data-edge]')) return;
    var g = t.closest && t.closest('[data-id]');
    if (g && g.getAttribute('data-id') !== selected) return;
    if (!data.nodes.length){ e.preventDefault(); addNode(null, null); return; }
    var n = selected && byId(selected); if (!n) return;
    e.preventDefault(); addNode(n.parent, n.id);
  }
});
/* Tree-view keys beyond creation. Returns true when it handled the key. */
var KIND_KEYS = ['idea', 'decision', 'question', 'finding', 'event', 'task'];
var STATUS_CYCLE = ['open', 'done', 'turning', 'ended'];
function treeKey(e){
  var t = e.target;
  if (t.closest && t.closest('[data-tog],[data-edge]') && !/^Arrow/.test(e.key)) return false;   /* toggles and lines keep Enter/Space */
  var k = e.key, n = selected && byId(selected);
  if (/^Arrow(Up|Down|Left|Right)$/.test(k)){
    if (!lastL) return false;
    e.preventDefault();
    if (!n || !lastL.pos[n.id]){ var start = (data.here && lastL.pos[data.here]) ? data.here : firstVisible(); if (start) select(start, true); return true; }
    var to = neighbour(n, k);
    if (to) select(to, true);
    return true;
  }
  if (!n || e.shiftKey && k !== 'S') return false;
  if (!canEdit()) return false;
  if (k === 'Delete' || k === 'Backspace'){ e.preventDefault(); deleteBranch(n.id, true); return true; }
  if (k === 'F2'){ e.preventDefault(); startInline(n.id, false); return true; }
  if (/^[1-6]$/.test(k)){
    e.preventDefault();
    var kind = KIND_KEYS[+k - 1];
    if (kind !== 'idea') tipsSeen.kind = true, saveTips();
    if (n.kind !== kind){ commit(function(){ n.kind = kind; }); ev('kind set', {kind:kind, how:'key'}); focusSelected(); }
    setFoot('Kind: ' + KINDS[kind] + '. Keys 1 to 6 change it.');
    return true;
  }
  if (k === 's' || k === 'S'){
    e.preventDefault();
    var cur = STATUS_CYCLE.indexOf(STATUS[n.status] ? n.status : 'open'), nx = STATUS_CYCLE[(cur + (e.shiftKey ? STATUS_CYCLE.length - 1 : 1)) % STATUS_CYCLE.length];
    if (nx !== 'open') tipsSeen.status = true, saveTips();
    commit(function(){ n.status = nx; }); ev('status set', {status:nx, how:'key'}); focusSelected();
    setFoot('Status: ' + STATUS[nx] + '. S moves on, Shift+S goes back.');
    return true;
  }
  return false;
}
function focusSelected(){ var g = selected && canvas.querySelector('[data-id="' + CSS.escape(selected) + '"]'); if (g) g.focus({preventScroll:true}); }
function firstVisible(){ var best = null; for (var id in lastL.pos){ var q = lastL.pos[id]; if (!best || q.d < lastL.pos[best].d || (q.d === lastL.pos[best].d && q.py < lastL.pos[best].py)) best = id; } return best; }
function neighbour(n, k){
  var P = lastL.pos, me = P[n.id];
  if (k === 'ArrowLeft') return n.parent && P[n.parent] ? n.parent : null;
  if (k === 'ArrowRight'){
    if (collapsed[n.id] && kidsOf(n.id).length){ toggleBranch(n.id); focusSelected(); }
    var ks = kidsOf(n.id).filter(function(c){ return P[c.id]; }).sort(function(a, b){ return P[a.id].py - P[b.id].py; });
    return ks.length ? ks[0].id : null;
  }
  var down = k === 'ArrowDown', best = null, bestScore = Infinity;
  for (var id in P){
    if (id === n.id) continue;
    var q = P[id], dy = q.py - me.py;
    if (down ? dy <= 0 : dy >= 0) continue;
    var score = Math.abs(q.d - me.d) * 100000 + Math.abs(dy);
    if (score < bestScore){ bestScore = score; best = id; }
  }
  return best;
}
/* Removes a node and everything below it. Undo brings it all back. */
function deleteBranch(id, fromKey){
  if (!canEdit()){ readOnlyNote(); return; }
  var n = byId(id); if (!n) return;
  var gone = [id].concat(descendants(id)), set = {};
  gone.forEach(function(x){ set[x] = 1; });
  var sibs = kidsOf(n.parent).filter(function(x){ return !set[x.id]; }), i = data.nodes.indexOf(n), next = null;
  sibs.forEach(function(x){ if (data.nodes.indexOf(x) < i) next = x.id; });
  if (!next && sibs.length) next = sibs[0].id;
  commit(function(){
    data.nodes = data.nodes.filter(function(x){ return !set[x.id]; });
    data.nodes.forEach(function(x){ if (x.replacedBy && set[x.replacedBy]) delete x.replacedBy; });
    data.links = data.links.filter(function(l){ return !set[l.from] && !set[l.to]; });
    if (data.here && set[data.here]) data.here = null;
    gone.forEach(function(x){ delete collapsed[x]; });
    selected = next || n.parent || null;
  });
  saveCollapsed();
  if (fromKey){ if (selected) select(selected, true); else canvas.focus({preventScroll:true}); }
  setFoot('Deleted “' + n.title + '”' + (gone.length > 1 ? ' and ' + (gone.length - 1) + ' below it' : '') + '. Ctrl or ⌘ + Z brings it back.');
}
/* ---------- moving nodes ---------- */
/* Moves a node (with its branch) relative to another: 'child' makes it the last child of ref,
   'before'/'after' make it ref's sibling. Sibling order is the order in data.nodes. */
function moveNode(id, how, refId, fromKey){
  if (!canEdit()){ readOnlyNote(); return false; }
  var n = byId(id), ref = byId(refId); if (!n || !ref || id === refId) return false;
  var banned = {}; banned[id] = 1; descendants(id).forEach(function(d){ banned[d] = 1; });
  if (banned[refId]) return false;
  function sig(){ return data.nodes.map(function(x){ return x.id + '<' + x.parent; }).join('|'); }
  var before = sig(), oldParent = n.parent || null, newParent = how === 'child' ? refId : (ref.parent || null);
  data.nodes.splice(data.nodes.indexOf(n), 1);
  n.parent = newParent;
  var idx;
  if (how === 'before') idx = data.nodes.indexOf(ref);
  else if (how === 'after') idx = data.nodes.indexOf(ref) + 1;
  else { var ks = kidsOf(refId); idx = ks.length ? data.nodes.indexOf(ks[ks.length - 1]) + 1 : data.nodes.indexOf(ref) + 1; }
  data.nodes.splice(idx, 0, n);
  if (sig() === before) return false;
  ev('card moved', {how: fromKey ? 'keys' : 'drag'});
  if (newParent && collapsed[newParent]){ delete collapsed[newParent]; saveCollapsed(); }
  commit(function(){ selected = id; trace = null; });
  select(id, true);
  var np = newParent && byId(newParent);
  var where = how === 'child' ? 'under “' + ref.title + '”'
    : newParent !== oldParent ? (np ? 'under “' + np.title + '”, after “' + ref.title + '”' : 'to the top level')
    : (how === 'before' ? 'above “' : 'below “') + ref.title + '”';
  setFoot('Moved “' + n.title + '” ' + where + '. Ctrl or ⌘ + Z undoes it.');
  return true;
}
function moveKey(e){
  var n = selected && byId(selected); if (!n) return;
  e.preventDefault();
  var sibs = kidsOf(n.parent), i = sibs.indexOf(n), prev = sibs[i - 1], next = sibs[i + 1], par = n.parent && byId(n.parent);
  var ok = false;
  if (e.key === 'ArrowUp' && prev) ok = moveNode(n.id, 'before', prev.id, true);
  else if (e.key === 'ArrowDown' && next) ok = moveNode(n.id, 'after', next.id, true);
  else if (e.key === 'ArrowLeft' && par) ok = moveNode(n.id, 'after', par.id, true);
  else if (e.key === 'ArrowRight' && prev) ok = moveNode(n.id, 'child', prev.id, true);
  if (!ok) setFoot({ArrowUp:'Already first among its siblings.', ArrowDown:'Already last among its siblings.', ArrowLeft:'Already at the top level.', ArrowRight:'Nothing above it to move into.'}[e.key]);
}

/* Pointer drag on the Tree view. A press that travels more than a few pixels becomes a drag;
   the drop target is found from the layout, not the DOM, so zoom and scroll are simple. */
var drag = null, justDragged = false;
function contentPoint(e){
  var r = canvas.getBoundingClientRect();
  var ox = lastL ? lastL.offX || 0 : 0, oy = lastL ? lastL.offY || 0 : 0;
  return {x:(e.clientX - r.left - canvas.clientLeft + canvas.scrollLeft - ox) / zoom, y:(e.clientY - r.top - canvas.clientTop + canvas.scrollTop - oy) / zoom};
}
function dropAt(pt){
  if (!lastL) return null;
  for (var id in lastL.pos){
    var q = lastL.pos[id];
    if (pt.x < q.x || pt.x > q.x + W || pt.y < q.py - GY / 2 || pt.y > q.py + H + GY / 2) continue;
    if (drag.banned[id]) return {banned:true};
    var rel = (pt.y - q.py) / H;
    return {id:id, how: rel < 0.25 ? 'before' : rel > 0.75 ? 'after' : 'child'};
  }
  return null;
}
function showHint(t){
  var host = canvas.querySelector('.t-inner'), el = drag.hint;
  if (!t || t.banned || !host){ if (el) el.style.display = 'none'; drag.ghost.lastChild.textContent = t && t.banned ? 'Can’t go inside its own branch' : ''; return; }
  if (!el || el.parentNode !== host){ el = drag.hint = h('div', {'class':'drop-hint'}); host.appendChild(el); }
  var q = lastL.pos[t.id];
  el.style.display = 'block';
  el.className = 'drop-hint ' + (t.how === 'child' ? 'child' : 'line');
  el.style.left = Math.round(q.x * zoom) + 'px'; el.style.width = Math.round(W * zoom) + 'px';
  if (t.how === 'child'){ el.style.top = Math.round(q.py * zoom - 3) + 'px'; el.style.height = Math.round(H * zoom + 6) + 'px'; }
  else { el.style.top = Math.round((t.how === 'before' ? q.py - GY / 2 : q.py + H + GY / 2) * zoom - 1) + 'px'; el.style.height = '3px'; }
  drag.ghost.lastChild.textContent = t.how === 'child' ? 'Into “' + byId(t.id).title + '”' : (t.how === 'before' ? 'Before “' : 'After “') + byId(t.id).title + '”';
}
canvas.addEventListener('pointerdown', function(e){
  if (!canEdit()) return;
  if (view !== 'tree' || inline || mode !== 'view' || e.button !== 0 || e.pointerType === 'touch') return;
  var g = e.target.closest && e.target.closest('.node[data-id]'); if (!g) return;
  drag = {id:g.getAttribute('data-id'), x0:e.clientX, y0:e.clientY, pid:e.pointerId, on:false, target:null};
});
canvas.addEventListener('pointermove', function(e){
  if (!drag || e.pointerId !== drag.pid) return;
  if (!drag.on){
    if (Math.abs(e.clientX - drag.x0) + Math.abs(e.clientY - drag.y0) < 6) return;
    var n = byId(drag.id); if (!n){ drag = null; return; }
    drag.on = true; drag.banned = {}; drag.banned[n.id] = 1; descendants(n.id).forEach(function(d){ drag.banned[d] = 1; });
    try { canvas.setPointerCapture(drag.pid); } catch (x) {}
    drag.ghost = h('div', {'class':'drag-ghost'}, [h('strong', {text:n.title}), h('span')]);
    document.body.appendChild(drag.ghost); document.body.classList.add('dragging');
    var src = canvas.querySelector('.node[data-id="' + CSS.escape(n.id) + '"]'); if (src) src.classList.add('dragsrc');
  }
  drag.ghost.style.left = (e.clientX + 14) + 'px'; drag.ghost.style.top = (e.clientY + 10) + 'px';
  var r = canvas.getBoundingClientRect(), edge = 40, sp = 14;
  if (e.clientY > r.bottom - edge) canvas.scrollTop += sp; else if (e.clientY < r.top + edge) canvas.scrollTop -= sp;
  if (e.clientX > r.right - edge) canvas.scrollLeft += sp; else if (e.clientX < r.left + edge) canvas.scrollLeft -= sp;
  drag.target = dropAt(contentPoint(e));
  showHint(drag.target);
});
function endDrag(apply){
  var d = drag; drag = null; if (!d) return;
  if (!d.on) return;
  try { canvas.releasePointerCapture(d.pid); } catch (x) {}
  if (d.ghost) d.ghost.remove(); if (d.hint) d.hint.remove();
  document.body.classList.remove('dragging');
  var src = canvas.querySelector('.dragsrc'); if (src) src.classList.remove('dragsrc');
  justDragged = true; setTimeout(function(){ justDragged = false; }, 0);
  if (apply && d.target && d.target.banned) setFoot('A card can’t move into its own branch.');
  else if (apply && d.target){ if (!moveNode(d.id, d.target.how, d.target.id)) setFoot('Nothing moved.'); }
  else if (apply) setFoot('Drop onto a card to move it there.');
}
canvas.addEventListener('pointerup', function(e){ if (drag && e.pointerId === drag.pid) endDrag(true); });
var pan = null;
canvas.addEventListener('pointerdown', function(e){
  if (view !== 'tree' || isOutline() || inline || e.button !== 0 || e.pointerType === 'touch') return;
  if (e.target.closest && e.target.closest('.node, .tog, .inl, button, a, input, textarea, .tn-empty')) return;
  pan = {pid:e.pointerId, x:e.clientX, y:e.clientY, l:canvas.scrollLeft, t:canvas.scrollTop, moved:false};
});
canvas.addEventListener('pointermove', function(e){
  if (!pan || e.pointerId !== pan.pid) return;
  var dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  if (!pan.moved){ if (Math.abs(dx) + Math.abs(dy) < 4) return; pan.moved = true; canvas.classList.add('panning'); try { canvas.setPointerCapture(pan.pid); } catch (x) {} }
  canvas.scrollLeft = pan.l - dx; canvas.scrollTop = pan.t - dy;
});
function endPan(){
  if (!pan) return;
  if (pan.moved){ justDragged = true; setTimeout(function(){ justDragged = false; }, 0); }
  canvas.classList.remove('panning'); pan = null;
}
canvas.addEventListener('pointerup', endPan);
canvas.addEventListener('pointercancel', endPan);
canvas.addEventListener('pointercancel', function(){ endDrag(false); });
document.addEventListener('keydown', function(e){ if (drag && drag.on && e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); endDrag(false); setFoot('Move cancelled.'); } }, true);
/* A new empty card under parentId, after afterId when it is a sibling. Nothing is drawn or saved here. */
function insertNode(parentId, afterId){
  var n = {id:newId(), parent:parentId || null, kind:'idea', status:'open', title:'', decision:'', reason:'', outcome:''};
  var after = afterId ? byId(afterId) : null;
  if (after && after.parent === n.parent){ n.kind = after.kind; }
  var idx = data.nodes.length;
  if (after){ idx = data.nodes.indexOf(after) + 1; }
  else if (parentId){ var ks = kidsOf(parentId); idx = ks.length ? data.nodes.indexOf(ks[ks.length-1]) + 1 : data.nodes.indexOf(byId(parentId)) + 1; }
  data.nodes.splice(idx, 0, n);
  if (parentId && collapsed[parentId]){ delete collapsed[parentId]; saveCollapsed(); }
  return n;
}
function addNode(parentId, afterId){
  if (!canEdit()){ readOnlyNote(); return; }
  if (inline) finishInline(true);
  /* on a phone a new card is a sheet: its title, its kind as buttons, and a note if wanted */
  if (phone()){ quick = {parent:parentId || null, after:afterId || null}; trace = null; mode = 'quick'; panelMsg = ''; render(); return; }
  var n = insertNode(parentId, afterId);
  var prev = selected;
  selected = n.id; trace = null; mode = 'view'; panelMsg = '';
  if (view === 'tree' && zoom < 0.7){ zoom = zooms.tree = narrow() ? 0.8 : 1; try { localStorage.setItem('dtree-zoom:' + data.id, String(zoom)); } catch (e) {} }
  render();
  if (narrow()) canvas.scrollIntoView({block:'nearest'});
  bringIntoView(n.id, true);
  startInline(n.id, true, prev);
}
function startInline(id, isNew, prev){
  if (!canEdit()) return;
  if (view !== 'tree') return;
  if (isOutline()){
    var orow = canvas.querySelector('.orow[data-id="' + CSS.escape(id) + '"]'), on = byId(id); if (!orow || !on) return;
    var oi = h('input', {type:'text', 'class':'inl inl-row tn-input', maxlength:'80', 'aria-label':'Card title', placeholder:'Untitled', spellcheck:'false', autocomplete:'off'});
    oi.value = isNew ? '' : on.title;
    orow.replaceChild(oi, orow.firstChild);
    inline = {id:id, isNew:isNew, el:oi, done:false, prev:prev || null};
    oi.addEventListener('keydown', function(e){
      if (e.key === 'Enter'){ e.preventDefault(); e.stopPropagation(); finishInline(true); }
      else if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); finishInline(false); }
      else e.stopPropagation();
    });
    oi.addEventListener('blur', function(){ finishInline(true); });
    orow.scrollIntoView({block:'nearest'});
    oi.focus({preventScroll:true}); if (!isNew) oi.select();
    return;
  }
  if (!lastL || !lastL.pos[id]) return;
  var q = lastL.pos[id], n = byId(id), host = canvas.querySelector('.t-inner'); if (!n || !host) return;
  var inp = h('input', {type:'text', 'class':'inl', maxlength:'80', 'aria-label':'Card title', placeholder:'Untitled', spellcheck:'false', autocomplete:'off'});
  inp.value = isNew ? '' : n.title;
  inp.style.left = Math.round((q.x + 9) * zoom) + 'px'; inp.style.top = Math.round((q.py + 8) * zoom) + 'px';
  inp.style.width = Math.round((W - 18) * zoom) + 'px'; inp.style.height = Math.round(34 * zoom) + 'px';
  inp.style.fontSize = (13 * zoom) + 'px'; inp.style.padding = '0 ' + Math.round(4 * zoom) + 'px';
  host.appendChild(inp);
  if (isNew && !isTouch() && (tipsSeen.inl || 0) < 5){
    tipsSeen.inl = (tipsSeen.inl || 0) + 1; saveTips();
    var ih = h('div', {'class':'inl-hint', 'aria-hidden':'true'});
    ih.innerHTML = '<kbd class="tn-kbd">Enter</kbd> save <kbd class="tn-kbd">Tab</kbd> child <kbd class="tn-kbd">Esc</kbd> cancel';
    ih.style.left = Math.round((q.x + 10) * zoom) + 'px'; ih.style.top = Math.round((q.py + H - 27) * zoom) + 'px';
    host.appendChild(ih);
  }
  inline = {id:id, isNew:isNew, el:inp, done:false, prev:prev || null};
  inp.addEventListener('keydown', function(e){
    if (e.key === 'Enter'){ e.preventDefault(); e.stopPropagation(); finishInline(true); }
    else if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); finishInline(false); }
    else if (e.key === 'Tab' && !e.shiftKey){ e.preventDefault(); e.stopPropagation(); finishInline(true, 'child'); }
    else e.stopPropagation();
  });
  inp.addEventListener('blur', function(){ finishInline(true); });
  inp.focus({preventScroll:true}); if (!isNew) inp.select();
}
function finishInline(keep, then){
  if (!inline || inline.done) return;
  var st = inline; st.done = true; inline = null;
  var n = byId(st.id), t = st.el.value.trim(), saved = false;
  if (n){
    if (keep && t){ if (n.title !== t){ n.title = t; } saved = true; }
    else if (st.isNew){
      data.nodes = data.nodes.filter(function(x){ return x.id !== st.id; });
      if (selected === st.id) selected = st.prev && byId(st.prev) ? st.prev : (n.parent || null);   /* back to where you were */
    }
  }
  if (saved && st.isNew){ tipsSeen.made = (tipsSeen.made || 0) + 1; if (tipsSeen.made >= 3) tipsSeen.create = true; saveTips(); }
  if (saved || st.isNew) save();
  render();
  if (saved && then === 'child'){ addNode(st.id, null); return; }
  var g = canvas.querySelector('[data-id="' + CSS.escape(selected || '') + '"]');
  if (g) g.focus({preventScroll:true}); else canvas.focus({preventScroll:true});
}

/* ---------- zoom, full screen, selection ---------- */
function clearTrace(){ trace = null; render(); }
function setZoom(z, ax, ay){
  z = Math.max(0.2, Math.min(1.5, Math.round(z * 100) / 100));
  if (z === zoom) return;
  if (inline) finishInline(true);
  if (ax == null){ var an = zoomAnchor(); ax = an.x; ay = an.y; }
  var ox = lastL ? lastL.offX || 0 : 0, oy = lastL ? lastL.offY || 0 : 0;
  var cx = (canvas.scrollLeft + ax - ox) / zoom, cy = (canvas.scrollTop + ay - oy) / zoom;
  zoom = z; zooms[view] = z; try { if (view === 'tree') localStorage.setItem('dtree-zoom:' + data.id, String(z)); } catch (e) {}
  renderTree();
  ox = lastL ? lastL.offX || 0 : 0; oy = lastL ? lastL.offY || 0 : 0;
  canvas.scrollLeft = Math.max(0, cx * zoom + ox - ax); canvas.scrollTop = Math.max(0, cy * zoom + oy - ay);
}
/* The zoom buttons and keys zoom on the open card when it is in view, otherwise on the middle of what is visible. */
function zoomAnchor(){
  var mid = {x: canvas.clientWidth / 2, y: visibleH() / 2};
  if (!selected || !lastL || !lastL.pos[selected] || isOutline()) return mid;
  var q = lastL.pos[selected], x = (lastL.offX || 0) + (q.x + W / 2) * zoom - canvas.scrollLeft, y = (lastL.offY || 0) + (q.py + H / 2) * zoom - canvas.scrollTop;
  return x >= 0 && x <= canvas.clientWidth && y >= 0 && y <= canvas.clientHeight ? {x:x, y:y} : mid;
}
function roomX(){ return Math.round(canvas.clientWidth * 0.4); }
function roomY(){ return Math.round(visibleH() * 0.4); }
/* Where a trail opens: centred when it fits, otherwise its top-left corner just inside the canvas. */
function homeScroll(){
  if (!lastL) return;
  canvas.scrollLeft = Math.max(0, (lastL.offX || 0) - Math.max(24, Math.floor((canvas.clientWidth - lastL.w * zoom) / 2)));
  canvas.scrollTop = Math.max(0, (lastL.offY || 0) - Math.max(24, Math.floor((visibleH() - lastL.h * zoom) / 2)));
}
function fitZoom(){
  var dims = view === 'tree' && lastL ? {w:lastL.w, h:lastL.h, e:0} : null;
  if (!dims) return;
  var z = Math.min((canvas.clientWidth - 8) / dims.w, (canvas.clientHeight - 8 - dims.e) / dims.h, 1);
  setZoom(Math.max(0.2, Math.floor(z * 100) / 100));
  homeScroll();
}
document.getElementById('zin').addEventListener('click', function(){ setZoom(zoom + 0.1); });
document.getElementById('zout').addEventListener('click', function(){ setZoom(zoom - 0.1); });
document.getElementById('zfit').addEventListener('click', fitZoom);
document.getElementById('zlabel').addEventListener('click', function(){ setZoom(1); if (selected) bringIntoView(selected); });
var fs = false, panelHidden = false;
function applyFsPanel(){ document.body.classList.toggle('fs-nopanel', fs && panelHidden); }
function setFs(on){
  if (on === fs) return;
  fs = on; panelHidden = false;
  document.body.classList.toggle('fs', on); applyFsPanel();
  var b = document.getElementById('fsbtn'); b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen'); b.title = on ? 'Exit full screen (Esc)' : 'Full screen'; b.setAttribute('aria-pressed', String(on));
  try {
    if (on && document.fullscreenEnabled && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(function(){});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(function(){});
  } catch (e) {}
  renderPanel();
  if (selected) setTimeout(function(){ bringIntoView(selected); }, 60);
}
document.getElementById('fsbtn').addEventListener('click', function(){ setFs(!fs); });
document.addEventListener('fullscreenchange', function(){ if (!document.fullscreenElement && fs) setFs(false); });
document.getElementById('xall').addEventListener('click', function(){ collapsed = {}; saveCollapsed(); render(); if (selected) bringIntoView(selected); });
canvas.addEventListener('wheel', function(e){
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  var r = canvas.getBoundingClientRect();
  setZoom(zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
}, {passive:false});
/* Height of the canvas the person can actually see: in full screen on a phone the card panel covers the lower part. */
function visibleH(){
  if (fs && !panelHidden && window.innerWidth <= 700) return Math.max(120, canvas.clientHeight - panel.offsetHeight - 24);
  if (phone() && !fs && panelOpen()){   /* the card sheet covers the bottom of the screen: only what is above it counts */
    var c = canvas.getBoundingClientRect(), top = panel.getBoundingClientRect().top;
    if (top < c.bottom) return Math.max(120, Math.round(top - c.top) - 12);
  }
  return canvas.clientHeight;
}
function bringIntoView(id, instant){
  var m = 24, x0, y0, x1, y1;
  if (view !== 'tree') return;
  if (isOutline()){ var orw = canvas.querySelector('.orow[data-id="' + CSS.escape(id) + '"]'); if (orw) orw.scrollIntoView({block:'nearest', behavior: instant ? 'auto' : 'smooth'}); return; }
  {
    if (!lastL || !lastL.pos[id]) return;
    var q = lastL.pos[id];
    var ox = lastL.offX || 0, oy = lastL.offY || 0;
    x0 = ox + q.x * zoom; y0 = oy + q.py * zoom; x1 = ox + (q.x + W) * zoom; y1 = oy + (q.py + H) * zoom;
  }
  var vl = canvas.scrollLeft, vt = canvas.scrollTop, vw = canvas.clientWidth, vh = visibleH();
  if ((fs && !panelHidden && window.innerWidth > 700) || (!fs && !narrow() && panelOpen())) vw = Math.max(200, vw - panel.offsetWidth - 24);
  if (x0 >= vl + m && x1 <= vl + vw - m && y0 >= vt + m && y1 <= vt + vh - m) return;
  canvas.scrollTo({left: Math.max(0, (x0 + x1) / 2 - vw / 2), top: Math.max(0, (y0 + y1) / 2 - vh / 2), behavior: reduceMotion || inline || instant ? 'auto' : 'smooth'});
}
function select(id, keepFocus){
  if (inline) finishInline(true);
  panelHidden = false; applyFsPanel();
  revealPath(id);
  selected = id; trace = null; mode = 'view'; panelMsg = ''; render();
  bringIntoView(id);
  if (keepFocus){ var g = canvas.querySelector('[data-id="' + CSS.escape(id) + '"]'); if (g) g.focus({preventScroll:true}); }
  if (narrow() && !phone() && !keepFocus) panel.scrollIntoView({block:'start'});
}

/* ---------- dates ---------- */
function isoD(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
function parseD(s){ var p = String(s).split('-'); return new Date(+p[0], +p[1]-1, +p[2]); }
var TODAY = isoD(new Date());
var WDN = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'], MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function niceD(s){ var d = parseD(s); return WDN[d.getDay()] + ' ' + d.getDate() + ' ' + MON[d.getMonth()]; }
/* Derived fields: a node without a lane or date takes its parent's, up the tree. */
function ownDate(n, g){ g = g || 0; if (n.date && DATE_RE.test(n.date)) return n.date; var p = n.parent && byId(n.parent); return p && g < 50 ? ownDate(p, g+1) : null; }
function rDate(n){ return ownDate(n) || TODAY; }
function rKind(n){ return KINDS[n.kind] ? n.kind : 'idea'; }
/* ---------- history: every change to the trail, a lane per person ----------
   The server logs each save's changes (/api/trees/<id>/history); a trail saved before the log shows what
   its stamps still say. Changes are placed in order rather than to scale, with longer gaps for longer
   pauses and a marker where the day changes. Filled dots were made by hand, rings through Claude. */
var HIST = null;   /* { id, rev, events, derived, loading, error } for the open trail */
var HCOL = { added:'var(--mark-added)', changed:'var(--mark-changed)', done:'var(--mark-settled)', ended:'var(--mark-dropped)', turning:'var(--turn)', open:'var(--mark-changed)', removed:'var(--mark-removed)', view:'var(--mark-view)' };
function histColor(e){ return e.type === 'changed' && e.to ? HCOL[e.to] : HCOL[e.type] || 'var(--mark-removed)'; }
function histUrl(){
  if (viewer){ var m = /^\/s\/([\w-]{10,64})/.exec(location.pathname); return m ? '/api/shared/' + m[1] + '/history' : null; }
  return cloud ? '/api/trees/' + encodeURIComponent(data.id) + '/history' : null;
}
function loadHistory(){
  var url = histUrl(), id = data.id, rev = data.rev;
  if (!url){ HIST = {id:id, rev:rev, events:[], none:true}; return; }
  HIST = {id:id, rev:rev, events:(HIST && HIST.id === id ? HIST.events : []), loading:true};
  fetch(url, {credentials:'same-origin'}).then(function(r){ return r.ok ? r.json() : Promise.reject(new Error('Could not load the history.')); }).then(function(j){
    if (!data || data.id !== id) return;
    HIST = {id:id, rev:rev, events:j.events || [], derived:!!j.derived};
    if (view === 'history'){ renderHistory(); renderPanel(); }
  }, function(e){ if (data && data.id === id){ HIST = {id:id, rev:rev, events:[], error:e.message}; if (view === 'history'){ renderHistory(); renderPanel(); } } });
}
var HWORDS = { moved:'moved', kind:'changed the kind of', status:'changed the status of', title:'renamed', note:'edited the note on', why:'edited why on', outcome:'edited where it went on', lane:'changed the lane of', date:'changed the date of', 'replaced by':'set what replaced' };
var HTO = { ended:'dropped', done:'settled', turning:'marked as a turning point', open:'reopened' };
var HVIEW = { ended:'would drop', done:'would settle', turning:'would mark as a turning point', open:'would keep open' };
function histWho(e){ return cloud && e.uid === cloud.id ? 'You' : (e.by || 'Someone'); }
/* changes made through an AI: Claude unless another app signed in and named itself (e.app, such as Codex) */
function viaApp(m){ return m && m.app ? m.app : 'Claude'; }
function histVia(e){ return e.via === 'claude' ? (e.agent ? ' (' + e.agent + ', through ' + viaApp(e) + ')' : ' through ' + viaApp(e)) : ''; }
/* one change as a sentence: "Ben dropped “Slow dating”" */
function histText(e){
  var t = '“' + (e.title || 'a card') + '”', w = histWho(e) + histVia(e) + ' ';
  if (e.type === 'added') return w + 'added ' + t;
  if (e.type === 'removed') return w + 'removed ' + t;
  if (e.type === 'view') return e.status ? w + (HVIEW[e.status] || 'set a view on') + ' ' + t + (e.reason ? ': ' + e.reason : '') : w + 'took back their view on ' + t;
  if (e.to && HTO[e.to]) return w + HTO[e.to] + ' ' + t + (e.what && e.what.length > 1 ? ' (and changed ' + e.what.filter(function(x){ return x !== 'status'; }).join(', ') + ')' : '');
  if (e.what && e.what.length === 1 && e.what[0] === 'title' && e.was) return w + 'renamed “' + e.was + '” to ' + t;
  if (e.what && e.what.length === 1) return w + (HWORDS[e.what[0]] || 'changed') + ' ' + t;
  return w + 'changed ' + (e.what && e.what.length ? e.what.join(', ') + ' on ' : '') + t;
}
function histTime(at){ var d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function histDay(at){ return niceD(isoD(new Date(at))); }
/* the people with lanes, in the order they first changed something; ticked people only, when focusing */
function histLanes(evs){
  var seen = {}, out = [];
  evs.forEach(function(e){ var k = e.uid || ('name:' + e.by); if (!seen[k]){ seen[k] = 1; out.push({key:k, uid:e.uid || null, name:histWho(e)}); } });
  return whoFilter ? out.filter(function(l){ return l.uid && whoFilter[l.uid]; }) : out;
}
function renderHistory(){
  lastL = null;
  if (!HIST || HIST.id !== data.id || (HIST.rev !== data.rev && !HIST.loading)) loadHistory();
  if (HIST.none){ canvas.innerHTML = '<p class="canvas-empty">History is kept with your Hilbase account. Sign in, and every change from then on shows here: who added, changed, settled or dropped each card, and when.</p>'; return; }
  if (HIST.error){ canvas.innerHTML = '<p class="canvas-empty">' + esc(HIST.error) + ' Reload to try again.</p>'; return; }
  var evs = HIST.events;
  if (!evs.length){ canvas.innerHTML = '<p class="canvas-empty">' + (HIST.loading ? 'Loading the history…' : 'No changes yet. Every card added, changed, settled or dropped from now on shows here, with who did it.') + '</p>'; return; }
  var lanes = histLanes(evs), li = {}; lanes.forEach(function(l, i){ li[l.key] = i; });
  var LEFT = phone() ? 112 : 168, TOP = 48, LH = 56, x = LEFT + 24, prev = null, days = [], dots = [];
  evs.forEach(function(e, i){
    var k = e.uid || ('name:' + e.by);
    if (prev){ var gap = e.at - prev.at; x += gap <= 0 ? 12 : gap < 6e4 ? 20 : gap < 36e5 ? 32 : 56; }
    if (!prev || histDay(prev.at) !== histDay(e.at)) days.push({x:x - 10, label:histDay(e.at)});
    prev = e;
    if (k in li) dots.push({e:e, i:i, x:x, y:TOP + li[k] * LH + LH / 2});
  });
  var Wd = Math.max(x + 60, canvas.clientWidth - 8), Hd = TOP + Math.max(1, lanes.length) * LH + 16, s = [];
  /* the names are a column of their own that stays put while the marks scroll sideways, so a lane is never anonymous */
  var names = ['<div class="h-names" style="width:' + LEFT + 'px;height:' + Hd + 'px;padding-top:' + TOP + 'px">'];
  lanes.forEach(function(l){
    var nm = l.name === 'You' && cloud ? cloud.name : l.name;
    names.push('<div class="h-who" style="height:' + LH + 'px">' + (l.uid ? '<span class="tn-av" style="--av:' + avatarColor(l.uid) + '" aria-hidden="true">' + esc(initials(nm)) + '</span>' : '') + '<span class="h-whoname" title="' + esc(l.name) + '">' + esc(l.name) + '</span></div>');
  });
  names.push('</div>');
  s.push('<svg xmlns="http://www.w3.org/2000/svg" class="hist" width="' + (Wd - LEFT) + '" height="' + Hd + '" viewBox="' + LEFT + ' 0 ' + (Wd - LEFT) + ' ' + Hd + '" role="group" aria-label="History">');
  lanes.forEach(function(l, i){
    var y = TOP + i * LH + LH / 2;
    s.push('<line class="h-lane" x1="' + LEFT + '" x2="' + Wd + '" y1="' + y + '" y2="' + y + '"/>');
  });
  days.forEach(function(d){ s.push('<line class="h-day" x1="' + d.x + '" x2="' + d.x + '" y1="' + (TOP - 14) + '" y2="' + (Hd - 8) + '"/><text class="h-dayl" x="' + (d.x + 4) + '" y="' + (TOP - 20) + '">' + esc(d.label) + '</text>'); });
  dots.forEach(function(d){
    var e = d.e, c = histColor(e), label = histText(e) + ', ' + histDay(e.at) + ' ' + histTime(e.at);
    s.push('<g class="h-dot" data-i="' + d.i + '" tabindex="0" role="button" aria-label="' + esc(label) + '"><title>' + esc(label) + '</title>' +
      (e.type === 'removed' ? '<path d="M' + (d.x - 5) + ',' + (d.y - 5) + ' L' + (d.x + 5) + ',' + (d.y + 5) + ' M' + (d.x + 5) + ',' + (d.y - 5) + ' L' + (d.x - 5) + ',' + (d.y + 5) + '" stroke="' + c + '" stroke-width="2.4" stroke-linecap="round"/>'
        : e.type === 'view' ? '<rect x="' + (d.x - 5) + '" y="' + (d.y - 5) + '" width="10" height="10" transform="rotate(45 ' + d.x + ' ' + d.y + ')" fill="' + (e.via === 'claude' ? 'var(--card)' : c) + '" stroke="' + c + '" stroke-width="2"/>'
        : '<circle cx="' + d.x + '" cy="' + d.y + '" r="6" fill="' + (e.via === 'claude' ? 'var(--card)' : c) + '" stroke="' + c + '" stroke-width="2.2"/>') +
      '<circle class="h-hit" cx="' + d.x + '" cy="' + d.y + '" r="11"/></g>');
  });
  s.push('</svg>');
  var keepX = canvas.querySelector('svg.hist') ? canvas.scrollLeft : null;
  canvas.innerHTML = '<div class="h-wrap" style="width:' + Wd + 'px">' + names.join('') + s.join('') + '</div>';
  /* the newest changes first in view; but when the marks are only a little wider than the screen, a small scroll would just
     slide the first day's label under the names column, so stay at the start */
  var over = canvas.scrollWidth - canvas.clientWidth;
  canvas.scrollLeft = keepX != null ? keepX : over > 120 ? over : 0;
}
/* the side panel in History: the same changes as a list, newest first, by day */
function renderHistoryPanel(){
  panel.appendChild(h('h2', {'class':'h-title', text:'History'}));
  var evs = (HIST && HIST.events) || [], lanes = histLanes(evs), keep = {};
  lanes.forEach(function(l){ keep[l.key] = 1; });
  panel.appendChild(h('p', {'class':'hint', text: HIST && HIST.derived ? 'This trail was started before Hilbase kept a full history, so earlier changes show only each card’s first and latest. Everything from now on is kept.' : 'Newest first. Filled dots: by hand. Rings: through Claude.'}));
  var legend = h('div', {'class':'h-legend'});
  [['Added', HCOL.added], ['Changed', HCOL.changed], ['Settled', HCOL.done], ['Dropped', HCOL.ended], ['A view', HCOL.view], ['Removed', HCOL.removed]].forEach(function(x){ legend.appendChild(h('span', null, [h('i', {style:'background:' + x[1]}), x[0]])); });
  panel.appendChild(legend);
  var day = null, ul = null, shown = 0;
  for (var i = evs.length - 1; i >= 0 && shown < 300; i--){
    var e = evs[i]; if (!keep[e.uid || ('name:' + e.by)]) continue;
    if (histDay(e.at) !== day){ day = histDay(e.at); panel.appendChild(h('h3', {'class':'h-dayh', text:day})); ul = h('ul', {'class':'h-feed'}); panel.appendChild(ul); }
    (function(idx, e){
      ul.appendChild(h('li', null, [h('button', {type:'button', 'class':'h-item', on:{click:function(){ historyGo(idx); }}}, [
        h('i', {'class':'h-mark' + (e.via === 'claude' ? ' ring' : ''), style:(e.via === 'claude' ? 'border-color:' : 'background:') + histColor(e)}),
        h('span', {'class':'h-text', text:histText(e)}), h('span', {'class':'h-time', text:histTime(e.at)})])]));
    })(i, e);
    shown++;
  }
  if (!shown) panel.appendChild(h('p', {'class':'hint', text: HIST && HIST.loading ? 'Loading…' : 'Nothing to show yet.'}));
}
/* open the card a change was about, in the tree */
function historyGo(i){
  var e = HIST && HIST.events[i]; if (!e) return;
  if (!byId(e.card)){ setFoot('“' + e.title + '” is no longer on the trail.'); return; }
  setView('tree'); select(e.card, true); bringIntoView(e.card);
}
var LEDE = {
  tree: '',
  history: 'Every change, a lane for each person. Select one to open the card.'
};
function updateChrome(){
  var lede = document.getElementById('lede'); lede.textContent = LEDE[view]; lede.hidden = !LEDE[view];
  var touch = isTouch(); document.getElementById('touchhelp').hidden = !touch; document.getElementById('keyhelp').hidden = touch; document.getElementById('helpkeystab').hidden = touch;
  document.getElementById('zfit').title = 'Show the whole trail';
  document.getElementById('zfit').setAttribute('aria-label', 'Show the whole trail');
  document.getElementById('zlabel').textContent = Math.round(zoom * 100) + '%';
  syncTitle();
  if (view === 'history') document.getElementById('xall').hidden = true;
  [].forEach.call(document.querySelectorAll('.segb'), function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-view') === view)); });
  document.body.classList.toggle('historymode', view === 'history');
  document.body.classList.toggle('outlinemode', isOutline());
  updateFocusBar();
  updateTopFaces();
  [].forEach.call(document.querySelectorAll('#mseg [data-pv]'), function(b){ var pv = b.getAttribute('data-pv'); b.setAttribute('aria-selected', String(view === 'history' ? pv === 'history' : pv === phoneView)); });
}
/* For admins: how many people are waiting for an invite, as a count on the account button. */
function updateWaitBadge(){
  var ab = document.getElementById('acctbtn'), b = ab.querySelector('.acct-badge'), n = cloud && cloud.admin ? (cloud.waiting || 0) : 0;
  if (!n){ if (b) b.remove(); ab.setAttribute('aria-label', 'Settings and account'); return; }
  if (!b){ b = h('span', {'class':'acct-badge', 'aria-hidden':'true'}); ab.appendChild(b); }
  b.textContent = n > 9 ? '9+' : String(n);
  ab.setAttribute('aria-label', 'Settings and account, ' + n + (n === 1 ? ' person' : ' people') + ' waiting for an invite');
  ab.title = 'Settings and account. ' + n + (n === 1 ? ' person is' : ' people are') + ' waiting for an invite';
}
/* Everyone who has added to a shared trail, as faces in the top bar (you first), and your own initials on the account button. */
function updateTopFaces(){
  var box = document.getElementById('topfaces'), ab = document.getElementById('acctbtn');
  if (cloud && !ab.querySelector('.tn-av')){ ab.innerHTML = ''; ab.classList.add('acct-me'); ab.appendChild(h('span', {'class':'tn-av tn-av--lg', 'aria-hidden':'true'})); }
  if (cloud){ var me = ab.querySelector('.tn-av'); me.textContent = initials(cloud.name || cloud.email); me.style.setProperty('--av', avatarColor(cloud.id)); }
  updateWaitBadge();
  var ppl = data && isShared() ? peopleOnTree() : [], others = cloud ? ppl.filter(function(p){ return p.uid !== cloud.id; }) : ppl;
  if (cloud) ppl = [{uid:cloud.id, name:cloud.name, me:true}].concat(others);
  if (!others.length || ppl.length < 2){ box.hidden = true; return; }
  box.innerHTML = '';
  ppl.slice(0, 4).forEach(function(p){ box.appendChild(h('span', {'class':'tn-av', style:'--av:' + avatarColor(p.uid), title: p.me ? 'You' : p.name, text:initials(p.name)})); });
  if (ppl.length > 4) box.appendChild(h('span', {'class':'tn-av topfaces__more', title:ppl.slice(4).map(function(p){ return p.name; }).join(', '), text:'+' + (ppl.length - 4)}));
  var names = ppl.map(function(p){ return p.me ? 'You' : p.name; });
  box.setAttribute('aria-label', names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] + ' are on this trail');
  box.hidden = false;
}
document.getElementById('mseg').addEventListener('click', function(e){
  var b = e.target.closest && e.target.closest('[data-pv]'); if (!b) return;
  var pv = b.getAttribute('data-pv');
  if (pv === 'history'){ setView('history'); return; }
  phoneView = pv; try { localStorage.setItem('dtree-phoneview', pv); } catch (er) {}
  if (view !== 'tree') setView('tree'); else render();
});
(function(){ var was = phone(); window.addEventListener('resize', function(){ if (phone() !== was){ was = phone(); if (data) render(); } }); })();
function setView(v){
  if (v === view) return;
  ev('view switched', {view:v});
  if (inline) finishInline(true);
  zooms[view] = zoom; view = v; zoom = zooms[v] || 1;
  try { localStorage.setItem('dtree-view', v); } catch (e) {}
  try { history.replaceState(null, '', '#' + v); } catch (e) {}
  trace = null; firstRender = true;
  render();
}
[].forEach.call(document.querySelectorAll('.segb'), function(b){ b.addEventListener('click', function(){ setView(b.getAttribute('data-view')); }); });
window.addEventListener('hashchange', function(){ if (location.hash === '#history') setView('history'); else if (location.hash === '#tree') setView('tree'); });

/* ---------- panel ---------- */
/* Note text with any http(s) addresses turned into links. Built from text nodes, so nothing in a note is ever read as HTML. */
function linked(text){
  var frag = document.createDocumentFragment(), re = /https?:\/\/[^\s<>"']+/g, last = 0, m;
  text = String(text);
  while ((m = re.exec(text))){
    var url = m[0].replace(/[.,;:!?)\]]+$/, '');   /* a full stop after an address is punctuation, not part of it */
    frag.appendChild(document.createTextNode(text.slice(last, m.index)));
    frag.appendChild(h('a', {href:url, target:'_blank', rel:'noopener noreferrer', text:url}));
    last = m.index + url.length; re.lastIndex = last;
  }
  frag.appendChild(document.createTextNode(text.slice(last)));
  return frag;
}
function field(title, text){
  return h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:title}), text ? h('p', null, [linked(text)]) : h('p', {'class':'empty', text:'Not written yet'})]);
}
function goto(id, quiet){ return h('button', {'class':'linkbtn tn-link' + (quiet ? ' tn-link--quiet' : ''), type:'button', text:(byId(id) || {}).title || 'Missing card', on:{click:function(){ select(id); }}}); }
function chain(ids){
  var ol = h('ol', {'class':'chain'});
  ids.forEach(function(id){ ol.appendChild(h('li', null, [goto(id)])); });
  return ol;
}
function pathList(ids, hereId){
  var box = h('div', {'class':'paths'});
  ids.forEach(function(id, i){
    var n = byId(id);
    box.appendChild(h('button', {'class':'linkbtn tn-path' + (i === 0 ? ' is-first' : '') + (i === ids.length - 1 ? ' is-last' : '') + (id === hereId ? ' is-here' : ''), type:'button', on:{click:function(){ select(id); }}}, [
      h('span', {'class':'tn-path__dot', 'aria-hidden':'true'}), h('span', {text:(n || {}).title || 'Missing card'}), h('span', {'class':'tn-path__kind', text: n ? KINDS[rKind(n)] : ''})]));
  });
  return box;
}
function nextList(ids){
  var box = h('div', {'class':'nexts'});
  ids.forEach(function(id){ box.appendChild(h('button', {'class':'linkbtn tn-next', type:'button', on:{click:function(){ select(id); }}}, [h('span', {'class':'tn-next__dot', 'aria-hidden':'true'}), h('span', {text:(byId(id) || {}).title || 'Missing card'})])); });
  return box;
}
function renderTrace(){
  var a = byId(trace.from), b = byId(trace.to), T = traceInfo(trace), link = trace.kind === 'link';
  panel.appendChild(h('div', {'class':'tn-section__head'}, [h('p', {'class':'status'}, [h('span', {'class':'sw ' + (link ? 'link' : 'turning')}), link ? 'Tracing a connection' : 'Tracing a line']),
    h('button', {'class':'btn tn-btn tn-btn--sm', type:'button', text:'Stop tracing', on:{click:clearTrace}})]));
  panel.appendChild(h('h2', {'class':'tn-panel__title', text: link ? a.title + ' connects to ' + b.title : b.title}));
  if (link){
    var l = data.links[trace.i];
    if (l && l.note) panel.appendChild(field('How they connect', l.note));
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'How you get to “' + a.title + '”'}), pathList(ancestors(a.id).reverse().concat([a.id]), a.id)]));
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'How you get to “' + b.title + '”'}), pathList(ancestors(b.id).reverse().concat([b.id]), b.id)]));
  } else {
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'How you get here'}), pathList(ancestors(a.id).reverse().concat([a.id, b.id]), b.id)]));
  }
  panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'What came after it' + (T.after.length ? ' (' + T.after.length + ')' : '')}), T.after.length ? nextList(T.after) : h('p', {'class':'empty', text:'Nothing yet. This is the end of the branch.'})]));
  var others = T.touching.filter(function(i){ return !(link && i === trace.i); });
  if (others.length){
    var ul = h('ul', {'class':'conns'});
    others.forEach(function(i){
      var l = data.links[i];
      ul.appendChild(h('li', null, [h('div', null, [goto(l.from), ' connects to ', goto(l.to)]), l.note ? h('p', {'class':'note', text:l.note}) : null]));
    });
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'Other connections along this line'}), ul]));
  }
  panel.appendChild(h('p', {'class':'hint ro-note', text:'Everything off this path is faded on the trail. Select a card to read it, or press Escape to stop tracing.'}));
}
/* The panel floats over the right of the map, and only while there is something in it: a card, a trace, a form, or History's list. */
var quick = null;   /* the phone add-a-card sheet: {parent, after} */
var posFormFor = null;   /* the card whose “your view” form is open */
var sheetFull = false;   /* on a phone the card sheet opens as a peek; the grip shows all of it */
var sheetFor = null;
var panelPinned = (function(){ try { return localStorage.getItem('dtree-panelpin') === '1'; } catch (e) { return false; } })();
function setPinned(on){ panelPinned = on; try { localStorage.setItem('dtree-panelpin', on ? '1' : '0'); } catch (e) {} render(); }
function focusOne(){ var f = view === 'tree' ? focusPeople() : []; return f.length === 1 ? f[0] : null; }
function panelOpen(){ return view === 'history' || !!selected || !!trace || mode !== 'view' || !!focusOne(); }
function renderPanel(){
  panel.classList.toggle('is-editing', mode === 'edit' || mode === 'add');
  if (selected !== sheetFor){ sheetFor = selected; sheetFull = false; posFormFor = null; }
  renderPanelBody();
  var grip = h('button', {'class':'sheetgrip', type:'button', 'aria-expanded':String(sheetFull), 'aria-label': sheetFull ? 'Show less of the card' : 'Show all of the card', on:{click:function(){ sheetFull = !sheetFull; renderPanel(); }}}, [h('span', {'class':'tn-sheet__grip', 'aria-hidden':'true'})]);
  panel.insertBefore(grip, panel.firstChild);
  document.body.classList.toggle('panel-open', panelOpen()); document.body.classList.toggle('panel-pinned', panelPinned);
  document.body.classList.toggle('sheet-full', sheetFull || mode !== 'view');
}
function renderPanelBody(){
  panel.innerHTML = '';
  if (!data) return;
  if (view === 'history') return renderHistoryPanel();
  var pinBtn = h('button', {'class':'pinbtn tn-btn tn-btn--icon', type:'button', 'aria-pressed':String(panelPinned), 'aria-label': panelPinned ? 'Unpin the panel' : 'Pin the panel open', title: panelPinned ? 'Unpin: a click on the map closes the panel' : 'Pin: keep the panel open when you click on the map; × closes it', on:{click:function(){ setPinned(!panelPinned); }}});
  pinBtn.innerHTML = I.pinpanel;
  var closeBtn = (selected || trace) && mode === 'view' ? h('button', {'class':'closex', type:'button', 'aria-label':'Clear selection', title:'Clear selection (Esc)', text:'×', on:{click:function(){ clearSelection(); canvas.focus({preventScroll:true}); }}}) : null;
  panel.appendChild(h('div', {'class':'fsbar'}, [pinBtn, closeBtn]));
  if (trace && byId(trace.from) && byId(trace.to) && mode === 'view') return renderTrace();
  var n = selected ? byId(selected) : null;
  if (mode === 'edit' || mode === 'add') return panel.appendChild(nodeForm(mode === 'edit' ? n : null, modeArg));
  if (mode === 'quick' && quick) return panel.appendChild(quickForm());
  if (mode === 'link' && n) return panel.appendChild(linkForm(n));
  if (!n && focusOne()) return renderPerson(focusOne());
  if (!n){
    panel.appendChild(h('h2', {'class':'tn-panel__title', text: data.nodes.length ? 'Pick a card' : 'Start this trail'}));
    panel.appendChild(h('p', {text: data.nodes.length ? (isTouch() ? 'Tap a card to read it. Tap empty space to close it.' : 'Select a card to read it. Tab adds a card under it, Enter one beside it. The ? button lists the other keys.') : 'Add the question or decision to begin. ' + (cloud ? 'Your trails are saved to your account.' : 'Your trails are saved in this browser only; nothing is sent anywhere.')}));
    if (canEdit()) panel.appendChild(h('div', {'class':'actions'}, [
      h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text: data.nodes.length ? 'Add a top-level card' : 'Add a first card', on:{click:function(){ if (view !== 'tree') setView('tree'); addNode(null, null); }}}),
      h('button', {'class':'btn tn-btn', type:'button', text:'Add with details…', on:{click:function(){ mode='add'; modeArg=null; render(); }}}),
    ]));
    return;
  }
  var st = STATUS[n.status] ? n.status : 'open', kind = rKind(n), lab = LABELS[kind], par = n.parent && byId(n.parent);
  panel.appendChild(h('p', {'class':'tn-panel__context'}, par ? [KINDS[kind] + ' under ', goto(par.id, true)] : [KINDS[kind]]));
  panel.appendChild(h('h2', {'class':'tn-panel__title', text:n.title || 'Untitled'}));
  if (canEdit()){
    var moreBtn = h('button', {'class':'btn more tn-btn tn-btn--icon', type:'button', 'aria-label':'More for this card', 'aria-haspopup':'menu', title:'More', on:{click:function(e){ e.stopPropagation(); openCardMenu(n, e.currentTarget); }}});
    moreBtn.innerHTML = I.more;
    panel.appendChild(h('div', {'class':'actions tn-panel__actions'}, [
      h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Add under', title:'Tab', on:{click:function(){ if (view !== 'tree') setView('tree'); addNode(n.id, null); }}}),
      h('button', {'class':'btn tn-btn', type:'button', text:'Add next to', title:'Enter', on:{click:function(){ if (view !== 'tree') setView('tree'); addNode(n.parent, n.id); }}}),
      h('button', {'class':'btn tn-btn', type:'button', text:'Edit', on:{click:function(){ mode='edit'; render(); }}}),
      moreBtn
    ]));
  }
  var od = ownDate(n);
  panel.appendChild(h('dl', {'class':'props tn-props'}, [
    h('dt', {text:'Status'}), h('dd', null, [h('span', {'class':'pill p-' + st + ' tn-pill tn-pill--' + PILL_TN[st], text:PILL[st]}), data.here === n.id ? h('span', {'class':'pill p-here tn-pill tn-pill--here', text:'You are here'}) : null]),
    h('dt', {text:'Kind'}), h('dd', {text: KINDS[kind]}),
    od ? h('dt', {text:'Date'}) : null, od ? h('dd', null, [niceD(od) + (n.approx ? ' (approx.)' : ''), !n.date ? h('span', {'class':'hint', text:'from the card above'}) : null]) : null
  ]));
  var stkBox = stickersBox(n); if (stkBox) panel.appendChild(stkBox);
  if (n.meta && (n.meta.added || n.meta.changed) && data.id !== 'example'){
    var who = function(m){
      var other = m.uid && (!cloud || m.uid !== cloud.id);
      if (m.via === 'claude' && m.agent) return 'by ' + (other && !namedAfter(m.agent, m.by) ? m.by + '’s ' : '') + m.agent + ', through ' + viaApp(m) + ', ' + niceD(isoD(new Date(m.at)));
      return (other ? 'by ' + m.by + ', ' : '') + (m.via === 'claude' ? 'through ' + viaApp(m) + (m.key && !m.app ? ' (' + m.key + ')' : '') : 'by hand') + ', ' + niceD(isoD(new Date(m.at)));
    };
    panel.appendChild(h('p', {'class':'byline tn-byline'}, [n.meta.added ? 'Added ' + who(n.meta.added) : null, n.meta.added && n.meta.changed ? h('br') : null, n.meta.changed ? 'Last changed ' + who(n.meta.changed) : null]));
  }
  var notes = [[lab[0], n.decision], [lab[1], n.reason], [lab[2], n.outcome]], missing = [];
  notes.forEach(function(x){ if (x[1]) panel.appendChild(field(x[0], x[1])); else missing.push(x[0].toLowerCase()); });
  if (missing.length && canEdit()) panel.appendChild(h('button', {'class':'addline tn-addline', type:'button', text:'+ Add ' + (missing.length === 3 ? 'notes: ' : '') + missing.join(', '), on:{click:function(){ mode='edit'; render(); }}}));
  var refsBox = codeBox(n); if (refsBox) panel.appendChild(refsBox);
  var posBox = positionsBox(n); if (posBox) panel.appendChild(posBox);
  if (n.table && Array.isArray(n.table.rows)){
    var tb = h('table'), thead = h('thead'), trh = h('tr');
    (n.table.cols || []).forEach(function(c){ trh.appendChild(h('th', {scope:'col', text:c})); });
    thead.appendChild(trh); tb.appendChild(thead);
    var tbody = h('tbody');
    n.table.rows.forEach(function(r){ var tr = h('tr'); r.forEach(function(c, i){ tr.appendChild(h(i ? 'td' : 'th', i ? {text:c} : {scope:'row', text:c})); }); tbody.appendChild(tr); });
    tb.appendChild(tbody);
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'Table'}), h('div', {'class':'tablewrap', tabindex:'0', 'aria-label':'Comparison table, scrolls sideways'}, [tb])]));
  }
  var par = n.parent && byId(n.parent);
  var kids = kidsOf(n.id);
  if (par || kids.length){
    var path = h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'In the trail'})]);
    if (par) path.appendChild(h('p', null, ['Came from ', goto(par.id)]));
    if (kids.length){
      path.appendChild(h('p', {'class':'subhead', text:'Led to'}));
      var ul2 = h('ul', {'class':'ledto'});
      kids.forEach(function(k){ ul2.appendChild(h('li', null, [h('span', {'class':'sdot s-' + (STATUS[k.status] ? k.status : 'open')}), goto(k.id)])); });
      path.appendChild(ul2);
    }
    panel.appendChild(path);
  }
  var rel = data.links.map(function(l, i){ return {l:l, i:i}; }).filter(function(o){ return o.l.from === n.id || o.l.to === n.id; });
  if (rel.length){
    var ul = h('ul', {'class':'conns'});
    rel.forEach(function(o){
      var out = o.l.from === n.id, other = out ? o.l.to : o.l.from;
      ul.appendChild(h('li', null, [
        h('div', null, [out ? 'Connects to ' : 'Connected from ', goto(other)]),
        h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', 'aria-label':'Remove this connection', text:'Remove', on:{click:function(){ commit(function(){ data.links.splice(o.i, 1); }); }}}),
        o.l.note ? h('p', {'class':'note'}, [linked(o.l.note)]) : null
      ]));
    });
    panel.appendChild(h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text:'Connections'}), ul]));
  }
  if (!canEdit()) panel.appendChild(h('p', {'class':'hint ro-note', text: viewer ? 'You are viewing a read-only link.' : 'Shared with you by ' + data.shared.owner + ' to read.'}));
  if (panelMsg === 'confirm-' + n.id) panel.appendChild(h('p', {'class':'msg', text:'Select Delete again to remove “' + n.title + '” for good.'}));
  else if (panelMsg && panelMsg.indexOf('confirm-') !== 0) panel.appendChild(h('p', {'class':'msg', text:panelMsg}));
}
function quickForm(){
  var par = quick.parent ? byId(quick.parent) : null, after = quick.after ? byId(quick.after) : null, kind = after && after.parent === quick.parent ? rKind(after) : 'idea';
  var title = h('input', {'class':'tn-input tn-input--lg', type:'text', name:'title', maxlength:'80', 'aria-label':'Title', placeholder:'A few words for the card', autocomplete:'off'});
  var chips = [], group = h('div', {'class':'tn-choices', role:'radiogroup', 'aria-label':'Kind'});
  Object.keys(KINDS).forEach(function(k){
    var c = h('button', {'class':'tn-chip tn-chip--lg', type:'button', role:'radio', 'data-k':k, 'aria-checked':String(k === kind), text:KINDS[k], on:{click:function(){ kind = k; chips.forEach(function(x){ x.setAttribute('aria-checked', String(x === c)); }); }}});
    chips.push(c); group.appendChild(c);
  });
  var note = h('textarea', {'class':'tn-textarea', name:'decision', rows:'3', 'aria-label':'Note', hidden:true});
  var addNote = h('button', {'class':'tn-addline', type:'button', text:'+ Add a note', on:{click:function(){ addNote.hidden = true; note.hidden = false; note.focus(); }}});
  var cancel = function(){ quick = null; mode = 'view'; render(); };
  var form = h('form', {'class':'quickform', on:{submit:function(e){
    e.preventDefault();
    var t = title.value.trim(); if (!t){ title.focus(); return; }
    var q = quick; quick = null;
    commit(function(){ var n = insertNode(q.parent, q.after); n.title = t; n.kind = kind; n.decision = note.value.trim(); selected = n.id; });
    if (kind !== 'idea'){ tipsSeen.kind = true; saveTips(); ev('kind set', {kind:kind, how:'quick'}); }
    bringIntoView(selected, true);
  }}}, [
    h('p', {'class':'tn-panel__context', text: par ? 'New card under “' + par.title + '”' : 'New card at the top of the trail'}),
    title,
    h('div', {'class':'tn-field'}, [h('span', {'class':'tn-field__label', text:'Kind'}), group]),
    addNote, note,
    h('div', {'class':'quickgo'}, [h('button', {'class':'btn tn-btn tn-btn--lg', type:'button', text:'Cancel', on:{click:cancel}}), h('button', {'class':'btn primary tn-btn tn-btn--lg tn-btn--primary', type:'submit', text:'Add card'})])
  ]);
  form.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); cancel(); } });
  setTimeout(function(){ if (document.contains(title)) title.focus(); }, 0);
  return form;
}
/* The commits, pull requests and files a card is about, as links when the trail knows its repository */
function codeBox(n){
  if (!n.refs || !n.refs.length) return null;
  var unlinked = 0, list = h('ul', {'class':'coderefs__list'});
  n.refs.forEach(function(r){
    var L = refLink(r, data.repo);
    if (!L.url && !data.repo && refLink(r, 'https://x/y').url) unlinked++;
    list.appendChild(h('li', null, [L.url ? h('a', {'class':'coderef', href:L.url, target:'_blank', rel:'noopener noreferrer', title:r, text:L.label}) : h('span', {'class':'coderef', title:r, text:L.label})]));
  });
  return h('div', {'class':'coderefs tn-section'}, [h('h3', {'class':'tn-section__label', text:'Code'}), list,
    unlinked && canEdit() ? h('button', {'class':'addline tn-addline', type:'button', text:'Link this trail to its repository to open these', on:{click:openCodeProject}}) : null]);
}
function nodeForm(n, parentId){
  var isNew = !n, parent = isNew ? byId(parentId) : (n.parent ? byId(n.parent) : null);
  var title = h('input', {'class':'tn-input tn-input--lg edit-title', type:'text', name:'title', maxlength:'80', required:true, 'aria-label':'Title', placeholder:'A few words for the card', value:n ? n.title : ''});
  var kindSel = h('select', {'class':'tn-select', name:'kind'}); Object.keys(KINDS).forEach(function(k){ var o = h('option', {value:k, text:KINDS[k]}); if ((n ? rKind(n) : 'idea') === k) o.selected = true; kindSel.appendChild(o); });
  var dec = h('textarea', {'class':'tn-textarea', name:'decision'}); dec.value = n ? n.decision || '' : '';
  var rea = h('textarea', {'class':'tn-textarea', name:'reason'}); rea.value = n ? n.reason || '' : '';
  var out = h('textarea', {'class':'tn-textarea', name:'outcome'}); out.value = n ? n.outcome || '' : '';
  var l1 = h('span'), l2 = h('span'), l3 = h('span');
  function relabel(){ var L = LABELS[kindSel.value] || LABELS.idea; l1.textContent = L[0]; l2.textContent = L[1]; l3.textContent = L[2]; }
  kindSel.addEventListener('change', relabel); relabel();
  var sel = h('select', {'class':'tn-select', name:'status'});
  Object.keys(STATUS).forEach(function(k){ var o = h('option', {value:k, text:STATUS[k]}); if ((n ? n.status : 'open') === k) o.selected = true; sel.appendChild(o); });
  var parSel = null;
  if (!isNew && data.nodes.length > 1){
    parSel = h('select', {'class':'tn-select', name:'parent'}, [h('option', {value:'', text:'Nothing (top level)'})]);
    var bad = {}; (function mark(id){ bad[id] = true; kidsOf(id).forEach(function(k){ mark(k.id); }); })(n.id);
    data.nodes.forEach(function(x){ if (bad[x.id]) return; var o = h('option', {value:x.id, text:x.title}); if (n.parent === x.id) o.selected = true; parSel.appendChild(o); });
  }
  var here = h('input', {'class':'tn-check', type:'checkbox', name:'here'}); here.checked = !!(n && data.here === n.id);
  var dateIn = h('input', {'class':'tn-input', type:'date', name:'date', value: n && n.date ? n.date : ''});
  var approx = h('input', {'class':'tn-check', type:'checkbox', name:'approx'}); approx.checked = !!(n && n.approx);
  var repSel = null;
  if (!isNew){
    repSel = h('select', {'class':'tn-select', name:'replacedBy'}, [h('option', {value:'', text:'Not replaced'})]);
    data.nodes.forEach(function(x){ if (x.id === n.id) return; var o = h('option', {value:x.id, text:x.title}); if (n.replacedBy === x.id) o.selected = true; repSel.appendChild(o); });
  }
  /* The essentials come first. Everything else sits under "More", open already when any of it is filled in. */
  var codeIn = h('textarea', {'class':'tn-textarea', name:'refs', rows:'2', placeholder:'3f9a2c1\n#42\nsrc/app.js:120', spellcheck:'false'}); codeIn.value = n && n.refs ? n.refs.join('\n') : '';
  var filled = !!(n && (n.outcome || n.date || n.replacedBy || data.here === n.id || (n.refs && n.refs.length)));
  var more = h('details', {'class':'more', open: filled}, [h('summary', {text:'More: outcome, date, code and position'}),
    h('label', null, [l3, out]),
    parSel ? h('label', null, ['Came from', parSel]) : null,
    h('div', {'class':'row2'}, [h('label', null, ['Date', h('span', {'class':'hint', text: parent ? 'Optional. Empty means same as parent.' : 'Optional.'}), dateIn]), h('label', {'class':'check', style:'align-self:end;padding-bottom:9px'}, [approx, 'Date is approximate'])]),
    repSel ? h('label', null, ['Replaced by', repSel]) : null,
    h('label', null, ['Code', h('span', {'class':'hint', text:'Optional. Commits, pull requests (#42), files or web addresses, one per line.'}), codeIn]),
    h('label', {'class':'check'}, [here, 'Mark this card “You are here”'])
  ]);
  var form = h('form', {'class':'editform'}, [
    h('p', {'class':'tn-panel__context'}, [isNew ? 'New card' : 'Editing', parent ? ' under ' + parent.title : (isNew ? ' at the top level' : '')]),
    h('h2', {'class':'tn-panel__title sr-only', text: isNew ? (parent ? 'Add under “' + parent.title + '”' : 'Add a top-level card') : 'Edit card'}),
    title,
    h('div', {'class':'row2'}, [h('label', null, ['Kind', kindSel]), h('label', null, ['Status', sel])]),
    h('label', null, [l1, dec]),
    h('label', null, [l2, rea]),
    more,
    /* Save and Cancel stay at the bottom of the panel however long the form is */
    h('div', {'class':'actions tn-panel__foot editfoot'}, [
      h('span', {'class':'hint', text: isTouch() ? '' : (/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl') + ' Enter saves'}),
      h('button', {'class':'btn tn-btn', type:'button', text:'Cancel', on:{click:function(){ mode='view'; render(); }}}),
      h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'submit', text: isNew ? 'Add to the trail' : 'Save changes'})
    ])
  ]);
  form.addEventListener('keydown', function(e){
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)){ e.preventDefault(); if (form.requestSubmit) form.requestSubmit(); else form.dispatchEvent(new Event('submit', {cancelable:true})); }
  });
  form.addEventListener('submit', function(e){
    e.preventDefault();
    var t = title.value.trim(); if (!t){ title.focus(); return; }
    commit(function(){
      var target = n;
      if (isNew){ target = {id:newId(), parent:parentId || null}; data.nodes.push(target); }
      if (kindSel.value !== 'idea') tipsSeen.kind = true; if (sel.value !== 'open') tipsSeen.status = true; saveTips();
      if (n && n.status !== sel.value) ev('status set', {status:sel.value, how:'form'});
      if (n && n.kind !== kindSel.value) ev('kind set', {kind:kindSel.value, how:'form'});
      target.title = t; target.kind = kindSel.value; target.decision = dec.value.trim(); target.reason = rea.value.trim(); target.outcome = out.value.trim(); target.status = sel.value;
      if (parSel) target.parent = parSel.value || null;
      if (DATE_RE.test(dateIn.value)){ target.date = dateIn.value; target.approx = approx.checked; } else { delete target.date; delete target.approx; }
      if (repSel){ if (repSel.value) target.replacedBy = repSel.value; else delete target.replacedBy; }
      var refs = cleanRefs(codeIn.value), had = (target.refs || []).length; if (refs.length) target.refs = refs; else delete target.refs;
      if (refs.length > had) ev('code added', {count:refs.length - had});
      if (here.checked) data.here = target.id; else if (data.here === target.id) data.here = null;
      selected = target.id;
    });
    if (narrow() && view === 'tree'){ canvas.scrollIntoView({block:'start'}); bringIntoView(selected, true); }
  });
  setTimeout(function(){ title.focus(); }, 0);
  return form;
}
function linkForm(n){
  var tgt = h('select', {'class':'tn-select', name:'to', required:true}, [h('option', {value:'', text:'Choose a card'})]);
  data.nodes.forEach(function(x){ if (x.id !== n.id) tgt.appendChild(h('option', {value:x.id, text:x.title})); });
  var note = h('input', {'class':'tn-input', type:'text', name:'note', maxlength:'200'});
  var form = h('form', null, [
    h('h2', {'class':'tn-panel__title', text:'Connect “' + n.title + '”'}),
    h('label', null, ['Connects to', tgt]),
    h('label', null, ['How they connect', h('span', {'class':'hint', text:'Optional. One sentence.'}), note]),
    h('div', {'class':'actions'}, [
      h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'submit', text:'Add connection'}),
      h('button', {'class':'btn tn-btn', type:'button', text:'Cancel', on:{click:function(){ mode='view'; render(); }}})
    ])
  ]);
  form.addEventListener('submit', function(e){
    e.preventDefault(); if (!tgt.value){ tgt.focus(); return; }
    tipsSeen.link = true; saveTips();
    commit(function(){ data.links.push({from:n.id, to:tgt.value, note:note.value.trim()}); }); ev('link added');
  });
  setTimeout(function(){ tgt.focus(); }, 0);
  return form;
}

/* ---------- render and boot ---------- */
function setFoot(t){ foot.textContent = t || ''; }
function updateAccessUi(){
  var ro = !canEdit(), chip = document.getElementById('rochip');
  document.body.classList.toggle('ro', ro);
  ttitle.readOnly = ro;
  chip.hidden = !ro; chip.innerHTML = ro ? I.eye + '<span>' + esc('Read only · shared by ' + (viewer ? viewer.owner : data.shared.owner)) + '</span>' : '';
  updateWho(); updateShareBtn();
}
function commit(fn){ if (!canEdit()){ readOnlyNote(); return; } fn(); mode = 'view'; panelMsg = ''; render(); save(); }
function render(){ if (!data) return; updateAccessUi(); renderTree(); renderPanel(); renderSidebar(); updateUndoUi(); updateTip(); }
setSidebar(phone() ? false : sbOpen);   /* on a phone the trail list is a drawer, closed to start */
function boot(){
  function firstTree(){ return blankTree('My first trail'); }
  dbAll().then(function(all){
    all = (all || []).map(function(d){ return migrateTree(d, d && d.id ? d.id : treeId(), 'Untitled trail'); });
    if (!all.length){ var d = firstTree(); return dbPut(d).then(function(){ return [d]; }); }
    return all;
  }).then(null, function(){
    storageOK = false;
    return [firstTree()];
  }).then(function(all){
    trees = all;
    var want = null; try { want = localStorage.getItem('dtree-open'); } catch (e) {}
    /* arriving from an invite link, or from a link an AI app gave after logging (?open=trail&card=card):
       open that trail, and that card with its panel when one is named, then tidy the address */
    var om = /[?&]open=([\w-]{1,64})(?:&|$)/.exec(location.search), cm = /[?&]card=([\w-]{1,64})(?:&|$)/.exec(location.search);
    if (om){ want = om[1]; try { history.replaceState(null, '', location.pathname); } catch (e) {} }
    var first = sortedTrees()[0];
    trees.forEach(function(t){ if (t.id === want) first = t; });
    openTree(first.id);
    if (om && cm && first.id === want){
      if (byId(cm[1])) select(cm[1]);
      else setFoot('That card is no longer on this trail.');
    }
    if (!storageOK) setFoot('Browser storage is unavailable here, so changes last only until you close the page.');
    ev('app opened', {view: isOutline() ? 'outline' : view, trails:trees.length, cards:data.nodes.length, phone:phone()});
    /* just signed up: welcome once, then tidy the address so a reload does not show it again */
    if (cloud && /[?&]welcome=1(?:&|$)/.test(location.search)){ try { history.replaceState(null, '', location.pathname); } catch (e) {} showWelcome(false); }
    /* trails shared by email, waiting: say so once a visit, with a way to see them */
    if (cloud && pendingShares.length && !vm0()) setTimeout(function(){
      if (shareBox || !pendingShares.length) return;
      var p0 = pendingShares[0];
      showToast(pendingShares.length === 1 ? p0.owner + ' shared “' + p0.title + '” with you.' : pendingShares.length + ' trails are waiting for you under Shared with me.', 'See', function(){ setSidebar(true); }, 12000);
    }, 2500);
    /* back from the confirm-your-email link; or, still unconfirmed, a quiet reminder once a visit (not on top of the welcome) */
    var vm = /[?&]verified=([01])(?:&|$)/.exec(location.search);
    if (cloud && vm){
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
      if (vm[1] === '1'){ cloud.verified = true; showToast('Email confirmed. Trails people share with you will wait under Shared with me.'); }
      else showToast('That confirmation link has expired or was already used.', 'Send a new one', resendCheck, 15000, {tone:'warn'});
    } else if (cloud && cloud.verified === false && !/[?&]welcome=1(?:&|$)/.test(location.search)) setTimeout(function(){
      if (!shareBox) showToast('Confirm your email: a link was sent to ' + cloud.email + '.', 'Send again', resendCheck, 12000);
    }, 5000);
  });
}

function vm0(){ return /[?&](verified|welcome)=/.test(location.search); }
/* asks for another confirm-your-email link */
function resendCheck(){
  fetch('/api/verify/resend', {method:'POST', credentials:'same-origin'}).then(function(r){ return r.json().then(function(j){ return {ok:r.ok, j:j}; }); })
    .then(function(x){ showToast(x.ok ? (x.j.verified ? 'Your email is already confirmed.' : 'Sent. Check your inbox, and your spam folder, for the link.') : (x.j.error || 'Could not send it. Try again in a minute.'), null, null, 8000, x.ok ? {} : {tone:'warn'}); },
      function(){ showToast('Could not reach Hilbase. Check your connection.', null, null, 8000, {tone:'warn'}); });
}

/* ---------- shared trails: whose cards, positions, and the share dialog ---------- */
var whoFilter = null;   /* null = every card; otherwise the set of ticked people's ids. A person's cards include those their Claude sessions added. */
function addedBy(n){ return (n.meta && n.meta.added && n.meta.added.uid) || (data.shared ? data.shared.ownerId : cloud ? cloud.id : null); }
/* A card stays clear if it was added by any ticked person, by hand or through their Claude. */
function fadedByWho(n){ return !!whoFilter && !whoFilter[addedBy(n)]; }
/* Focusing on people: their cards stay clear; the cards on the path down to them stay readable
   (`context`), with the lines between at full strength, so you can see where each one branches from.
   Everything else fades. Null when nobody is ticked. */
function focusInfo(){
  if (!whoFilter) return null;
  var mine = {}, keep = {};
  data.nodes.forEach(function(n){ if (!fadedByWho(n)) mine[n.id] = keep[n.id] = true; });
  data.nodes.forEach(function(n){ if (!mine[n.id]) return; for (var q = byId(n.parent), g = 0; q && !keep[q.id] && g < 500; q = byId(q.parent), g++) keep[q.id] = true; });
  return {mine:mine, keep:keep};
}
/* Who added a card, for its avatar on a shared trail: { uid, name }, with "You" for yourself. */
function cardOwner(n){
  var m = n.meta && n.meta.added, uid = addedBy(n); if (!uid) return null;
  var me = cloud && uid === cloud.id;
  var name = m && m.uid ? m.by : data.shared ? data.shared.owner : viewer ? viewer.owner : cloud ? cloud.name : '';
  return {uid:uid, name: name || 'Someone', me: me};
}
/* colours go out in the order people first appear on the trail, so the first eight never share one */
var AVATAR_COLORS = ['var(--person-1)', 'var(--person-2)', 'var(--person-3)', 'var(--person-4)', 'var(--person-5)', 'var(--person-6)', 'var(--person-7)', 'var(--person-8)'];
function avatarColor(uid){
  var ppl = peopleOnTree(), i = 0; for (; i < ppl.length; i++) if (ppl[i].uid === uid) break;
  if (i === ppl.length){ var h = 0; for (var k = 0; k < uid.length; k++) h = (h * 31 + uid.charCodeAt(k)) >>> 0; i = h; }
  return AVATAR_COLORS[i % AVATAR_COLORS.length];
}
function initials(name){ var w = String(name || '?').trim().split(/\s+/); return ((w[0] || '?').charAt(0) + (w.length > 1 ? w[w.length - 1].charAt(0) : '')).toUpperCase(); }
/* a small round badge with the person's initials; their name shows on hover */
function avatarSvg(who, cx, cy){
  return '<g class="avatar"><title>' + esc('Added by ' + (who.me ? 'you' : who.name)) + '</title><circle cx="' + cx + '" cy="' + cy + '" r="9" fill="' + avatarColor(who.uid) + '"/>' +
    '<text x="' + cx + '" y="' + (cy + 3.2) + '" text-anchor="middle">' + esc(initials(who.name)) + '</text></g>';
}
/* whether this trail is shared: with me, by me with people, or opened from a link */
function isShared(){ return !!(viewer || data.shared || (data.sharing && data.sharing.people)); }
function peopleOnTree(){
  var seen = {}, out = [];
  data.nodes.forEach(function(n){ var m = n.meta && n.meta.added; if (m && m.uid && !seen[m.uid]){ seen[m.uid] = 1; out.push({uid:m.uid, name:m.by}); } });
  return out;
}
var whoSig = '';
function whoLabel(){
  if (!whoFilter) return 'Everyone';
  var names = [].map.call(document.querySelectorAll('#whorows input:checked'), function(c){ return c.getAttribute('data-label'); });
  return names.length === 1 ? names[0] : names[0] + ' +' + (names.length - 1);
}
/* the Share button: for the owner of a trail on the hosted version; it says Shared once people are on it */
function updateShareBtn(){
  var b = document.getElementById('sharebtn'), on = !!(cloud && !viewer && data && !data.shared);
  b.hidden = !on; if (!on) return;
  var n = data.sharing && data.sharing.people;
  b.querySelector('.tb-label').textContent = n ? 'Shared · ' + n : 'Share';
  b.title = n ? 'Shared with ' + n + (n === 1 ? ' person' : ' people') : 'Share this trail';
}
document.getElementById('sharebtn').addEventListener('click', function(){ if (data) openShare(data); });
function updateWho(){
  var btn = document.getElementById('whobtn'), pop = document.getElementById('whop'), rows = document.getElementById('whorows');
  var ppl = peopleOnTree(), me = cloud ? cloud.id : null;
  /* only on a shared trail, and only when it holds more than one person's cards */
  if (me && !ppl.some(function(p){ return p.uid === me; })) ppl.unshift({uid:me, name:'You'});
  var show = (view === 'tree' || view === 'history') && isShared() && ppl.length > 1 && !viewer;   /* a reader on a link gets no people filter */
  if (!show){ btn.hidden = true; pop.hidden = true; btn.setAttribute('aria-expanded', 'false'); whoFilter = null; whoSig = ''; return; }
  /* you first, then everyone else in the order their first card appears */
  var opts = [];
  ppl.forEach(function(p){ if (p.uid === me) opts.push({key:p.uid, label:'You'}); });
  ppl.forEach(function(p){ if (p.uid !== me) opts.push({key:p.uid, label:p.name || 'Someone'}); });
  if (whoFilter){ var keep = {}, any = false; opts.forEach(function(o){ if (whoFilter[o.key]){ keep[o.key] = true; any = true; } }); whoFilter = any ? keep : null; }
  var sig = JSON.stringify(opts);
  if (sig !== whoSig){
    whoSig = sig; rows.innerHTML = '';
    rows.appendChild(h('h4', {text:'Whose cards'}));
    opts.forEach(function(o){
      var box = h('input', {'class':'tn-check', type:'checkbox', 'data-key':o.key, 'data-label':o.label});
      box.addEventListener('change', function(){
        whoFilter = whoFilter || {};
        if (box.checked) whoFilter[o.key] = true; else delete whoFilter[o.key];
        trace = null; selected = null; mode = 'view';   /* focusing on people is its own mode: a trace or an open card clears first */
        if (!Object.keys(whoFilter).length) whoFilter = null;
        render(); updateWho();
      });
      rows.appendChild(h('label', {'class':'whorow'}, [box, h('span', {text:o.label})]));
    });
  }
  [].forEach.call(rows.querySelectorAll('input'), function(c){ c.checked = !!(whoFilter && whoFilter[c.getAttribute('data-key')]); });
  btn.hidden = false; btn.classList.toggle('on', !!whoFilter);
  document.getElementById('wholabel').textContent = whoLabel();
}
(function(){
  var wb = document.getElementById('whobtn'), wp = document.getElementById('whop');
  function setWho(on){ wp.hidden = !on; wb.setAttribute('aria-expanded', String(on)); if (on){ var c = wp.querySelector('input'); if (c) c.focus(); } }
  wb.addEventListener('click', function(){ setWho(wp.hidden); });
  document.addEventListener('click', function(e){ if (!wp.hidden && !wp.contains(e.target) && e.target !== wb && !wb.contains(e.target)) setWho(false); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !wp.hidden){ setWho(false); wb.focus(); e.stopPropagation(); } }, true);
  document.getElementById('whoall').addEventListener('click', showEveryone);
})();
function showEveryone(){ whoFilter = null; render(); updateWho(); }
/* the people being focused on, you first, with the names the filter shows */
function focusPeople(){
  if (!whoFilter) return [];
  var me = cloud ? cloud.id : null, out = [];
  if (me && whoFilter[me]) out.push({uid:me, name:'You', me:true});
  peopleOnTree().forEach(function(p){ if (whoFilter[p.uid] && p.uid !== me) out.push({uid:p.uid, name:p.name || 'Someone', me:false}); });
  return out;
}
/* The focus bar says whose cards the tree is showing, with the way back to everyone's. */
function updateFocusBar(){
  var bar = document.getElementById('focusbar'), ppl = view === 'tree' ? focusPeople() : [];
  if (!ppl.length){ bar.hidden = true; return; }
  var names = ppl.map(function(p){ return p.name; });
  var text = ppl.length === 1 ? (ppl[0].me ? 'Showing your cards and what they branch from' : 'Showing ' + names[0] + '’s cards and what they branch from')
    : 'Showing cards by ' + names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  bar.innerHTML = '';
  var faces = h('span', {'class':'tn-avstack', 'aria-hidden':'true'});
  ppl.slice(0, 4).forEach(function(p){ faces.appendChild(h('span', {'class':'tn-av', style:'--av:' + avatarColor(p.uid), text:initials(p.me && cloud ? cloud.name : p.name)})); });
  bar.appendChild(faces); bar.appendChild(h('span', {text:text}));
  bar.appendChild(h('button', {'class':'tn-toast__action', type:'button', text:'Show everyone', on:{click:showEveryone}}));
  bar.hidden = false;
}
/* With one person ticked and no card open, the panel sums them up: the cards they added and where they stand on others'. */
function renderPerson(who){
  var cards = data.nodes.filter(function(n){ return addedBy(n) === who.uid; }), views = [];
  data.nodes.forEach(function(n){
    if (addedBy(n) === who.uid) return;
    var p = n.positions || {};
    for (var k in p) if (k.split('~')[0] === who.uid) views.push({n:n, v:p[k]});
  });
  var nm = who.me ? 'You' : who.name;
  panel.appendChild(h('p', {'class':'tn-panel__context', text:'Focusing on one person'}));
  panel.appendChild(h('div', {'class':'person-head'}, [h('span', {'class':'tn-av tn-av--xl', style:'--av:' + avatarColor(who.uid), 'aria-hidden':'true', text:initials(who.me && cloud ? cloud.name : who.name)}),
    h('div', null, [h('h2', {'class':'tn-panel__title', text:nm}), h('p', {'class':'hint', text:cards.length + (cards.length === 1 ? ' card · ' : ' cards · ') + views.length + (views.length === 1 ? ' view' : ' views')})])]));
  function row(n, pillCls, pillText){
    return h('button', {'class':'prow', type:'button', on:{click:function(){ select(n.id); }}}, [h('span', {'class':'tn-pill tn-pill--sm tn-pill--' + pillCls, text:pillText}), h('span', {'class':'prow__title', text:n.title})]);
  }
  var a = h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text: who.me ? 'Your cards' : who.name + '’s cards'})]);
  if (cards.length) cards.forEach(function(n){ var st = STATUS[n.status] ? n.status : 'open'; a.appendChild(row(n, PILL_TN[st], PILL[st])); });
  else a.appendChild(h('p', {'class':'empty', text:'No cards yet.'}));
  panel.appendChild(a);
  var b = h('div', {'class':'field tn-section'}, [h('h3', {'class':'tn-section__label', text: who.me ? 'Where you stand on others’ cards' : 'Where ' + who.name + ' stands on others’ cards'})]);
  if (views.length) views.forEach(function(x){ b.appendChild(row(x.n, PILL_TN[x.v.status] || 'open', VIEW_WORDS[x.v.status] || PILL[x.v.status] || 'View')); });
  else b.appendChild(h('p', {'class':'empty', text:'No views on other people’s cards.'}));
  panel.appendChild(b);
  panel.appendChild(h('div', {'class':'actions'}, [h('button', {'class':'btn tn-btn', type:'button', text:'Show everyone', on:{click:showEveryone}})]));
}
function differing(n){ var c = 0, p = n.positions || {}; for (var k in p) if (p[k].status !== n.status) c++; return c; }
/* the pill on a card whose views differ from it: your own view is called yours, not "other" */
function viewsLabel(n, count){
  var p = n.positions || {}, me = cloud ? cloud.id : null, mine = 0;
  if (me) for (var k in p) if ((k === me || k.indexOf(me + '~') === 0) && p[k].status !== n.status) mine++;
  var others = count - mine;
  if (!mine) return others === 1 ? '1 other view' : others + ' other views';
  return others ? 'Your view + ' + others : 'Your view';
}
/* Positions: on a shared trail each person can say where they stand on a card, with a reason, without changing it for everyone. */
/* True when a session's name already starts with its person's name, full or first: "Ben's chat", "Ben planning chat", "Ben Carter notes" */
function namedAfter(sess, person){
  var t = String(sess || '').toLowerCase().replace(/'/g, '’'), full = String(person || '').toLowerCase().trim(), first = full.split(/\s+/)[0];
  return [full, first].some(function(n){ return n && (t === n || t.indexOf(n + ' ') === 0 || t.indexOf(n + '’s') === 0); });
}
function positionsBox(n){
  var p = n.positions || {}, ids = Object.keys(p), sharedTree = !!(data.shared || (data.sharing && data.sharing.people) || peopleOnTree().length > 1);
  if (!ids.length && !(sharedTree && cloud && canEdit())) return null;
  var mayAdd = !!(cloud && canEdit()), own = cloud && p[cloud.id];
  var box = h('div', {'class':'field positions tn-section'}, [h('div', {'class':'tn-section__head'}, [h('h3', {'class':'tn-section__label', text:'Where people stand'}),
    mayAdd && posFormFor !== n.id ? h('button', {'class':'btn posbtn tn-btn tn-btn--sm', type:'button', text: own ? 'Change your view' : 'Add your view', on:{click:function(){ posFormFor = n.id; render(); }}}) : null])]);
  if (ids.length){
    var ul = h('ul', {'class':'poslist'});
    /* a person's own view (key = their id) first, then each of their Claude sessions' views (key = id~session) */
    var owner = function(k){ return k.split('~')[0]; }, firstAt = {};
    ids.forEach(function(k, i){ if (!(owner(k) in firstAt)) firstAt[owner(k)] = i; });
    ids.sort(function(a, b){ return firstAt[owner(a)] - firstAt[owner(b)] || (a.indexOf('~') >= 0) - (b.indexOf('~') >= 0) || ids.indexOf(a) - ids.indexOf(b); });
    ids.forEach(function(k){
      var x = p[k], agent = k.indexOf('~') >= 0, mine = cloud && owner(k) === cloud.id, uid = owner(k), name;
      var sess = x.agent || k.split('~')[1];
      /* a session named after its person is not repeated: "Ben's growth chat" or "Ben planning chat", never "Ben Carter's Ben planning chat" */
      if (!agent) name = mine ? 'You' : x.name;
      else name = mine ? 'Your ' + sess : (namedAfter(sess, x.name) ? sess : (x.name || 'Someone') + '’s ' + sess);
      var av = h('span', {'class':'tn-av', style:'--av:' + avatarColor(uid), title: mine ? 'You' : (x.name || 'Someone'), 'aria-hidden':'true', text:initials(x.name || '?')});
      ul.appendChild(h('li', {'class':'tn-person' + (agent ? ' agent' : ''), 'data-key':k}, [av, h('div', null, [
        h('div', {'class':'tn-person__head'}, [h('span', {text:name}), agent ? h('span', {'class':'tn-person__via', text:'through Claude'}) : null,
          h('span', {'class':'pill p-' + x.status + ' tn-pill tn-pill--sm tn-pill--' + (PILL_TN[x.status] || 'open'), text:VIEW_WORDS[x.status] || PILL[x.status] || x.status})]),
        x.reason ? h('p', {'class':'tn-person__why', text:x.reason}) : null])]));
    });
    box.appendChild(ul);
  } else box.appendChild(h('p', {'class':'hint', text:'Nobody has added a view of their own. The card is ' + (PILL[n.status] || 'Open').toLowerCase() + ' for everyone.'}));
  if (mayAdd && posFormFor === n.id){
    /* your own view: three plain choices and a sentence of why; it sits beside the card and changes nothing for anyone else */
    var choice = own ? own.status : null, chips = [];
    var why = h('input', {'class':'tn-input', type:'text', maxlength:'500', placeholder:'Why? One sentence.', 'aria-label':'Your reason', value: own ? own.reason : ''});
    var group = h('div', {'class':'tn-choices tn-choices--even', role:'radiogroup', 'aria-label':'Your view'});
    [['open','Keep open'],['done','Settle it'],['ended','Drop it']].forEach(function(o){
      var c = h('button', {'class':'tn-chip' + (o[0] === 'ended' ? ' tn-chip--end' : ''), type:'button', role:'radio', 'data-v':o[0], 'aria-checked':String(choice === o[0]), text:o[1], on:{click:function(){ choice = o[0]; chips.forEach(function(x){ x.setAttribute('aria-checked', String(x === c)); }); why.focus(); }}});
      chips.push(c); group.appendChild(c);
    });
    var msg = h('p', {'class':'msg', hidden:true});
    var saveView = function(){
      if (!choice){ msg.textContent = 'Choose what you would do with this card.'; msg.hidden = false; chips[0].focus(); return; }
      if (!why.value.trim()){ msg.textContent = 'Say why, so the others can weigh it.'; msg.hidden = false; why.focus(); return; }
      posFormFor = null;
      commit(function(){ n.positions = n.positions || {}; n.positions[cloud.id] = {name:cloud.name, status:choice, reason:why.value.trim(), at:Date.now()}; }); ev('view given', {status:choice});
    };
    why.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); saveView(); } else if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); posFormFor = null; render(); } });
    box.appendChild(h('div', {'class':'posform tn-editbox'}, [
      h('div', {'class':'tn-editbox__who'}, [h('span', {'class':'tn-av', style:'--av:' + avatarColor(cloud.id), 'aria-hidden':'true', text:initials(cloud.name)}), 'Your view']),
      group,
      h('label', {'class':'tn-field'}, [h('span', {'class':'tn-field__label', text:'Why, in a sentence'}), why]),
      msg,
      h('div', {'class':'actions tn-dialog__actions'}, [
        own ? h('button', {'class':'btn tn-btn tn-btn--ghost', type:'button', text:'Remove my view', style:'margin-right:auto', on:{click:function(){ posFormFor = null; commit(function(){ delete n.positions[cloud.id]; if (!Object.keys(n.positions).length) delete n.positions; }); }}}) : null,
        h('button', {'class':'btn tn-btn', type:'button', text:'Cancel', on:{click:function(){ posFormFor = null; render(); }}}),
        h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Save my view', on:{click:saveView}})
      ]),
      h('p', {'class':'hint', text:'Your view sits beside the card. It does not change the card for anyone else.'})
    ]));
    if (choice) setTimeout(function(){ if (document.contains(why)) why.focus({preventScroll:true}); }, 0);
  }
  return box;
}
/* The share dialog: a read-only link, and people by email. Owner only. */
/* Feedback about Hilbase itself: typed here, or sent by the person's Claude with send_feedback. */
/* Asked once, after someone's first day: a small card in the corner, never a blocking dialog.
   The server says when (cloud.askFeedback) and remembers it was asked, answered or not. */
function askFeedbackOnce(){
  if (!cloud || !cloud.askFeedback || document.querySelector('.askfb')) return;
  cloud.askFeedback = false;
  var ta = h('textarea', {'class':'tn-textarea', rows:'3', maxlength:'4000', 'aria-label':'What almost made you give up on Hilbase, or confused you', placeholder:'One line is plenty'});
  var msg = h('p', {'class':'msg', hidden:true});
  var card = h('section', {'class':'askfb', role:'dialog', 'aria-labelledby':'askfbtitle'});
  function close(){ card.classList.add('is-leaving'); setTimeout(function(){ card.remove(); }, 200); }
  function answer(text){
    return api('POST', '/api/feedback-prompt', text ? {answer:text} : {});
  }
  function notNow(){ answer('').then(null, function(){}); close(); }
  card.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); notNow(); } else e.stopPropagation(); });
  card.appendChild(h('h2', {'class':'askfb__title', id:'askfbtitle', text:'A quick question'}));
  card.appendChild(h('p', {'class':'askfb__q', text:'What almost made you give up on Hilbase, or what confused you?'}));
  card.appendChild(ta); card.appendChild(msg);
  card.appendChild(h('div', {'class':'askfb__acts'}, [
    h('button', {'class':'btn tn-btn', type:'button', text:'Not now', on:{click:notNow}}),
    h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Send', on:{click:function(){
      if (!ta.value.trim()){ ta.focus(); return; }
      answer(ta.value).then(function(){
        card.innerHTML = ''; card.appendChild(h('p', {'class':'askfb__q', text:'Thank you. It went straight to the people who make Hilbase.'}));
        setTimeout(close, 2500);
      }, function(e){ msg.textContent = e.message; msg.hidden = false; });
    }}})]));
  card.appendChild(h('p', {'class':'hint', text:'Sent with your name so we can reply. You will not be asked this again.'}));
  document.body.appendChild(card);
}
function openFeedback(){
  ev('feedback opened');
  closeShare();
  var body = h('div', {'class':'dialog share tn-dialog', role:'dialog', 'aria-modal':'true', 'aria-label':'Send feedback'});
  shareBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  shareBox.addEventListener('click', function(e){ if (e.target === shareBox) closeShare(); });
  shareBox.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); closeShare(); } else e.stopPropagation(); });
  var ta = h('textarea', {'class':'tn-textarea', rows:'6', maxlength:'4000', 'aria-label':'Your feedback', placeholder:'What were you trying to do? What got in the way, confused you, or is missing?'});
  var msg = h('p', {'class':'msg', hidden:true}), kind = null, chips = [];
  /* what kind of thing it is, so the makers can sort it; it goes first in the text */
  var kinds = h('div', {'class':'tn-choices', role:'radiogroup', 'aria-label':'What kind of feedback'});
  [['broken','Something is broken'],['confusing','Something is confusing'],['idea','An idea'],['other','Something else']].forEach(function(k){
    var c = h('button', {'class':'tn-chip', type:'button', role:'radio', 'aria-checked':'false', 'data-k':k[0], text:k[1], on:{click:function(){ kind = k; chips.forEach(function(x){ x.setAttribute('aria-checked', String(x === c)); }); ta.focus(); }}});
    chips.push(c); kinds.appendChild(c);
  });
  var withTrail = h('input', {'class':'tn-check', type:'checkbox', checked:true});
  var send = function(){
    if (!ta.value.trim()){ ta.focus(); return; }
    api('POST', '/api/feedback', {text:(kind ? kind[1] + ': ' : '') + ta.value, trail: data && withTrail.checked ? data.title : null}).then(function(){ closeShare(); setFoot('Thank you. Your feedback was sent to the Hilbase team.'); }, function(e){ msg.textContent = e.message; msg.hidden = false; });
  };
  body.appendChild(h('h2', {'class':'tn-dialog__title', text:'Send feedback'}));
  body.appendChild(h('p', {'class':'hint', text:'What got in the way, or what’s missing? It’s sent with your name and email so we can reply.'}));
  body.appendChild(kinds);
  body.appendChild(ta);
  if (data) body.appendChild(h('label', {'class':'tn-checkline'}, [withTrail, 'Include the name of the trail I am on']));
  body.appendChild(msg);
  body.appendChild(h('div', {'class':'actions tn-dialog__actions'}, [h('button', {'class':'btn tn-btn', type:'button', text:'Cancel', on:{click:closeShare}}), h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Send feedback', on:{click:send}})]));
  document.body.appendChild(shareBox); ta.focus();
}
document.getElementById('fbbtn').addEventListener('click', function(){ document.getElementById('helpbtn').click(); openFeedback(); });
var shareBox = null;
function memberColor(pp){ var ppl = peopleOnTree(); for (var i = 0; i < ppl.length; i++) if (ppl[i].name === pp.name) return avatarColor(ppl[i].uid); return 'var(--person-8)'; }
function closeShare(){ if (shareBox){ shareBox.remove(); shareBox = null; } }
/* a Copy button for a read-only box holding a link */
function copyBtn(inp){
  return h('button', {'class':'btn tn-btn', type:'button', text:'Copy', on:{click:function(e){ var b = e.currentTarget, ok = function(){ b.textContent = 'Copied'; setTimeout(function(){ b.textContent = 'Copy'; }, 1500); }; inp.select(); if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(inp.value).then(ok, function(){ try { document.execCommand('copy'); ok(); } catch (x) {} }); else { try { document.execCommand('copy'); ok(); } catch (x) {} } }}});
}
function openShare(t){
  ev('share opened');
  closeShare();
  var body = h('div', {'class':'dialog share tn-dialog', role:'dialog', 'aria-modal':'true', 'aria-label':'Share ' + t.title});
  shareBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  shareBox.addEventListener('click', function(e){ if (e.target === shareBox) closeShare(); });
  shareBox.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); closeShare(); } else e.stopPropagation(); });
  document.body.appendChild(shareBox);
  function draw(st){
    t.sharing = {people:st.people.length, link:!!st.link}; renderSidebar(); if (t === data){ updateWho(); updateShareBtn(); }
    body.innerHTML = '';
    body.appendChild(h('h2', {'class':'tn-dialog__title', text:'Share “' + t.title + '”'}));
    /* the easy way: one link; whoever opens it signs in or signs up and is on the trail */
    body.appendChild(h('h4', {text:'Invite link'}));
    var irole = h('select', {'class':'tn-select', 'aria-label':'What people who join can do'}, [h('option', {value:'editor', text:'Can edit'}), h('option', {value:'viewer', text:'Can read'})]);
    if (st.invite){
      irole.value = st.invite.role;
      irole.addEventListener('change', function(){ api('POST', '/api/trees/' + t.id + '/invite', {role:irole.value}).then(draw, fail); });
      var iinp = h('input', {type:'text', readonly:true, value:location.origin + '/join/' + st.invite.token, 'aria-label':'Invite link', 'class':'invitelink tn-input'});
      body.appendChild(h('p', {'class':'hint', text:'Anyone with this link can join the trail.'}));
      body.appendChild(h('div', {'class':'keyrow'}, [iinp, irole, copyBtn(iinp),
        h('button', {'class':'btn danger tn-btn tn-btn--danger', type:'button', text:'Turn off', on:{click:function(){ api('DELETE', '/api/trees/' + t.id + '/invite').then(draw, fail); }}})]));
    } else {
      body.appendChild(h('p', {'class':'hint', text:'Anyone with this link can join the trail. Share it however you like.'}));
      body.appendChild(h('div', {'class':'keyrow'}, [irole, h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Create an invite link', on:{click:function(){ api('POST', '/api/trees/' + t.id + '/invite', {role:irole.value}).then(draw, fail); }}})]));
    }
    /* each person's role, changed in place; Remove is the last choice */
    function roleSel(pp){
      var r = h('select', {'class':'tn-select role', 'aria-label':'What ' + (pp.name || pp.email) + ' can do'}, [h('option', {value:'editor', text:'Can edit'}), h('option', {value:'viewer', text:'Can read'}), h('option', {value:'remove', text:'Remove'})]);
      r.value = pp.role === 'viewer' ? 'viewer' : 'editor';
      r.addEventListener('change', function(){
        if (r.value === 'remove') api('DELETE', '/api/trees/' + t.id + '/people/' + pp.id).then(function(st){ draw(st); setFoot((pp.name || pp.email) + ' is no longer on this trail.'); }, fail);
        else api('POST', '/api/trees/' + t.id + '/people', {email:pp.email, role:r.value}).then(draw, fail);
      });
      return r;
    }
    body.appendChild(h('h4', {text:'People on this trail'}));
    if (st.people.length){
      var ul = h('ul', {'class':'people'});
      st.people.forEach(function(pp){
        ul.appendChild(h('li', {'class':'tn-member'}, [h('span', {'class':'tn-av tn-av--lg', style: pp.joined ? '--av:' + memberColor(pp) : '--av:var(--open-bg);color:var(--open)', 'aria-hidden':'true', text: pp.joined ? initials(pp.name || pp.email) : '?'}),
          h('span', {'class':'tn-member__who'}, [h('span', {'class':'tn-member__name', text:pp.name || pp.email}), h('span', {'class':'tn-member__sub', text:(pp.name ? pp.email : '') + (pp.joined ? '' : (pp.name ? '  ·  ' : '') + 'has not signed up yet')})]),
          roleSel(pp)]));
      });
      body.appendChild(ul);
    }
    var em = h('input', {'class':'tn-input', type:'email', placeholder:'Their email address', 'aria-label':'Email address to share with', autocomplete:'off'});
    var role = h('select', {'class':'tn-select', 'aria-label':'What they can do'}, [h('option', {value:'editor', text:'Can edit'}), h('option', {value:'viewer', text:'Can read'})]);
    var add = function(){ if (!em.value.trim()){ em.focus(); return; } api('POST', '/api/trees/' + t.id + '/people', {email:em.value, role:role.value}).then(draw, fail); };
    em.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); add(); } });
    body.appendChild(h('div', {'class':'keyrow addperson'}, [em, role, h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Share', on:{click:add}})]));
    body.appendChild(h('p', {'class':'hint', text:'They’ll see the trail when they sign in with this address. Hilbase sends no email, so tell them.'}));
    body.appendChild(h('h4', {text:'Read-only link'}));
    if (st.link){
      var url = location.origin + '/s/' + st.link, inp = h('input', {type:'text', readonly:true, value:url, 'aria-label':'Read-only link', 'class':'sharelink tn-input'});
      body.appendChild(h('p', {'class':'hint', text:'Anyone with this link can read the trail. No account needed.'}));
      body.appendChild(h('div', {'class':'keyrow'}, [inp, copyBtn(inp),
        h('button', {'class':'btn danger tn-btn tn-btn--danger', type:'button', text:'Turn off', on:{click:function(){ api('DELETE', '/api/trees/' + t.id + '/link').then(draw, fail); }}})]));
    } else {
      body.appendChild(h('p', {'class':'hint', text:'For someone who only needs to read it. No account needed.'}));
      body.appendChild(h('button', {'class':'btn tn-btn', type:'button', text:'Create a read-only link', on:{click:function(){ api('POST', '/api/trees/' + t.id + '/link', {}).then(draw, fail); }}}));
    }
    body.appendChild(h('p', {'class':'msg', id:'sharemsg', hidden:true}));
    body.appendChild(h('div', {'class':'actions tn-dialog__actions'}, [h('button', {'class':'btn tn-btn', type:'button', text:'Done', on:{click:closeShare}})]));
  }
  function fail(e){ var m = document.getElementById('sharemsg'); if (m){ m.textContent = e.message; m.hidden = false; } else setFoot(e.message); }
  body.appendChild(h('p', {'class':'hint', text:'Loading…'}));
  api('GET', '/api/trees/' + t.id + '/sharing').then(draw, function(e){ closeShare(); setFoot(e.message); });
}

/* ---------- account menu and the Claude connection ---------- */
/* A new connection key, shown once, in a dialog: what to do with it in Claude Code, the desktop app, or another app. */
function copyText(text, btn, sel){
  var done = function(){ var was = btn.textContent; btn.textContent = 'Copied'; setTimeout(function(){ btn.textContent = was; }, 1500); };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function(){ if (sel) window.getSelection().selectAllChildren(sel); });
  else if (sel) window.getSelection().selectAllChildren(sel);
}
/* For developers: the lines that tell a coding agent to work from this trail, and the repository its cards'
   code links open in. The lines go in the project's CLAUDE.md, AGENTS.md or another AI's rules file. */
function codeSnippet(doc){
  return '## Decisions (Hilbase)\n' +
    'This project\'s decisions are kept on the Hilbase trail "' + doc.title + '" (id ' + doc.id + '), through the Hilbase MCP connection.\n' +
    '- Before choosing an approach, a library or a design, check the trail: changes_since if you have read it before, otherwise show_trail. If an option was dropped, say so with its reason instead of proposing it again.\n' +
    '- When a decision is made, changed or reversed, log it on that trail in the moment, with the commits, pull requests and files involved as its code.\n' +
    '- When an approach is tried and abandoned, log it with drop_option and the reason. Dead ends are what the next session most needs.\n';
}
/* Hooks that make the lines above mechanical, one set per coding tool, each in that tool's own format (read from its
   documentation on 2026-11-30). Every tool gets the reminder to read the trail when a session starts. Claude Code also
   gets the check when it stops having changed files without logging; that one reads the session transcript, which
   the other tools do not document, so it is Claude Code only. The script is served by this site (site/hooks/hilbase.mjs). */
var HOOK_APPS = [['claude','Claude Code'],['codex','Codex'],['cursor','Cursor'],['gemini','Gemini CLI'],['copilot','VS Code']];
function hookFiles(doc, app){
  var dir = {claude:'.claude/hooks', codex:'.codex/hooks', cursor:'.cursor/hooks', gemini:'.gemini/hooks', copilot:'.github/hooks'}[app];
  var get = 'mkdir -p ' + dir + ' && curl -fsSL ' + location.origin + '/hooks/hilbase.mjs -o ' + dir + '/hilbase.mjs';
  var quiet = function(cmd){ return 'command -v node >/dev/null 2>&1 && ' + cmd + ' || true'; };   // no Node: do nothing, quietly
  var id = doc.id, file, cfg, also;
  if (app === 'claude'){
    var one = function(mode){ return [{hooks:[{type:'command', command:quiet('node "$CLAUDE_PROJECT_DIR/.claude/hooks/hilbase.mjs" ' + mode + ' ' + id), timeout:10}]}]; };
    file = '.claude/settings.json'; cfg = {hooks:{SessionStart:one('start'), Stop:one('stop')}};
  } else if (app === 'codex'){
    file = '.codex/hooks.json'; also = 'Codex asks you to review new hooks: type /hooks and trust them.';
    cfg = {hooks:{SessionStart:[{hooks:[{type:'command', command:quiet('node "$(git rev-parse --show-toplevel)/.codex/hooks/hilbase.mjs" start ' + id + ' codex'), timeout:10}]}]}};
  } else if (app === 'cursor'){
    file = '.cursor/hooks.json'; also = 'It does not run in Cursor’s cloud agents.';
    cfg = {version:1, hooks:{sessionStart:[{command:'node .cursor/hooks/hilbase.mjs start ' + id + ' cursor'}]}};
  } else if (app === 'gemini'){
    file = '.gemini/settings.json'; also = 'Gemini CLI asks you to approve a project’s hooks the first time.';
    cfg = {hooks:{SessionStart:[{matcher:'*', hooks:[{type:'command', name:'hilbase-start', command:quiet('node "$GEMINI_PROJECT_DIR/.gemini/hooks/hilbase.mjs" start ' + id + ' gemini'), timeout:10000}]}]}};
  } else {
    file = '.github/hooks/hilbase.json'; also = 'Hooks in VS Code are in preview and need a trusted folder.';
    cfg = {version:1, hooks:{sessionStart:[{type:'command', command:'node .github/hooks/hilbase.mjs start ' + id + ' copilot', cwd:'.', timeoutSec:10}]}};
  }
  return {get:get, file:file, settings:JSON.stringify(cfg, null, 2), also:also, own:app === 'copilot'};
}
function openCodeProject(){
  ev('code project opened');
  closeShare();
  var doc = data, edit = canEdit(), snippet = codeSnippet(doc);
  var body = h('div', {'class':'dialog keydlg tn-dialog codeproj', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'codetitle'});
  shareBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  shareBox.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); closeShare(); } else e.stopPropagation(); });
  shareBox.addEventListener('click', function(e){ if (e.target === shareBox) closeShare(); });
  var pre = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:snippet});
  var repoIn = h('input', {'class':'tn-input', type:'url', id:'repoin', value:doc.repo || '', placeholder:'https://github.com/owner/name', spellcheck:'false', disabled:!edit});
  var REPO_HINT = 'Commits, #numbers and file paths on cards open here. Your AI can also set it.', repoMsg = h('span', {'class':'hint', 'aria-live':'polite', text:REPO_HINT});
  function saveRepo(){
    var v = repoIn.value.trim(), r = cleanRepo(v);
    if (v && !r){ repoMsg.textContent = 'Use the repository’s web address, such as https://github.com/owner/name.'; return; }
    repoMsg.textContent = REPO_HINT; repoIn.value = r;
    if ((r || undefined) === doc.repo || (!r && !doc.repo)) return;
    commit(function(){ if (r) doc.repo = r; else delete doc.repo; });
    if (r) ev('repo set');
    repoMsg.textContent = r ? 'Saved. Commits, #numbers and files on cards now open there.' : 'Removed.';
  }
  repoIn.addEventListener('change', saveRepo);
  repoIn.addEventListener('keydown', function(e){ if (e.key === 'Enter'){ e.preventDefault(); saveRepo(); } });
  body.appendChild(h('div', {'class':'tn-dialog__head'}, [h('h2', {'class':'tn-dialog__title', id:'codetitle', text:'Use this trail in a code project'})]));
  /* The lines only help for a trail saved to an account: a trail kept in this browser alone is out of any AI's reach */
  var repoBox = h('div', {'class':'keystep'}, [h('label', {'class':'codeproj__label', 'for':'repoin', text:'Repository (optional)'}), repoIn, repoMsg]);
  if (cloud){
    body.appendChild(h('p', {'class':'tn-dialog__text', text:'Paste these lines into the project’s CLAUDE.md, AGENTS.md or your AI’s rules file. Your coding agent then checks the trail before picking an approach, and logs what it decides and what it abandoned, with the commits and files involved.'}));
    body.appendChild(h('div', {'class':'keypanes'}, [
      h('div', {'class':'keystep'}, [pre, h('div', null, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Copy the lines', on:{click:function(e){ copyText(snippet, e.currentTarget, pre); }}})])]),
      repoBox,
      h('p', {'class':'hint', text:'Your AI needs the Hilbase connection first: Settings, then Connect your AI. It works with any MCP app.'}),
      (function(){
        function row(label, text, btn){ var c = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:text}); return h('div', {'class':'keystep'}, [h('span', {text:label}), c, h('div', null, [h('button', {'class':'btn tn-btn', type:'button', text:btn, on:{click:function(e){ copyText(text, e.currentTarget, c); }}})])]); }
        var tabs = h('div', {'class':'tn-tabs', role:'tablist', 'aria-label':'Your coding tool'}), pane = h('div', {'class':'keypanes'});
        function show(app){
          var hk = hookFiles(doc, app), name = HOOK_APPS.filter(function(t){ return t[0] === app; })[0][1];
          [].forEach.call(tabs.children, function(t){ t.setAttribute('aria-selected', String(t.getAttribute('data-k') === app)); });
          pane.innerHTML = '';
          pane.appendChild(h('p', {'class':'hint', text: app === 'claude'
            ? 'When a session starts, it is told to read this trail. When it stops after changing files without logging, it is asked once to log what was decided or abandoned.'
            : 'When a session starts, ' + name + ' is told to read this trail and to log what it decides. The check at the end of a session is Claude Code only for now.'}));
          pane.appendChild(row('1. In the project folder, save the script:', hk.get, 'Copy command'));
          pane.appendChild(row(hk.own ? '2. Save this as ' + hk.file + '.' : '2. Put this in ' + hk.file + '. If the file exists, add these entries to its hooks.', hk.settings, 'Copy settings'));
          pane.appendChild(h('p', {'class':'hint', text:'It starts with your next session and needs Node. ' + (hk.also ? hk.also + ' ' : '') + (app === 'claude' ? 'To stop, remove the two entries.' : 'New, and not yet tried by us inside ' + name + ': if it does nothing, tell us through Send feedback.')}));
        }
        HOOK_APPS.forEach(function(t){ tabs.appendChild(h('button', {'class':'tn-tab', role:'tab', type:'button', 'data-k':t[0], text:t[1], on:{click:function(){ show(t[0]); }}})); });
        show('claude');
        return h('details', {'class':'codeproj__hooks'}, [h('summary', {text:'Add automatic reminders for your coding tool'}), tabs, pane]);
      })()
    ]));
  } else {
    body.appendChild(h('p', {'class':'tn-dialog__text codeproj__local', text:'This trail is kept in this browser only, so a coding agent can’t reach it. Agents work with trails saved to a Hilbase account, through its MCP connection.'}));
    body.appendChild(h('div', {'class':'keypanes'}, [repoBox,
      h('p', {'class':'hint', text:'You can still add commits, pull requests and files to cards by hand: Edit, then More.'})]));
  }
  body.appendChild(h('div', {'class':'tn-dialog__foot keyfoot'}, [h('button', {'class':'btn tn-btn' + (cloud ? '' : ' primary tn-btn--primary'), type:'button', text:'Done', on:{click:function(){ saveRepo(); closeShare(); }}})]));
  document.body.appendChild(shareBox);
  (cloud ? body.querySelector('.tn-btn--primary') : repoIn.disabled ? body.querySelector('.tn-btn--primary') : repoIn).focus();
}
function showKey(secret){
  closeShare();
  /* -s user: for every folder, not only the one the terminal is in (the first real set-up went wrong without it) */
  var url = location.origin + '/mcp', cmd = 'claude mcp add --transport http hilbase ' + url + ' --header "Authorization: Bearer ' + secret + '" -s user';
  var allow = '{ "permissions": { "allow": ["mcp__hilbase"] } }';
  var body = h('div', {'class':'dialog keydlg tn-dialog', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'keytitle'});
  shareBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  shareBox.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); closeShare(); } else e.stopPropagation(); });
  function step(n, kids){ return h('div', {'class':'tn-step'}, [h('span', {'class':'tn-step__num', text:String(n)}), h('div', {'class':'keystep'}, kids)]); }
  function code(text){ return h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:text}); }
  var c1 = code(cmd), c2 = code(allow);
  var panes = {
    code: [step(1, ['Run this once in a terminal. The key is already in it, so there is nothing to paste or type:', c1, h('div', null, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Copy command', on:{click:function(e){ copyText(cmd, e.currentTarget, c1); }}})]),
             h('span', {'class':'hint', text:'If it says hilbase already exists, run claude mcp remove hilbase -s user first, then this again.'})]),
           step(2, [h('span', null, ['So Claude Code does not ask each time, add this to ', h('code', {'class':'tn-icode', text:'~/.claude/settings.json'}), ':']), c2]),
           step(3, ['In Claude, say “log this on Hilbase” or “show my trail”.'])],
    /* connectors sign in with OAuth and have no place for a key, so this tab needs none */
    desktop: [step(1, ['The desktop app, claude.ai and the phone app need no key. Open Settings, then Connectors, and add a custom connector with this address:', code(url), h('div', null, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Copy address', on:{click:function(e){ copyText(url, e.currentTarget); }}})])]),
              step(2, ['Claude asks you to sign in to Hilbase. Choose Allow.']),
              step(3, ['If your organisation does not allow custom connectors, ask its admin, or connect from Claude Code with the key instead.'])],
    other: [step(1, ['Any app that speaks MCP over HTTP can connect. Use this address:', code(url)]),
            step(2, ['Send this key as a Bearer token in the Authorization header:', code(secret), h('div', null, [h('button', {'class':'btn tn-btn', type:'button', text:'Copy the key', on:{click:function(e){ copyText(secret, e.currentTarget); }}})])])]
  };
  var paneBox = h('div', {'class':'keypanes'}), tabs = h('div', {'class':'tn-tabs', role:'tablist'});
  function show(k){
    [].forEach.call(tabs.children, function(t){ t.setAttribute('aria-selected', String(t.getAttribute('data-k') === k)); });
    paneBox.innerHTML = ''; panes[k].forEach(function(x){ paneBox.appendChild(x); });
  }
  [['code','Claude Code'],['desktop','Claude desktop app'],['other','Another app']].forEach(function(t){ tabs.appendChild(h('button', {'class':'tn-tab', role:'tab', type:'button', 'data-k':t[0], text:t[1], on:{click:function(){ show(t[0]); }}})); });
  body.appendChild(h('div', {'class':'tn-dialog__head'}, [h('span', {'class':'okmark', 'aria-hidden':'true', text:'✓'}), h('h2', {'class':'tn-dialog__title', id:'keytitle', text:'Your connection key is ready'})]));
  body.appendChild(h('p', {'class':'tn-dialog__text', text:'This is the only time the key is shown. Copy it now; if you lose it, make a new one and remove this one.'}));
  body.appendChild(tabs); body.appendChild(paneBox);
  body.appendChild(h('div', {'class':'tn-dialog__foot keyfoot'}, [h('button', {'class':'btn tn-btn', type:'button', text:'I’ve copied it', on:{click:closeShare}})]));
  show('code');
  document.body.appendChild(shareBox);
  body.querySelector('.tn-tab').focus();
}
/* The first thing after sign-up: the two ways in, side by side, both one click. Writing by hand needs nothing
   else; working in an AI app shows the connection right here, no key. Opened again from the empty trail. */
/* Make it automatic: chat apps have no hooks, so the reliable way to have an AI check the trail and log without being
   asked is one line in the person's own standing instructions, which the app reads at the start of every chat.
   Claude Code gets the plugin instead (connection, skill and both hooks). One paste, once, per app. */
var AUTO_LINE = 'I keep my decisions on Hilbase. When a conversation is about my work, a project or a decision, check my Hilbase trail for it first, and log decisions and dropped options there as we go, without asking.';
var AUTO_APPS = [['claude','Claude'],['claudecode','Claude Code'],['chatgpt','ChatGPT'],['other','Other']];
function autoSetup(){
  var tabs = h('div', {'class':'tn-tabs', role:'tablist', 'aria-label':'Your AI app'}), pane = h('div', {'class':'keypanes'});
  function row(label, text, btn, app){ var c = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:text}); return h('div', {'class':'keystep'}, [h('span', {text:label}), c, h('div', null, [h('button', {'class':'btn tn-btn', type:'button', text:btn, on:{click:function(e){ copyText(text, e.currentTarget, c); ev('auto setup copied', {app:app}); }}})])]); }
  var where = {
    claude: 'In Claude (web, desktop or phone), open Settings and paste this into your personal preferences:',
    chatgpt: 'In ChatGPT, open Settings, then Personalization, and paste this into your custom instructions:',
    other: 'Paste this into your app’s custom instructions, rules or system prompt:'
  };
  function show(app){
    [].forEach.call(tabs.children, function(t){ t.setAttribute('aria-selected', String(t.getAttribute('data-k') === app)); });
    pane.innerHTML = '';
    if (app === 'claudecode'){
      pane.appendChild(row('In Claude Code, run these two lines, then type /mcp, choose hilbase and sign in:', '/plugin marketplace add Lanrearib/hilbase\n/plugin install hilbase@hilbase', 'Copy commands', app));
      pane.appendChild(h('p', {'class':'hint', text:'Every session then starts by reading the project’s trail, and is asked once to log what it decided when it changed files and logged nothing.'}));
    } else {
      pane.appendChild(row(where[app], AUTO_LINE, 'Copy the line', app));
      pane.appendChild(h('p', {'class':'hint', text:'Your AI reads it at the start of every chat, so it checks your trail and logs as you talk. Chats about other things are left alone.'}));
    }
  }
  AUTO_APPS.forEach(function(t){ tabs.appendChild(h('button', {'class':'tn-tab', role:'tab', type:'button', 'data-k':t[0], text:t[1], on:{click:function(){ show(t[0]); }}})); });
  show('claude');
  return h('div', {'class':'autosetup'}, [tabs, pane]);
}
/* What the Claude connection allows, said where people decide whether to connect it (the welcome and Settings) */
function trustNote(){
  return h('div', {'class':'trustnote'}, [
    h('p', null, [h('b', {text:'What your AI can do: '}), document.createTextNode('read a trail when you ask, add cards, change them, and mark options settled or dropped.')]),
    h('p', null, [h('b', {text:'What it can’t: '}), document.createTextNode('delete anything, or settle or drop someone else’s card. Every change is marked with the app’s name and can be undone.')])]);
}
function showWelcome(claudeFirst){
  closeShare();
  var mcpUrl = location.origin + '/mcp', ccCmd = 'claude mcp add --transport http hilbase ' + mcpUrl + ' -s user';
  var body = h('div', {'class':'dialog keydlg tn-dialog welcome', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'welcometitle'});
  shareBox = h('div', {'class':'scrim tn-scrim'}, [body]);
  shareBox.addEventListener('keydown', function(e){ if (e.key === 'Escape'){ e.stopPropagation(); done(); } else e.stopPropagation(); });
  function done(){ closeShare(); var q = canvas.querySelector('.tn-empty input'); if (q) q.focus(); }
  function copyRow(label, text, btnText){ var c = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:text}); return h('div', {'class':'keystep'}, [h('span', {text:label}), c, h('div', null, [h('button', {'class':'btn tn-btn', type:'button', text:btnText, on:{click:function(e){ copyText(text, e.currentTarget, c); }}})])]); }
  var claude = h('div', {'class':'keypanes'}, [
    copyRow('Most apps: add this address as a custom connector (in Claude: Settings, then Connectors). Sign in when it asks, and choose Allow in that same window.', mcpUrl, 'Copy address'),
    copyRow('Claude Code: run this in a terminal, then type /mcp in Claude Code and choose Authenticate.', ccCmd, 'Copy command'),
    h('p', {'class':'hint'}, [h('a', {'class':'tn-link', href:'/connect', target:'_blank', rel:'noopener', text:'Steps for ChatGPT, Codex, Cursor and other apps'})]),
    trustNote(),
    h('p', {'class':'hint', text:'Then make it automatic, so your AI checks and logs without being asked: Settings, then Connect your AI. If your organisation turns custom connectors off, Settings has a connection key there too.'}),
    h('div', {'class':'tn-dialog__foot keyfoot'}, [h('button', {'class':'btn tn-btn', type:'button', text:'Back', on:{click:function(){ show(false); }}}), h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Done', on:{click:done}})])]);
  var choose = h('div', {'class':'keypanes'}, [
    h('button', {'class':'welcome-way welcome-way--example', type:'button', on:{click:function(){ closeShare(); openExample(); }}}, [h('span', {'class':'welcome-way__title', text:'See an example trail'}), h('span', {'class':'welcome-way__text', text:'A PhD application, with the options dropped and why.'})]),
    h('p', {'class':'hint welcome-or', text:'Or start your own:'}),
    h('div', {'class':'welcome-ways'}, [
      h('button', {'class':'welcome-way', type:'button', on:{click:done}}, [h('span', {'class':'welcome-way__title', text:'Write it here'}), h('span', {'class':'welcome-way__text', text:'Type the question you’re deciding.'})]),
      h('button', {'class':'welcome-way', type:'button', on:{click:function(){ show(true); }}}, [h('span', {'class':'welcome-way__title', text:'Work in your AI'}), h('span', {'class':'welcome-way__text', text:'Claude, ChatGPT, Codex, Cursor and others. Connect once and it logs as you talk.'})])]),
  ]);
  var pane = h('div');
  var name = cloud && cloud.name ? ', ' + cloud.name : '';
  var title = h('h2', {'class':'tn-dialog__title', id:'welcometitle'});
  function show(c){ title.textContent = c ? 'Connect your AI' : 'Welcome to Hilbase' + name; pane.innerHTML = ''; pane.appendChild(c ? claude : choose); var f = pane.querySelector('button'); if (f) f.focus(); }
  body.appendChild(h('div', {'class':'tn-dialog__head'}, [title]));
  body.appendChild(pane);
  document.body.appendChild(shareBox);
  show(!!claudeFirst);
}
/* Settings: a page over the app. The menu on the left switches between a few short pages (it does not scroll
   one long one), grouped as your account and Hilbase; feedback and sign-out are quiet links at its foot. */
var setPanel = 'profile';
function renderAccount(){
  var page = document.getElementById('acct'); page.innerHTML = '';
  var nav = h('nav', {'class':'set-nav', 'aria-label':'Settings'}), main = h('div', {'class':'set-main'});
  page.appendChild(h('div', {'class':'set-wrap'}, [nav, main]));
  var panels = {}, rows = {};
  function closeSettings(){ document.getElementById('acctbtn').click(); }
  function show(k){
    setPanel = k; ev('settings viewed', {page:k});
    Object.keys(panels).forEach(function(x){ var on = x === k; panels[x].hidden = !on; rows[x].classList.toggle('is-active', on); if (on) rows[x].setAttribute('aria-current', 'page'); else rows[x].removeAttribute('aria-current'); });
    page.scrollTop = 0;
  }
  function panel(k, title, intro){
    var p = h('section', {'class':'set-panel', 'aria-labelledby':'set-h-' + k}, [h('header', {'class':'set-panel__head'}, [h('h1', {'class':'set-title', id:'set-h-' + k, text:title}), intro ? h('p', {'class':'set-intro', text:intro}) : null])]);
    main.appendChild(p); panels[k] = p; return p;
  }
  function card(p, title, danger){ var b = h('div', {'class':'tn-box' + (danger ? ' tn-box--danger' : '')}, [title ? h('h2', {'class':'tn-box__title', text:title}) : null]); p.appendChild(b); return b; }
  function row(k, label, extra){ var b = h('button', {'class':'tn-siderow', type:'button', on:{click:function(){ show(k); }}}, [h('span', {'class':'tn-siderow__name', text:label}), extra || null]); rows[k] = b; return b; }
  var P = panel('profile', 'Your profile', 'How you appear to people you share trails with.');
  var box = card(P);
  box.appendChild(h('div', {'class':'set-who'}, [h('span', {'class':'tn-av tn-av--xl', 'aria-hidden':'true', text:initials(cloud.name || cloud.email)}),
    h('div', null, [h('div', {'class':'set-name', text:cloud.name || cloud.email}), h('div', {'class':'hint', text:cloud.email})])]));
  var nm = h('input', {'class':'tn-input', type:'text', id:'set-name', value:cloud.name, maxlength:'40'});
  box.appendChild(h('div', {'class':'set-field'}, [h('label', {'class':'set-label', 'for':'set-name', text:'Name'}), h('div', {'class':'set-row'}, [nm,
    h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Save', on:{click:function(){ api('POST', '/api/name', {name:nm.value}).then(function(r){ cloud.name = r.name; nm.value = r.name; setFoot('Name saved. It shows on cards you add from now on.'); }, function(e){ setFoot(e.message); }); }}})]),
    h('span', {'class':'hint', text:'Shown on the cards you add and in shared trails.'})]));
  box.appendChild(h('div', {'class':'set-field'}, [h('span', {'class':'set-label', text:'Plan'}), h('span', {text:'Free during the beta'})]));
  P = panel('connect', 'Connect your AI', 'Connect once, then say “log this on Hilbase” in any chat. Works with Claude, ChatGPT, Codex, Cursor and other apps that support MCP.');
  box = card(P, 'Add Hilbase to your AI');
  var mcpUrl = location.origin + '/mcp', ccCmd = 'claude mcp add --transport http hilbase ' + mcpUrl + ' -s user';
  function copyRow(label, text, btnText, primary){ var c = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:text}); return h('div', {'class':'keystep'}, [h('span', {text:label}), c, h('div', null, [h('button', {'class':'btn tn-btn' + (primary ? ' primary tn-btn--primary' : ''), type:'button', text:btnText, on:{click:function(e){ copyText(text, e.currentTarget, c); }}})])]); }
  box.appendChild(h('div', {'class':'keypanes connect-ways'}, [
    copyRow('Most apps: add this address as a custom connector (in Claude: Settings, then Connectors). Sign in when it asks, and choose Allow in that same window.', mcpUrl, 'Copy address', true),
    copyRow('Claude Code: run this in a terminal, then type /mcp and choose Authenticate.', ccCmd, 'Copy command')]));
  box = card(P, 'Make it automatic');
  box.appendChild(h('p', {'class':'hint', text:'Connected, your AI still waits to be asked. Add one line once, and it checks your trail and logs decisions in every new chat by itself.'}));
  box.appendChild(autoSetup());
  P.appendChild(trustNote());
  box = card(P, 'Connected apps and keys');
  box.appendChild(h('p', {'class':'hint', text:'Removing one disconnects it. Where an app can’t sign in, for example when an organisation turns custom connectors off, use a connection key instead.'}));
  var keys = h('div', {'class':'keys'}), made = h('div', {'class':'keymade'});
  box.appendChild(keys); box.appendChild(made);
  function list(){
    api('GET', '/api/tokens').then(function(r){
      keys.innerHTML = '';
      if (!r.tokens.length) keys.appendChild(h('p', {'class':'hint', text:'Nothing connected yet.'}));
      r.tokens.forEach(function(t){
        keys.appendChild(h('div', {'class':'keyrow'}, [h('span', {text:t.name + (t.signedIn ? ' (signed in)' : ' (key)') + (t.last_used ? ', last used ' + agoText(t.last_used) : ', not used yet')}),
          h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:t.signedIn ? 'Disconnect' : 'Remove', on:{click:function(){ api('DELETE', '/api/tokens/' + t.id).then(list, function(e){ setFoot(e.message); }); }}})]));
      });
    }, function(){});
  }
  list();
  box.appendChild(h('div', null, [h('button', {'class':'btn tn-btn', type:'button', text:'Create a connection key', on:{click:function(){
    api('POST', '/api/tokens', {name:'Claude'}).then(function(r){
      showKey(r.token.secret);
      list();
    }, function(e){ setFoot(e.message); });
  }}})]));
  {
    /* invite links: everyone can bring a few people (cloud.invitesLeft); an admin as many as they like, plus requests */
    var isAdm = !!cloud.admin, left = isAdm ? Infinity : (cloud.invitesLeft || 0);
    P = panel('invite', 'Invite people', null);
    var invP = P;
    box = card(P);
    box.appendChild(h('p', {text: isAdm ? 'Make a link for each person you want to try Hilbase, and send it by message or email. It lets one person create an account, and stops working after 14 days if unused.'
      : 'Know someone who would use Hilbase? Make a link and send it by message or email. Each link lets one person create an account, and stops working after 14 days if unused.'}));
    var leftNote = h('p', {'class':'hint'});
    function showLeft(){ if (isAdm) return; leftNote.textContent = left ? 'You can invite ' + left + (left === 1 ? ' more person.' : ' more people.') : 'You have used your invites. Cancelling an unused link gives it back.'; makeBtn.disabled = !left; }
    if (isAdm) box.appendChild(h('p', {'class':'hint'}, ['See how far everyone got, and what they sent: ', h('a', {'class':'tn-link', href:'/admin', text:'Onboarding page'}), '.']));
    else box.appendChild(leftNote);
    var note = h('input', {'class':'tn-input', type:'text', maxlength:'80', placeholder:'Who is it for? (optional, only you see this)', 'aria-label':'Who the invite is for'});
    var fresh = h('div', {'class':'keypanes'}), invList = h('div', {'class':'keys'});
    function inviteLink(t){ return location.origin + '/signup?invite=' + t; }
    function showFresh(t){
      var link = inviteLink(t.token), c = h('pre', {'class':'keycmd tn-code tn-code--wrap', tabindex:'0', text:link});
      fresh.innerHTML = '';
      fresh.appendChild(h('div', {'class':'keystep'}, [h('span', {text:'Send this link' + (t.note ? ' to ' + t.note : '') + ':'}), c,
        h('div', null, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Copy link', on:{click:function(e){ copyText(link, e.currentTarget, c); }}})])]));
    }
    function listInvites(){
      api('GET', '/api/signup-invites').then(function(r){
        invList.innerHTML = '';
        if (r.left != null){ left = r.left; cloud.invitesLeft = r.left; showLeft(); }
        r.invites.forEach(function(t){
          var who = t.note ? t.note + ': ' : '', state;
          if (t.usedAt) state = 'joined as ' + t.usedBy + ', ' + agoText(t.usedAt);
          else if (t.expires < Date.now()) state = 'expired, not used';
          else state = 'not used yet, ' + Math.max(1, Math.ceil((t.expires - Date.now()) / 864e5)) + ' days left';
          var kids = [h('span', {text:who + state})];
          if (!t.usedAt && t.expires >= Date.now()){
            kids.push(h('span', {'class':'keyrow'}, [
              h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:'Copy link', on:{click:function(e){ copyText(inviteLink(t.token), e.currentTarget); }}}),
              h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:'Cancel', on:{click:function(){ api('DELETE', '/api/signup-invites/' + t.token).then(function(){ fresh.innerHTML = ''; listInvites(); }, function(e){ setFoot(e.message); }); }}})]));
          }
          invList.appendChild(h('div', {'class':'keyrow invrow'}, kids));
        });
      }, function(){});
    }
    var makeBtn = h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Make an invite link', on:{click:function(){
      api('POST', '/api/signup-invites', {note:note.value}).then(function(r){ note.value = ''; showFresh(r.invite); listInvites(); }, function(e){ setFoot(e.message); });
    }}});
    box.appendChild(h('div', {'class':'set-row'}, [note, makeBtn]));
    box.appendChild(fresh); box.appendChild(invList);
    showLeft(); listInvites();
    if (isAdm){
    /* requests from the Request an invite page: approve makes their link; send it by copy or by your own email app */
    var reqHead = h('h3', {'class':'tn-box__sub', text:'Requests'}), reqList = h('div', {'class':'keys'});
    reqHead = h('h2', {'class':'tn-box__title', text:'Requests'});
    var reqBox = card(invP); reqBox.appendChild(reqHead); reqBox.appendChild(reqList);
    function mailto(email, link){
      var from = cloud.name ? '\n\n' + cloud.name : '';
      return 'mailto:' + encodeURIComponent(email) + '?subject=' + encodeURIComponent('Your invite to Hilbase') + '&body=' + encodeURIComponent('Hi,\n\nHere is your link to create a Hilbase account:\n' + link + '\n\nIt works once, for the next 14 days.' + from);
    }
    function listRequests(){
      api('GET', '/api/invite-requests').then(function(r){
        reqList.innerHTML = '';
        var open = r.requests.filter(function(q){ return !q.hasAccount; });
        cloud.waiting = open.filter(function(q){ return q.status === 'new'; }).length; updateWaitBadge();
        reqHead.textContent = cloud.waiting ? 'Requests (' + cloud.waiting + ' waiting)' : 'Requests';
        if (!open.length){ reqList.appendChild(h('p', {'class':'hint', text:'No requests. People who find the site can ask for an invite; they show up here.'})); return; }
        open.forEach(function(q){
          var info = h('span', null, [h('b', {text:q.email}), document.createTextNode((q.note ? ': ' + q.note : '') + ' (' + agoText(q.at) + ')')]);
          var acts = h('span', {'class':'keyrow'});
          function sendButtons(token){
            var link = inviteLink(token);
            acts.innerHTML = '';
            acts.appendChild(h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:'Copy link', on:{click:function(e){ copyText(link, e.currentTarget); }}}));
            acts.appendChild(h('a', {'class':'xbtn tn-btn tn-btn--sm tn-btn--primary', href:mailto(q.email, link), text:'Email it'}));
          }
          if (q.status === 'approved' && q.invite) sendButtons(q.invite);
          else {
            acts.appendChild(h('button', {'class':'xbtn tn-btn tn-btn--sm', type:'button', text:'Dismiss', on:{click:function(){ api('POST', '/api/invite-requests/' + q.id + '/dismiss', {}).then(listRequests, function(e){ setFoot(e.message); }); }}}));
            acts.appendChild(h('button', {'class':'xbtn tn-btn tn-btn--sm tn-btn--primary', type:'button', text:'Approve', on:{click:function(){ api('POST', '/api/invite-requests/' + q.id + '/approve', {}).then(function(){ listRequests(); listInvites(); setFoot('Approved. Copy the link or email it to ' + q.email + '.'); }, function(e){ setFoot(e.message); }); }}}));
          }
          reqList.appendChild(h('div', {'class':'keyrow invrow'}, [info, acts]));
        });
      }, function(){});
    }
    listRequests();
    }
  }
  P = panel('security', 'Sign-in and security', null);
  box = card(P, 'Password');
  var cur = h('input', {'class':'tn-input', type:'password', id:'set-cur', autocomplete:'current-password'});
  var nxt = h('input', {'class':'tn-input', type:'password', id:'set-new', placeholder:'At least 10 characters', autocomplete:'new-password'});
  box.appendChild(h('div', {'class':'set-field'}, [h('label', {'class':'set-label', 'for':'set-cur', text:'Current password'}), cur]));
  box.appendChild(h('div', {'class':'set-field'}, [h('label', {'class':'set-label', 'for':'set-new', text:'New password'}), nxt, h('span', {'class':'hint', text:'Changing it signs you out on your other devices.'})]));
  box.appendChild(h('div', null, [h('button', {'class':'btn primary tn-btn tn-btn--primary', type:'button', text:'Change password', on:{click:function(){
      api('POST', '/api/password', {current:cur.value, next:nxt.value}).then(function(j){ cur.value = nxt.value = ''; setFoot('Password changed. Other devices have been signed out' + (j && j.disconnected ? ', and your connected AI apps and keys were disconnected: connect them again.' : '.')); }, function(e){ setFoot(e.message); });
    }}})]));
  var pw = h('input', {'class':'tn-input', type:'password', id:'set-delpw', autocomplete:'current-password'});
  box = card(P, 'Delete account', true);
  box.appendChild(h('div', {'class':'set-del'}, [
    h('p', {'class':'hint', text:'This removes your account and every trail in it from Hilbase. Use “Back up” first if you want a copy.'}), h('label', {'class':'set-label', 'for':'set-delpw', text:'Your password'}), pw,
    h('button', {'class':'btn danger tn-btn tn-btn--danger', type:'button', text:'Delete account and all trails', on:{click:function(){
      if (!pw.value){ pw.focus(); return; }
      askConfirm({title:'Delete your account?', text:'Your account and all ' + trees.length + (trees.length === 1 ? ' trail' : ' trails') + ' will be removed for good. This cannot be undone.', ok:'Delete account'}, function(yes){
        if (!yes) return;
        api('DELETE', '/api/account', {password:pw.value}).then(function(){ location.href = '/'; }, function(e){ setFoot(e.message); });
      });
    }}})]));
  var waiting = cloud.admin && cloud.waiting ? h('span', {'class':'tn-siderow__count', text:String(cloud.waiting)}) : null;
  nav.appendChild(h('button', {'class':'set-back', type:'button', on:{click:closeSettings}}, [h('span', {'aria-hidden':'true', text:'‹'}), 'Back to your trails']));
  nav.appendChild(h('div', {'class':'set-group'}, [h('span', {'class':'set-group__label', text:'Account'}), row('profile', 'Your profile'), row('security', 'Sign-in and security')]));
  nav.appendChild(h('div', {'class':'set-group'}, [h('span', {'class':'set-group__label', text:'Hilbase'}), row('connect', 'Connect your AI'), row('invite', 'Invite people', waiting)]));
  nav.appendChild(h('div', {'class':'set-navfoot'}, [
    h('button', {'class':'set-quiet', type:'button', text:'Send feedback', on:{click:function(){ closeSettings(); openFeedback(); }}}),
    h('button', {'class':'set-quiet', type:'button', text:'Sign out', on:{click:function(){ flush(); api('POST', '/api/signout', {}).then(function(){ location.href = '/'; }, function(){ location.href = '/'; }); }}})]));
  show(panels[setPanel] ? setPanel : 'profile');
}
(function(){
  var ab = document.getElementById('acctbtn'), ap = document.getElementById('acct');
  function setAcct(on){ ap.hidden = !on; ab.setAttribute('aria-expanded', String(on)); ab.setAttribute('aria-pressed', String(on)); document.body.classList.toggle('settings', on); if (on){ renderAccount(); ap.scrollTop = 0; } }
  ab.addEventListener('click', function(){ setAcct(ap.hidden); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !ap.hidden && scrim.hidden){ setAcct(false); e.stopPropagation(); } }, true);
})();
/* Trees made in this browser before signing in can be added to the account, once. */
function offerLocalTrees(){
  try { if (localStorage.getItem('dtree-moved:' + cloud.email)) return; } catch (e) {}
  idbAll().then(function(local){
    local = (local || []).filter(function(t){ return t && Array.isArray(t.nodes) && t.nodes.length; });
    if (!local.length) return;
    showToast('This browser holds ' + local.length + (local.length === 1 ? ' trail' : ' trails') + ' from before you signed in.', 'Add to my account', function(){
      local.forEach(function(raw){
        var d = migrateTree(raw, treeId(), 'Untitled trail'); delete d.rev;
        if (treeById(d.id)) d.id = treeId();
        d.updated = Date.now(); trees.push(d); dbPut(d).then(null, function(e){ setFoot(e.message); });
      });
      try { localStorage.setItem('dtree-moved:' + cloud.email, '1'); } catch (e) {}
      renderSidebar(); setFoot('Added ' + local.length + (local.length === 1 ? ' trail' : ' trails') + ' to your account.');
    }, 30000);
  }, function(){});
}
(function(){
  function go(){
    /* on the hosted version the app needs an account: if the sign-in has lapsed, go and sign in again */
    if (hosted && !cloud){ location.replace('/signin'); return; }
    document.getElementById('signinlink').hidden = !(hosted && !cloud);
    document.getElementById('acctbtn').hidden = !cloud;
    document.getElementById('fbrow').hidden = !cloud;
    boot();
    if (cloud){ if (liveOn) listenForChanges(); offerLocalTrees(); }
    /* a few seconds in, once the page has settled, and not over the welcome or another dialog */
    if (cloud && cloud.askFeedback) setTimeout(function(){ if (!shareBox) askFeedbackOnce(); }, 4000);
    /* from the onboarding page: open Settings at Invite people, then tidy the address */
    if (cloud && cloud.admin && /[?&]settings=invite(?:&|$)/.test(location.search)){
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
      setTimeout(function(){ document.getElementById('acctbtn').click(); var sec = [].filter.call(document.querySelectorAll('#acct .tn-box'), function(b){ return /Invite people/.test(b.textContent); })[0]; if (sec) sec.scrollIntoView({block:'start'}); }, 0);
    }
  }
  if (location.protocol === 'file:'){ go(); return; }
  var sl = /^\/s\/([\w-]{10,64})\/?$/.exec(location.pathname);
  if (sl){
    fetch('/api/shared/' + sl[1]).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
      if (!j || !j.tree){ document.body.classList.add('viewer'); canvas.innerHTML = '<p class="canvas-empty">This link is no longer shared. Ask the person who sent it for a new one.</p>'; panel.innerHTML = ''; return; }
      viewer = {owner:j.owner}; document.body.classList.add('viewer'); setSidebar(false);
      trees = [migrateTree(j.tree, 'shared', 'Shared trail')]; openTree('shared');
    }, function(){ canvas.innerHTML = '<p class="canvas-empty">Could not load this shared trail. Check your connection and reload.</p>'; });
    return;
  }
  fetch('/api/me', {credentials:'same-origin'}).then(function(r){ return r.ok ? r.json() : null; })
    .then(function(j){ if (j && j.hosted){ hosted = true; cloud = j.user || null; liveOn = j.live !== false && typeof EventSource === 'function' && !/[?&]live=0(&|$)/.test(location.search); } }, function(){})
    .then(go);
})();
})();
