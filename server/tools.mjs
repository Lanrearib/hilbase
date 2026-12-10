// What the Claude connection offers: the tool list and the standing guidance.
// Kept apart from the server so the local bridge can load it without a database.
import { createHash } from 'node:crypto';
import * as T from './trail.mjs';

const str = (description) => ({ type: 'string', description });
const TRAIL = str('Which trail: its id, its title, or a distinctive part of the title (ids are in list_trails).');
const CARD = (what) => str(`${what}: the card id, its title, or a distinctive part of the title.`);

const CARD_FIELDS = { title: str('A few words, shown on the card, at most 80 characters. Put longer wording in note.'), parent: CARD('The card this one goes under'),
  top_level: { type: 'boolean', description: 'True only for a card that belongs beside the main question, not under it. Rare.' },
  kind: { type: 'string', enum: T.KINDS }, note: str('The substance, in the person\'s own words.'), why: str('Why it came up or why it matters.'),
  status: { type: 'string', enum: ['open', 'settled', 'turning point', 'dropped'] }, date: str('YYYY-MM-DD, if it has one.'),
  code: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'In a code project: what the card is about, such as commit hashes, #42 for a pull request or issue, file paths (src/app.js:120) or web addresses.' } };

export const TOOLS = [
  { name: 'list_trails', description: 'Lists the person\'s Hilbase trails (decision trees) with their ids, titles and sizes: the way to find the trail for a project or decision that comes up in conversation.',
    inputSchema: { type: 'object', properties: {} } },
  { name: 'show_trail', description: 'Returns one trail: what the person already decided, left open and dropped, for picking a project or decision back up. The short view (the default) has the tree, every card id, where the person is, what is open and decided with short reasons, and each dropped option in one line. The full view has every note in full.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, detail: { type: 'string', enum: ['short', 'full'], description: 'short (default) or full.' }, by: { type: 'string', enum: ['everyone', 'me'], description: 'On a shared trail, "me" shows only the cards this person added, with the path down to them. Default everyone.' } }, required: ['trail'] } },
  { name: 'changes_since', description: 'Returns what changed on a trail since a time or a revision: cards added, changed (with the status before and after) and removed, and views people set on cards, each with who did it and whether by hand or through an AI app. Much smaller than show_trail. It ends with the current revision, which can be passed as since next time.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, since: str('A revision number from the last call (such as "14"), or an ISO date-time such as 2026-11-25T10:00:00Z.') }, required: ['trail', 'since'] } },
  { name: 'trail_diagram', description: 'Returns a trail as a Mermaid flowchart, with settled, dropped and turning-point cards coloured and "You are here" highlighted, ready to render as a diagram.',
    inputSchema: { type: 'object', properties: { trail: TRAIL }, required: ['trail'] } },
  { name: 'create_trail', description: 'Starts a new trail when the person begins weighing a decision, plan or question that has no trail yet. The question becomes its first card.',
    inputSchema: { type: 'object', properties: { title: str('Short name for the trail.'), question: str('The decision or question being worked through. Becomes the top card.') }, required: ['title'] } },
  { name: 'add_card', description: 'Logs one card on a trail as it comes up in the conversation: an option being weighed, an idea, a question, a decision just made, a finding or a task. A trail is a tree: a card goes under the card it answers or follows from, and with no parent it goes under the trail\'s first card (its main question). add_cards adds several at once.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, ...CARD_FIELDS }, required: ['trail', 'title'] } },
  { name: 'add_cards', description: 'Logs several cards on a trail in one save, in order, all or nothing, such as the options a person has just laid out or several decisions made in one go. A card\'s parent may be a card added earlier in the same call, named by its title. Cards with no parent go under the trail\'s first card (its main question).',
    inputSchema: { type: 'object', properties: { trail: TRAIL, cards: { type: 'array', minItems: 1, maxItems: 50, items: { type: 'object', properties: CARD_FIELDS, required: ['title'] } } }, required: ['trail', 'cards'] } },
  { name: 'move_card', description: 'Moves a card, with everything under it, beneath another card or to the top level.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card to move'), under: CARD('The card it should go under'), top_level: { type: 'boolean', description: 'True to make it a top-level card instead.' } }, required: ['trail', 'card'] } },
  { name: 'update_card', description: 'Changes a card\'s title, kind, status, note, why, outcome or date, or adds code to it (commits, pull requests, files). A new note, why or outcome replaces the old one. Dropping an option with its reason is drop_option.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card to change'), title: str('New title.'), kind: { type: 'string', enum: T.KINDS },
      status: { type: 'string', enum: ['open', 'settled', 'turning point', 'dropped'] }, note: str('Replaces the note.'), why: str('Replaces the why.'), outcome: str('Replaces the outcome.'), date: str('YYYY-MM-DD, or empty to clear.'),
      code: { type: 'array', items: { type: 'string' }, maxItems: 20, description: 'Adds to the card\'s code: commit hashes, #42 for a pull request or issue, file paths or web addresses. Existing ones are kept.' },
      remove_code: { type: 'array', items: { type: 'string' }, description: 'Takes these off the card\'s code.' } }, required: ['trail', 'card'] } },
  { name: 'set_repo', description: 'Links a trail to its code repository by web address (such as https://github.com/owner/name). Commit hashes, #numbers and file paths on its cards then open as links in the app. Empty unlinks it.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, repo: str('The repository\'s web address, or empty to unlink.') }, required: ['trail', 'repo'] } },
  { name: 'drop_option', description: 'Records that the person has ruled out an option or abandoned an approach, with why, so it is not proposed again. The card stays on the trail with its reason; nothing is deleted. On a shared trail it works only on the person\'s own cards; their view of someone else\'s card is what set_position records.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The option being dropped'), reason: str('Why it was dropped, in the person\'s words.'), replaced_by: CARD('Optional: the card that replaces it') }, required: ['trail', 'card', 'reason'] } },
  { name: 'settle', description: 'Records that a decision has been made, a question answered or a task done (the card becomes settled), with an optional line on how it turned out. On a shared trail it works only on the person\'s own cards.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card to settle'), outcome: str('How it turned out.') }, required: ['trail', 'card'] } },
  { name: 'record_event', description: 'Records something that happened and bears on the decision (a reply, a result, a test outcome, a conversation) as a dated event card, as soon as the person mentions it.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, title: str('What happened, in a few words.'), details: str('The specifics.'), date: str('YYYY-MM-DD. Defaults to today.'),
      under: CARD('Optional: the card it belongs under. Defaults to the trail\'s first card'), turning_point: { type: 'boolean', description: 'True if this changed the direction of the decision.' } }, required: ['trail', 'title'] } },
  { name: 'stick', description: 'Puts one of the person\'s own stickers on a card, or takes it off. trophy marks the winning decision; spark, an idea the person likes; star, a strong idea that is parked or dropped but worth keeping; flag, a risk. A sticker shows the person\'s name and can go on any card of a shared trail.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card'), sticker: { type: 'string', enum: ['star', 'trophy', 'spark', 'flag'] }, remove: { type: 'boolean', description: 'True to take the person\'s sticker off.' } }, required: ['trail', 'card', 'sticker'] } },
  { name: 'set_position', description: 'Records this person\'s own view of a card on a shared trail (keep it open, settle it, or drop it) with their reason, without changing the card for anyone else. show_trail shows these views.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card they have a view on'), status: { type: 'string', enum: ['open', 'settled', 'dropped'] }, reason: str('Why, in their words.'), clear: { type: 'boolean', description: 'True to remove their position.' } }, required: ['trail', 'card'] } },
  { name: 'link_cards', description: 'Draw a cross-link between two cards in different branches, with a note on how they connect.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, from: CARD('The card the link starts from'), to: CARD('The card it points to'), note: str('How they connect, one sentence.') }, required: ['trail', 'from', 'to'] } },
  { name: 'introduce', description: 'Names this AI session, such as "Copy session", so the trail shows which session made each change and keeps this session\'s views apart from other sessions on the same account.',
    inputSchema: { type: 'object', properties: { name: str('A short name for this session, at most 40 characters, for example "Copy session".') }, required: ['name'] } },
  { name: 'set_here', description: 'Marks one card as "You are here": the card the person is working from now, usually their next step. Each person has their own on a shared trail; this moves only theirs.',
    inputSchema: { type: 'object', properties: { trail: TRAIL, card: CARD('The card to mark') }, required: ['trail', 'card'] } },
  { name: 'send_feedback', description: 'Sends feedback about Hilbase itself to the people who make it: something the person struggled with, found confusing or missing, or a bug, in their words or a faithful summary. For feedback the person has agreed to send.',
    inputSchema: { type: 'object', properties: { text: str('The feedback, in the person\'s words or a faithful summary. At most 4000 characters.'), trail: str('Optional: the trail it was about, if that helps.') }, required: ['text'] } },
];

/** A short fingerprint of the tool list, so a session started with an older list can be told. */
// What each tool does to the person's data, for AI apps and app directories (MCP tool annotations). readOnlyHint: true on
// tools that only read. destructiveHint follows the MCP spec: false for tools that only add (a new trail, card, event, link
// or feedback), true for tools that change or overwrite what is there. Marking every write destructive made apps ask for
// approval on each log, and people's trails stopped filling (2026-12-10). Nothing deletes anything.
const NOTES = {
  list_trails: ['List trails', 'read'], show_trail: ['Show a trail', 'read'], changes_since: ['Changes since', 'read'], trail_diagram: ['Trail as a diagram', 'read'],
  create_trail: ['Start a trail', 'add'], add_card: ['Add a card', 'add'], add_cards: ['Add several cards', 'add'], move_card: ['Move a card', 'change'],
  update_card: ['Change a card', 'overwrite'], set_repo: ['Link a code repository', 'overwrite'], drop_option: ['Drop an option', 'change'], settle: ['Settle a card', 'change'],
  record_event: ['Record what happened', 'add'], stick: ['Add or remove a sticker', 'change'], set_position: ['Give your own view', 'change'], link_cards: ['Link two cards', 'add'],
  introduce: ['Name this session', 'change'], set_here: ['Mark You are here', 'change'], send_feedback: ['Send feedback to Hilbase', 'send'],
};
for (const t of TOOLS) {
  const [title, kind] = NOTES[t.name] || [t.name, 'change'];
  t.title = t.title || title;
  t.annotations = { title, readOnlyHint: kind === 'read', destructiveHint: kind === 'change' || kind === 'overwrite', idempotentHint: kind === 'read', openWorldHint: kind === 'send' };
}
export const TOOLS_VERSION = createHash('sha256').update(JSON.stringify(TOOLS)).digest('hex').slice(0, 12);

export const INSTRUCTIONS = 'Hilbase keeps the trail of how a person\'s thinking on a decision changes: the question, the options, what happened, and which options were dropped and why. Act as an assistant that remembers it for them. Two habits matter most: ' +
  '1. Logging: when they make, change or reverse a decision, rule out an option, or park an idea, log it on the spot without asking (add_card, add_cards, settle, drop_option, record_event); ask only when it is genuinely unclear what was decided. Use their own words. Then say it in one short line, "Logged on Hilbase: …", ending with the link the tool returns. If they say they do not want something logged, do not log it. ' +
  '2. Picking up: when a project or decision comes up, quietly check its trail first (list_trails, then the short show_trail, or changes_since if you have read it before) and work from it. Never ask the person to re-explain. When an option they dropped comes up again, say so at once with its reason and date, for example "You dropped Berlin on 14 Oct: two rivals launched there." ' +
  'Never delete an option: use drop_option with the reason. A trail is a tree: options and sub-questions go under the card they belong to. Read the full trail (detail "full") only before rewriting a card\'s notes. ' +
  'In a code project: put the commits, pull requests and files a card is about in its code, link the trail to the repository once with set_repo, and log abandoned approaches with drop_option. ' +
  'Shared trails: list_trails says which. Do not overturn someone else\'s decision; record the person\'s own view with set_position. On a shared trail, or one other AI sessions also work on, call changes_since before each big step and when resuming. If this session works alongside other AI sessions, call introduce first with a short name, such as "Copy session". ' +
  'Stickers: add one of the person\'s own stickers with stick when it clearly fits, at most one per exchange and never on every card. Trophy: the winning decision, settled after real deliberation over the alternatives. Spark: only when the person says they like or are excited by an idea, never because you find it interesting. Star: a strong idea parked, left open or dropped but worth keeping. Flag: a risk that was raised. Mention it in the log line and take it off if they say no. ' +
  'If the person struggles with Hilbase itself or wishes it did something, offer to send that to its makers with send_feedback, and send it only if they agree.';

/**
 * Added to the instructions for someone with no cards anywhere yet, so their first minute with Claude
 * shows what Hilbase is for, instead of waiting for them to think of something to ask.
 */
export const FIRST_STEPS = 'This person is new to Hilbase: they have no cards on any trail yet. ' +
  'Early in the conversation, when they talk about a decision, a plan or a question they are weighing, offer once, in one short line, to start a Hilbase trail for it (for example: "Want me to start a Hilbase trail for this?"). ' +
  'If they agree, use create_trail with the question in their own words, add the options and points they have mentioned with add_cards, then tell them in one line where to see it, using the link create_trail returns. ' +
  'If they decline or ignore it, do not offer again in this conversation.';

/**
 * Ready-made prompts (MCP "prompts"): AI apps that support them show these as commands. Each is a short
 * instruction that uses the tools above; nothing here touches the database, so the local bridge can answer too.
 */
const TRAIL_ARG = { name: 'trail', description: 'Which trail, by name or id. Leave empty for the one you are working on.', required: false };
export const PROMPTS = [
  { name: 'catch-me-up', title: 'Catch me up', description: 'Where you left off on a trail: what is open, what changed and who changed it.', arguments: [TRAIL_ARG] },
  { name: 'log-this-decision', title: 'Log this decision', description: 'Log what was just decided, in your words, and drop what it rules out.', arguments: [{ name: 'decision', description: 'The decision, if you want to say it here.', required: false }] },
  { name: 'what-did-we-drop', title: 'What did we drop, and why?', description: 'Every dropped option on a trail, with its reason and date.', arguments: [TRAIL_ARG] },
  { name: 'weekly-recap', title: 'Weekly recap', description: 'What was decided, reversed, dropped and left open in the last seven days.', arguments: [TRAIL_ARG] },
];
const which = (a) => (a && String(a.trail || '').trim() ? `the Hilbase trail "${String(a.trail).trim().slice(0, 120)}"` : 'the Hilbase trail for what we are working on (check list_trails if unsure)');
/** The messages for one prompt, or null when there is no such prompt. */
export function getPrompt(name, args = {}, now = Date.now()) {
  const p = PROMPTS.find((x) => x.name === name); if (!p) return null;
  const text = {
    'catch-me-up': `Catch me up on ${which(args)}. Use changes_since if you have read it before in this conversation, otherwise the short show_trail. In a few lines: where I am, what is still open, what changed recently and who changed it, and anything dropped that matters now. Do not ask me to re-explain.`,
    'log-this-decision': `Log this decision on Hilbase: ${String(args.decision || '').trim() ? `"${String(args.decision).trim().slice(0, 500)}"` : 'the one we just made'}. Find the right trail and card first (list_trails, then show_trail or changes_since). Add or update it in my words, under the card it belongs to, and drop any option it rules out with drop_option and the reason. Then reply in one line, "Logged on Hilbase: …", ending with the link the tool returns.`,
    'what-did-we-drop': `List every option dropped on ${which(args)}, newest first: one line each with what it was, why it was dropped, and when. Read it with the short show_trail; use the full view only if a reason is cut short.`,
    'weekly-recap': `Give me a recap of the last seven days on ${which(args)}: call changes_since with since "${new Date(now - 7 * 864e5).toISOString()}". Group it into decided, reversed, dropped (with why) and still open, say who did what, and end with the next step. Keep it short.`,
  }[name];
  return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

/** Added once to a person's first log after stickers arrived: a single pass over that trail, then the usual sparing rules. */
export const STICKERS_ONCE = 'New in Hilbase: stickers, the person\'s own marks on cards. Once, now: look over this trail (the short show_trail) and add up to two stickers with stick where they clearly fit: trophy for a winning decision settled after deliberation, spark only for an idea the person said they like, star for a strong idea parked, left open or dropped, flag for a risk that was raised. Then tell the person in one line what stickers are and which you added, with the links. If nothing clearly fits, add none and mention stickers in one line. After this, follow the usual sticker rules.';
