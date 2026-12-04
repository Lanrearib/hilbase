# Avatar

An avatar is a person’s initials on their colour, the same colour everywhere they appear.

- Set `--av` to `var(--person-n)`; people take colours in the order they first add something to the trail, so the first eight never share one.
- White initials pass 4.9:1 or better on every person colour.
- Sizes: `--sm` 18px on cards and bylines, default 20px in lists, `--lg` 28px for the account and the share dialog, `--xl` 44px on the settings page.
- Only on shared trails. Put the person’s name in `title` and keep the initials decorative (`aria-hidden`) when the name is written next to them.
