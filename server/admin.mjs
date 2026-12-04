// The admin's onboarding page (/admin): what needs attention, how far people get, activity, and each person.
// Rendered on the server from db.onboarding(); built on the design system like the rest of Hilbase.
const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ago = (t) => { const m = Math.round((Date.now() - t) / 60e3); return m < 2 ? 'just now' : m < 90 ? m + ' min ago' : m < 36 * 60 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; };
const span = (ms) => { const m = Math.round(ms / 60e3); return m < 1 ? 'under a minute' : m < 90 ? m + ' min' : m < 36 * 60 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' days'; };
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);
const initials = (n) => String(n || '?').split(/[\s._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const ICON = {
  inbox: '<path d="M2 9h3l1 2h4l1-2h3M3 3h10l1 6v4H2V9z"/>',
  clock: '<circle cx="8" cy="8" r="6"/><path d="M8 5v3l2 1"/>',
  user: '<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13c.8-2.4 2.7-3.5 5-3.5s4.2 1.1 5 3.5"/>',
  chat: '<path d="M3 3h10v7H7l-3 3v-3H3z"/>',
};
const icon = (k) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg>`;

export function adminPage(report, { designCss }) {
  const { people, days14, invites, requests, feedback } = report;
  const total = people.length;
  const count = (f) => people.filter(f).length;

  // ---- needs you
  const stuck = people.filter((p) => p.stuck);
  const todo = [];
  if (requests.waiting) todo.push([icon('inbox'), `<b>${plural(requests.waiting, 'person is', 'people are')}</b> waiting for an invite.`, '<a class="tn-btn tn-btn--sm tn-btn--primary" href="/app?settings=invite">Review requests</a>']);
  if (invites.expiring) todo.push([icon('clock'), `<b>${plural(invites.expiring, 'invite link', 'invite links')}</b> will expire unused within three days.`, '<a class="tn-btn tn-btn--sm" href="/app?settings=invite">See invites</a>']);
  if (stuck.length) todo.push([icon('user'), `<b>${stuck.map((p) => esc(p.name)).join(', ')}</b> joined over a day ago and ${stuck.length === 1 ? 'has' : 'have'} not made a card yet. Worth asking how it is going.`, '']);
  const fresh = feedback.filter((f) => Date.now() - f.at < 3 * 864e5);
  if (fresh.length) todo.push([icon('chat'), `<b>${plural(fresh.length, 'new piece', 'new pieces')} of feedback</b> in the last three days.`, '<a class="tn-btn tn-btn--sm" href="/admin/feedback">Read it</a>']);
  const needs = todo.length
    ? `<ul class="todo">${todo.map(([i, t, a]) => `<li><span class="todo__ico">${i}</span><span class="todo__text">${t}</span>${a}</li>`).join('')}</ul>`
    : '<p class="calm">Nothing needs you right now.</p>';

  // ---- the path from joining to a habit
  const steps = [
    ['Joined', total, 'Created an account'],
    ['First card', count((p) => p.cardsByHand + p.cardsByClaude > 0), 'Added at least one card, either way'],
    ['Connected an AI', count((p) => p.claude), 'Signed Claude or another AI app in, or used a key'],
    ['Card through AI', count((p) => p.cardsByClaude > 0), 'Had Claude or another AI app add a card'],
    ['Came back', count((p) => p.cameBack), 'Active on more than one day'],
    ['Sent feedback', count((p) => p.feedback > 0), 'Wrote to you, asked or not'],
  ];
  const funnel = steps.map(([label, n, hint], i) => `<div class="step"><div class="step__top"><span class="step__label" title="${esc(hint)}">${esc(label)}</span><span class="step__n">${n}</span></div>
    <div class="step__bar"><i style="width:${pct(n, total)}%"></i></div><div class="step__hint">${i === 0 ? esc(hint) : `${pct(n, total)}% of everyone · ${esc(hint.charAt(0).toLowerCase() + hint.slice(1))}`}</div></div>`).join('');

  // ---- activity: changes per day, by hand and through an AI app (Claude or another)
  const max = Math.max(1, ...days14.map((d) => d.hand + d.claude)), W = 14 * 28, H = 120;
  const bars = days14.map((d, i) => {
    const hh = Math.round((d.hand / max) * (H - 20)), hc = Math.round((d.claude / max) * (H - 20)), x = i * 28 + 4;
    const tip = `${d.day}: ${d.hand} by hand, ${d.claude} through AI`;
    return `<g><title>${tip}</title>${hh ? `<rect x="${x}" y="${H - 16 - hh}" width="20" height="${hh}" rx="3" class="b-hand"/>` : ''}${hc ? `<rect x="${x}" y="${H - 16 - hh - hc - (hh ? 2 : 0)}" width="20" height="${hc}" rx="3" class="b-claude"/>` : ''}${!hh && !hc ? `<rect x="${x}" y="${H - 18}" width="20" height="2" rx="1" class="b-none"/>` : ''}</g>`;
  }).join('');
  const sumH = days14.reduce((a, d) => a + d.hand, 0), sumC = days14.reduce((a, d) => a + d.claude, 0);
  const chart = `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Changes per day over the last 14 days: ${sumH} by hand, ${sumC} through AI">${bars}
    <text x="4" y="${H - 2}" class="axis">${days14[0].day.slice(5)}</text><text x="${W - 4}" y="${H - 2}" class="axis" text-anchor="end">today</text></svg>
    <div class="legend"><span><i class="b-hand"></i>By hand · ${sumH}</span><span><i class="b-claude"></i>Through AI · ${sumC}</span><span class="m">Changes to cards, last 14 days</span></div>`;

  // ---- a few numbers that answer real questions
  const firsts = people.map((p) => p.firstCardAfter).filter((x) => x != null).sort((a, b) => a - b);
  const median = firsts.length ? firsts[Math.floor(firsts.length / 2)] : null;
  const cardsH = people.reduce((a, p) => a + p.cardsByHand, 0), cardsC = people.reduce((a, p) => a + p.cardsByClaude, 0);
  const signedIn = count((p) => p.claude === 'signed in'), byKey = count((p) => p.claude === 'key');
  const tiles = [
    [median == null ? '–' : span(median), 'Typical time from joining to a first card'],
    [cardsH + cardsC ? `${pct(cardsC, cardsH + cardsC)}%` : '–', `of cards were added through AI (Claude or another app, ${cardsC} of ${cardsH + cardsC})`],
    [signedIn + byKey ? `${signedIn} / ${byKey}` : '–', 'AI connections: signed in / with a key'],
    [`${invites.used} / ${invites.made}`, `invite links used${invites.open ? `, ${invites.open} still open` : ''}${requests.total ? `; ${requests.total} asked for one` : ''}`],
  ].map(([v, l]) => `<div class="tile"><div class="tile__v">${esc(v)}</div><div class="tile__l">${esc(l)}</div></div>`).join('');

  // ---- each person
  const STATUS = { nocard: ['No card yet', 'tn-pill--end'], new: ['New', 'tn-pill--open'], active: ['Active', 'tn-pill--done'], quiet: ['Quiet this week', 'tn-pill--view'] };
  const rows = people.map((p) => {
    const [sl, sc] = STATUS[p.status];
    return `<tr><td><div class="who"><span class="tn-av" aria-hidden="true">${esc(initials(p.name))}</span><div><b>${esc(p.name)}</b><div class="m">${esc(p.email)}</div></div></div></td>
      <td><span class="tn-pill tn-pill--sm ${sc}">${sl}</span></td>
      <td>${esc(new Date(p.joined).toISOString().slice(0, 10))}<div class="m">${esc(p.arrived)}</div></td>
      <td>${p.firstCardAfter == null ? '<span class="m">not yet</span>' : esc(span(p.firstCardAfter))}</td>
      <td class="num">${p.activeDays}</td>
      <td>${p.cardsByHand + p.cardsByClaude ? `<div class="split"><span title="by hand">${p.cardsByHand}</span>${p.cardsByHand ? `<i style="flex:${p.cardsByHand}" class="b-hand"></i>` : ''}${p.cardsByClaude ? `<i style="flex:${p.cardsByClaude}" class="b-claude"></i>` : ''}<span title="through AI">${p.cardsByClaude}</span></div>` : '<span class="m">–</span>'}<div class="m">${p.trails} ${p.trails === 1 ? 'trail' : 'trails'}${p.sharedWith ? `, shared with ${p.sharedWith}` : ''}${p.brought ? `, brought ${p.brought} ${p.brought === 1 ? 'person' : 'people'}` : ''}</div></td>
      <td>${p.apps ? esc(p.apps) : '<span class="m">not yet</span>'}</td>
      <td>${esc(ago(p.lastActive))}</td></tr>`;
  }).join('');

  const fb = feedback.length
    ? `<ul class="fb">${feedback.map((f) => `<li><p>${esc(f.text)}</p><div class="m">${esc(f.name || 'deleted account')} · ${f.via === 'claude' ? 'through Claude' : 'in the app'} · ${esc(ago(f.at))}</div></li>`).join('')}</ul>`
    : '<p class="calm">No feedback yet. People are asked once, a day after they join.</p>';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Onboarding · Hilbase</title>
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet"><style>${designCss()}</style>
<style>
body{margin:0;background:var(--bg);color:var(--ink)}
.wrap{max-width:1120px;margin:0 auto;padding:var(--space-6) var(--space-5) var(--space-7)}
.head{display:flex;align-items:center;gap:var(--space-4);flex-wrap:wrap;margin-bottom:var(--space-5)}
.head h1{margin:0;font:var(--type-title-lg)}.head nav{margin-left:auto;display:flex;gap:var(--space-2)}
.sub{margin:-12px 0 var(--space-5);color:var(--muted);font:var(--type-caption)}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:var(--space-4)}.full{grid-column:1/-1}
@media (max-width:860px){.grid{grid-template-columns:1fr}}
.tn-box{margin:0}.tn-box__title{display:flex;align-items:baseline;gap:8px}.tn-box__title small{font:var(--type-caption);color:var(--muted);font-weight:400}
.m{color:var(--muted);font:var(--type-caption)}.calm{margin:0;color:var(--muted)}
.todo{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:var(--space-2)}
.todo li{display:flex;align-items:center;gap:var(--space-3);padding:10px 12px;border-radius:var(--radius-lg);background:var(--accent-tint)}
.todo__ico{display:grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--card);color:var(--accent);flex:none}.todo__text{flex:1}
.step{padding:8px 0}.step+.step{border-top:1px solid var(--line)}
.step__top{display:flex;justify-content:space-between;align-items:baseline}.step__label{font-weight:600}.step__n{font:var(--type-title)}
.step__bar{height:8px;border-radius:4px;background:var(--line);margin:6px 0 4px;overflow:hidden}.step__bar i{display:block;height:100%;background:var(--accent);border-radius:4px}
.step__hint{color:var(--muted);font:var(--type-caption)}
.chart{width:100%;height:auto;display:block;margin-top:var(--space-2)}.axis{font:11px var(--font-sans);fill:var(--muted)}
.b-hand{fill:var(--ink);background:var(--ink)}.b-claude{fill:var(--accent);background:var(--accent)}.b-none{fill:var(--line)}
.legend{display:flex;gap:var(--space-4);flex-wrap:wrap;margin-top:var(--space-3);font:var(--type-caption)}.legend i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;vertical-align:-1px}.legend .m{margin-left:auto}
.stack{display:flex;flex-direction:column;gap:var(--space-4)}
.tiles{display:grid;grid-template-columns:1fr 1fr;gap:var(--space-3)}
.tile{background:var(--card);border:1px solid var(--line);border-radius:var(--radius-lg);padding:var(--space-4)}.tile__v{font:var(--type-title-lg)}.tile__l{color:var(--muted);font:var(--type-caption);margin-top:4px}
.scroll{overflow-x:auto;margin:0 calc(-1 * var(--space-2))}
table{border-collapse:collapse;width:100%;min-width:860px;font:var(--type-ui-regular)}
th{text-align:left;font:var(--type-label);color:var(--muted);padding:8px;border-bottom:1px solid var(--line)}
td{padding:10px 8px;border-bottom:1px solid var(--line);vertical-align:top}tr:last-child td{border-bottom:0}td.num{font-variant-numeric:tabular-nums}
.who{display:flex;gap:10px;align-items:center}.who .tn-av{background:var(--accent-soft);color:var(--accent-ink);flex:none}
.split{display:flex;align-items:center;gap:6px;width:150px}.split i{height:6px;border-radius:3px;min-width:2px}.split span{font-variant-numeric:tabular-nums;min-width:14px}
.fb{list-style:none;margin:0;padding:0}.fb li{padding:10px 0}.fb li+li{border-top:1px solid var(--line)}.fb p{margin:0 0 4px;white-space:pre-wrap}
/* phones: the wide table scrolls inside its box instead of stretching the page; to-do buttons drop under the text */
.grid>*,.stack>*{min-width:0}
@media (max-width:560px){.wrap{padding:var(--space-5) var(--space-4)}.todo li{flex-wrap:wrap}.todo li .tn-btn{margin-left:40px}.head nav{margin-left:0}}
</style></head>
<body class="tn"><div class="wrap">
<header class="head"><a class="tn-brand" href="/"><span class="tn-logo" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><g fill="currentColor" stroke="none"><circle cx="2.6" cy="11.7" r="1.25" opacity=".55"/><circle cx="4.9" cy="8.6" r="1.45" opacity=".72"/><circle cx="7.6" cy="6" r="1.65" opacity=".88"/><circle cx="11.1" cy="3.6" r="2.35"/></g></svg></span>Hilbase</a><h1>Onboarding</h1>
<nav><a class="tn-btn tn-btn--sm" href="/admin/feedback">All feedback</a><a class="tn-btn tn-btn--sm" href="/app">Back to Hilbase</a></nav></header>
<p class="sub">${plural(total, 'person', 'people')}, not counting you · counts and dates only, no card text · from what Hilbase already keeps</p>
<div class="grid">
<section class="tn-box full"><h2 class="tn-box__title">Needs you</h2>${needs}</section>
<section class="tn-box"><h2 class="tn-box__title">From joining to a habit <small>how far people got</small></h2>${funnel}</section>
<div class="stack"><section class="tn-box"><h2 class="tn-box__title">Activity <small>last 14 days</small></h2>${chart}</section>
<div class="tiles">${tiles}</div></div>
<section class="tn-box full"><h2 class="tn-box__title">People <small>${total}</small></h2><div class="scroll"><table>
<tr><th>Person</th><th>Status</th><th>Joined</th><th>First card</th><th>Days active</th><th>Cards: by hand / through AI</th><th>AI app</th><th>Last active</th></tr>
${rows || '<tr><td colspan="8">Nobody yet.</td></tr>'}</table></div></section>
<section class="tn-box full"><h2 class="tn-box__title">Latest feedback</h2>${fb}</section>
</div></div></body></html>`;
}
