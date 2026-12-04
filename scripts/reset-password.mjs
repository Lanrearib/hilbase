// Gives someone a temporary password when they have forgotten theirs (Hilbase sends no email yet).
// On Fly: fly ssh console -a trailnote -C "node scripts/reset-password.mjs person@example.com"
// Prints the temporary password once; tell the person, and ask them to change it in the account menu.
// Every device they were signed in on is signed out. Safe to run while the server is running.
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { openDb } from '../server/db.mjs';

const email = String(process.argv[2] || '').trim().toLowerCase();
const file = process.env.TRAILNOTE_DB || join(dirname(fileURLToPath(import.meta.url)), '..', 'var', 'trailnote.db');
if (!email) { console.error('Usage: node scripts/reset-password.mjs person@example.com'); process.exit(2); }
if (!existsSync(file)) { console.error(`No database at ${file}.`); process.exit(1); }
const look = new DatabaseSync(file, { readOnly: true });
const u = look.prepare('SELECT id FROM users WHERE email = ?').get(email); look.close();
if (!u) { console.error(`No account with the email ${email}.`); process.exit(1); }
// four groups of letters and digits, easy to read out: no 0/O or 1/l/I
const abc = 'abcdefghjkmnpqrstuvwxyz23456789', bytes = randomBytes(16);
const temp = Array.from(bytes, (b) => abc[b % abc.length]).join('').match(/.{4}/g).join('-');
const db = openDb(file);
await db.setPassword(u.id, temp);
const disconnected = db.revokeAccess(u.id);   // and every key and AI app, as after a reset by email
db.close?.();
console.log(`Temporary password for ${email}: ${temp}`);
console.log(`They are signed out everywhere${disconnected ? `, and ${disconnected} connection key${disconnected === 1 ? ' or AI app was' : 's or AI apps were'} disconnected` : ''}. Ask them to sign in with it and change it in the account menu.`);
