# Hilbase design system

Hilbase keeps the trail of how a decision changed: the question, the options, what happened, and which options were dropped and why. It looks like a ClickUp workspace: light and quiet, with one purple accent for whatever is active, so the cards and their reasons are the loudest thing on screen.

This folder is the **single source** of the interface. The redesign boards on the design canvas were drawn with it, the published design system mirrors it, and the app will be rebuilt on it. If a value or a component is not here, it does not go in the app until it is added here first.

| File | What it is | Edited by |
| --- | --- | --- |
| `tokens.json` | Every value: colour, type, spacing, radius, shadow, size, layers. Each colour has a note with its use and its measured contrast. | hand |
| `tokens.css` | One CSS custom property per token, and a `font` shorthand per text style (`--type-body`). | `node scripts/tokens-css.mjs` (never by hand) |
| `trailnote.css` | The components, as `tn-` classes that use only tokens. | hand |
| `components/<Name>/` | A guide (`README.md`) and a preview (`preview.html`) for each component, written only with `tn-` classes. | hand |

## How it is built up

**Atoms (tokens)** are the values. Nothing in `trailnote.css` writes a colour, size or radius directly; it names a token. Two variables are set per element on purpose: `--av` (a person's colour on an avatar) and `--mark` (a change's colour in History).

**Atoms (elements)** are the smallest parts: Button, Pill, Avatar, Kbd, Input, Chip, Checkbox, Tab, Segmented, Link, Logo, Dot.

**Molecules** combine atoms into one job: Field, Search, Menu, Toast, Tip, Props, PersonView, SidebarRow, AvatarStack, Shortcut, Step, AddLine, Tabs, Member.

**Organisms** are the parts of a screen: TopBar, Sidebar, Card (on the dot-grid canvas, with connector lines and the zoom cluster), Panel, EditBox, Trace, FilterPopover, Dialog, FocusBar, HistoryLanes, Surface, Feed, EmptyState, SettingsBox, Auth, PhoneHeader, PhoneSheet.

Screens (the 27 redesign boards) are organisms placed on a layout. Each board loads `tokens.css` and `trailnote.css` and adds only layout, written with tokens. A few `bd-` classes remain on the boards for the marketing page's sections and for board-only annotations; a piece used by the app goes into `trailnote.css` first.

## Naming

- Blocks are `tn-<name>`; parts are `tn-<name>__<part>`; variants are `tn-<name>--<variant>`.
- States use the attribute that already means it (`aria-selected`, `aria-checked`, `aria-pressed`, `disabled`), or `is-<state>` when there is none (`is-selected`, `is-here`, `is-dropped`, `is-faded`).
- Wrap an area in `.tn` to get the base font, box sizing and the focus ring.

## How the build will use it

1. `scripts/build.mjs` inlines `design/tokens.css` and `design/trailnote.css` ahead of the app's own `src/styles.css`, which keeps only what the canvas needs (lines, zoom, drag hints) and uses tokens too.
2. `main.js` writes markup with `tn-` classes. A new look means a change here, then the markup; never a one-off style in `main.js`.
3. The hosted pages (`site/`) load the same two files.
4. Before committing: `node scripts/tokens-css.mjs` if `tokens.json` changed, and the check that `trailnote.css` has no raw colour (`grep -nE '#[0-9a-fA-F]{3,8}\b' design/trailnote.css` prints nothing).

## The scale, settled

The redesign boards had drifted (12.5, 13.5 and 17px text; 30 and 34px buttons). They now sit on one scale:

- **Text:** 54, 32, 24, 22 for pages and marketing; 20, 16, 14, 13, 12, 11.5, 11 in the app. Body is 14; controls are 13.
- **Space:** 2, 4, 6, 8, 12, 16, 20, 24, 32, 48. The tree adds 64 across and 20 down between cards.
- **Controls:** 28 (top bar), 32 (default), 44 (phones and sign-in).
- **Radius:** 4 (kbd), 5 (pills), 6 (controls), 8 (cards, menus), 10 (popovers), 12 (dialogs, panels), 16 (phone sheets), full (avatars, chips).

## Contrast

Every text pair passes 4.5:1, measured, not estimated:

- `ink-2` on white is 7.9:1; `muted` is 5.0:1.
- Status text on its own fill: Open, Settled, Turning point, Dropped, Replaced and Views all pass; the notes in `tokens.json` give each ratio.
- Small white text sits on `accent-ink` (6.3:1), not on `accent` (4.15:1). `accent` fills only large shapes: the logo, selected outlines, marks.
- White initials pass 4.9:1 or better on all eight person colours.

## Rules that stay

- One accent. If two unrelated things on screen are purple, one is wrong.
- Status is colour and a word, never colour alone.
- Dropped is kept, not hidden: the card stays readable, with its reason.
- Each person has one colour everywhere: avatar, History lane, filter.
- Both routes are equal: anything done through Claude can be done by hand, and no screen assumes Claude is there.
- Sentence case everywhere; labels are never in capitals. Say trail and card, never node or JSON.
