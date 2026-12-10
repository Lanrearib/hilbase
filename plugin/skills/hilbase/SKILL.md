---
name: hilbase
description: Keep the person's decisions on their Hilbase trail while working. Use when a session starts on a project, when the person makes, changes or reverses a decision, rules out an option, abandons an approach, or when an option they dropped before comes up again. Also when they say "log this", "drop that", "show my trail" or "where did we leave off".
---

# Hilbase

Hilbase keeps the trail of how the person's thinking on a decision changed: the question, the options, what happened, and which options were dropped and why. The `hilbase` connection's tools read and write it.

## At the start of work on a project

1. `list_trails`. Pick the trail whose code is at this repository, or whose title matches the project.
2. Read it: the short `show_trail`, or `changes_since` with the revision you saw last if you have read it in this session.
3. Work from it. Do not ask the person to re-explain what is already there.

If no trail matches, do not make one yet. When the first real decision comes up, offer once to start one with `create_trail`, then link it with `set_repo`.

## While working

| What happened | Tool |
| --- | --- |
| A decision was made | `add_card` (kind decision), or `settle` on the option chosen |
| Several options were laid out | `add_cards`, under the question they answer |
| An option was ruled out or an approach abandoned | `drop_option`, with the reason in the person's words |
| Something happened that bears on it (a test result, a reply) | `record_event` |

- Log in the moment, without asking first, unless it is unclear what was decided.
- Put the commits, pull requests and files involved in the card's `code`.
- Then say it in one line, "Logged on Hilbase: …", with the link the tool returns.
- When an option the person dropped comes up again, say so at once with its reason and date.
- Never delete an option: drop it with the reason. Dead ends are what the next session needs most.
- If the person says not to log something, do not.

## If the connection is not signed in

Tell the person once: run `/mcp`, choose hilbase and sign in. It needs a Hilbase account (hilbase.com).
