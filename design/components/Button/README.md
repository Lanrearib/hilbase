# Button

Buttons start an action; one primary per group, and the label says exactly what happens.

- `tn-btn` is the default: `card` fill, `line` border, `ui` text, `control-md` (32px) tall.
- `tn-btn--primary` (`accent-ink`, white text 6.3:1) for the one action the group exists for: Add child, Share, Send feedback.
- `tn-btn--danger` is quiet red for Delete in menus and settings; `tn-btn--danger-solid` is only the confirm button of a destructive dialog.
- `tn-btn--ghost` for low-weight actions; `--sm` (28px) in the top bar; `--lg` (44px) on phones and auth pages; `--icon` needs an `aria-label`.
- Labels are verbs in sentence case: “Create an invite link”, not “Submit”. The message after uses the same words.
