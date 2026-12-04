# Security

If you find a security problem in Hilbase, please email **hello@hilbase.com** rather than opening a public issue. Say what you found and how to reproduce it. You will get a reply within a few days, and credit in the fix if you want it.

Two things that are by design, not bugs:

- **Open app registration** at `/oauth/register`. The MCP authorization spec requires it so AI apps can connect. It is guarded by exact redirect matching, PKCE (S256), sign-in plus an Allow page, and an "Unverified app" warning for unknown hosts.
- **No delete tool for AI apps.** Options are dropped with a reason, never deleted.
