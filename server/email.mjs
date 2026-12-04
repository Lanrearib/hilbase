/**
 * Sending email through Resend (https://resend.com), with Node's own fetch.
 *
 * RESEND_API_KEY turns it on; EMAIL_FROM is the sender (default "Hilbase <hello@hilbase.com>"; the domain must be
 * verified in Resend). Without a key, emailReady() is false: in development the message is printed to the console
 * so the flow can be tried, and on a public server the pages say email is not set up. Tests replace the network
 * with setEmailSink().
 */
let sink = null;
export function setEmailSink(fn) { sink = fn; }
export const emailReady = () => !!(sink || process.env.RESEND_API_KEY);
const FROM = () => process.env.EMAIL_FROM || 'Hilbase <hello@hilbase.com>';

/** Sends one message. Resolves true when Resend accepted it; never throws. */
export async function sendEmail({ to, subject, text, html }) {
  const msg = { from: FROM(), to: [to], subject, text, ...(html ? { html } : {}) };
  if (sink) { sink(msg); return true; }
  const key = process.env.RESEND_API_KEY;
  if (!key) { console.log(`[email, not sent: no RESEND_API_KEY] to ${to}: ${subject}\n${text}`); return false; }
  try {
    const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(msg), signal: AbortSignal.timeout(10000) });
    if (!r.ok) console.error('Email not sent:', r.status, (await r.text()).slice(0, 300));
    return r.ok;
  } catch (e) { console.error('Email not sent:', e.message); return false; }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The password reset message: one line of why, the link, and what to do if it was not you. Plain, light, no images. */
export function resetEmail(link) {
  const text = `Someone asked to reset the password for your Hilbase account.\n\nSet a new password here (the link works once, for one hour):\n${link}\n\nIf it was not you, ignore this email: your password stays as it is.\n\nHilbase`;
  const html = `<div style="font-family:Inter,-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#292d34;font-size:15px;line-height:1.55">
<p style="margin:0 0 24px;font-weight:600;font-size:16px">Hilbase</p>
<p style="margin:0 0 16px">Someone asked to reset the password for your Hilbase account.</p>
<p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#5b47d6;color:#fff;text-decoration:none;font-weight:600">Set a new password</a></p>
<p style="margin:0 0 16px;color:#656f7d;font-size:13px">The link works once, for one hour. If it was not you, ignore this email: your password stays as it is.</p>
</div>`;
  return { subject: 'Reset your Hilbase password', text, html };
}

/** The confirm-your-email message sent at sign-up. */
export function verifyEmail(link) {
  const text = `Welcome to Hilbase.\n\nConfirm your email address here (the link works for 7 days):\n${link}\n\nTrails people share with this address appear once it is confirmed. If you did not create a Hilbase account, ignore this email.\n\nHilbase`;
  const html = `<div style="font-family:Inter,-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;color:#292d34;font-size:15px;line-height:1.55">
<p style="margin:0 0 24px;font-weight:600;font-size:16px">Hilbase</p>
<p style="margin:0 0 16px">Welcome to Hilbase. Confirm your email address so trails people share with it can reach you.</p>
<p style="margin:0 0 24px"><a href="${esc(link)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#5b47d6;color:#fff;text-decoration:none;font-weight:600">Confirm my email</a></p>
<p style="margin:0 0 16px;color:#656f7d;font-size:13px">The link works for 7 days. If you did not create a Hilbase account, ignore this email.</p>
</div>`;
  return { subject: 'Confirm your email for Hilbase', text, html };
}
