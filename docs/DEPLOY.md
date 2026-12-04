# Deploying Trailnote on Fly.io

One machine, a 1 GB volume for the SQLite database, and continuous backups to Tigris (Fly's
S3-compatible storage) through Litestream. Everything below runs from the repository folder.

## Small closed test (the current set-up)

`fly.toml` is set for a handful of testers: the machine sleeps when idle and wakes on the next
visit (a second or two), and instant updates are off so an open tab does not keep it awake.
Only invited people can sign up. The easy way: as an admin (`TRAILNOTE_ADMINS`), open Settings,
Invite people, and make a link for each person; send it however you like. A link lets one person
create an account and expires after 14 days unused. The list below still works too:

`fly secrets set TRAILNOTE_INVITES="a@example.com,b@example.com" -a trailnote`

Anyone a tester shares a trail with by email can also sign up. Backups to a bucket are optional
here; Fly's daily volume snapshots (kept 5 days) cover the test. For a public launch, follow the
note at the top of `fly.toml` and set up the bucket below.

## First time

1. Install flyctl (`brew install flyctl`), then `fly auth signup` or `fly auth login`. Fly asks for a card.
2. Create the app without deploying (the name must be free across Fly; change `app` in `fly.toml` if taken):
   `fly launch --no-deploy --copy-config --name <app-name> --region lhr`
3. Create the volume: `fly volumes create trailnote_data --region lhr --size 1`
4. Create the backup bucket. Production uses Backblaze B2 (free up to 10 GB, works on Fly's Free plan): a private bucket in EU Central and an application key limited to it, then
   `fly secrets set --stage BUCKET_NAME=… AWS_ENDPOINT_URL_S3=https://s3.eu-central-003.backblazeb2.com AWS_REGION=eu-central-003 AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… -a <app>`
   (on a paid Fly plan `fly storage create` makes a Tigris bucket instead; then also set `AWS_REGION=auto`).
   Staged secrets are not applied by `fly deploy`: run `fly secrets deploy` afterwards. Use an application key limited to the bucket (keyID 25 characters starting `003`, applicationKey 31 starting `K`), never the account's master key. Set the bucket's lifecycle to keep only the last version, since Litestream deletes old segments itself.
5. Who may read feedback: `fly secrets set TRAILNOTE_ADMINS=you@example.com`
   The main address: `fly secrets set TRAILNOTE_HOST=hilbase.com` (pages on www or *.fly.dev move there; the AI connection works on every address).
   Analytics (optional, off without it): `fly secrets set POSTHOG_KEY=phc_…` (the project token from PostHog EU; it is public). Admins are marked `internal` in PostHog so they can be filtered out.
6. Deploy: `fly deploy`. Check `fly logs` says it started and does **not** say "running WITHOUT backups".
7. Open `https://<app-name>.fly.dev`, sign up, make a card.

## Every later release

`npm test`, then `fly deploy`. The deploy strategy is `immediate`: the one machine is replaced,
never run beside a second copy, because two servers must not write one database.

## Backups

- Litestream copies every change to the bucket within seconds and keeps 30 days of history.
- A new, empty volume restores itself from the bucket on start.
- To test a restore: `fly ssh console -C "litestream restore -config /etc/litestream.yml -o /tmp/check.db /data/trailnote.db"`, then
  `fly ssh console -C "node -e \"const {DatabaseSync}=require('node:sqlite');console.log(new DatabaseSync('/tmp/check.db').prepare('select count(*) n from users').get())\""`.
- Do this once before opening sign-ups, and again after any change to the backup set-up.

## Someone forgot their password

People reset their own password from "Forgot password?" on the sign-in page (it needs `RESEND_API_KEY`; see Email below). If email is down, reset it for them:

`fly ssh console -a trailnote -C "node scripts/reset-password.mjs person@example.com"`

It prints a temporary password once and signs them out everywhere. Tell them, and ask them to
change it in the account menu. If the machine is asleep, `fly ssh` may need it started first:
`fly machine start -a trailnote` (or just open the site).

## Do not

- Scale beyond one machine (`fly scale count 1` if anything changed it).
- Turn on auto-stop: live updates hold connections open.

## Email

Password reset links go out through Resend. Set `RESEND_API_KEY` (a sending-only key) and, if the sender is not
`Hilbase <hello@hilbase.com>`, `EMAIL_FROM`. The sending domain must be verified in Resend (its SPF and DKIM
records added at the DNS host). Without a key, "Forgot password?" is hidden on a public server; in development the
link is printed to the console instead of sent.
