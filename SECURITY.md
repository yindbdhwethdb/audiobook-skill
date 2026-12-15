# Security & privacy notes

This system is designed for **private sharing with known people**, not for
public distribution or DRM. Understand the model before you rely on it.

## The token is the key

- Every route (player, RSS, audio, catalog) requires the `SHARE_TOKEN` secret,
  supplied as `/s/<token>/…`, an `x-share-token` header, or a cookie set after
  visiting a token link. Comparison is timing-safe; tokens shorter than 16
  characters are rejected. Generate at least 24 random bytes:
  `openssl rand -hex 24`.
- Anyone holding the link can listen **and forward it**. There are no per-user
  accounts. To revoke everyone at once, rotate the secret
  (`npx wrangler secret put SHARE_TOKEN`) and send the new link.
- Keep the token out of git, screenshots, and public posts. Store it in a
  password manager / secret store; if a local file must hold it, `chmod 600`
  and gitignore it (see `templates/worker/.gitignore`).
- Optional second layer: Cloudflare Access (email one-time PIN allowlist, free
  up to 50 users) in front of a custom domain. Podcast apps cannot do Access
  login, so keep the token path for RSS/audio.

## Storage caveats

- **Google Drive "anyone with the link"**: the Worker keeps Drive file IDs
  server-side (they are stripped from the player page and `catalog.json`
  responses) and proxies audio with range requests. But anyone who learns a
  file ID can download that file directly from Drive, bypassing the token.
  Treat IDs as secrets: never commit a real catalog to a public repo, never
  paste IDs into chats/issues. If an ID leaks, re-upload the file (new ID) or
  unshare it.
- **Workers KV / R2**: objects are only reachable through the Worker, so the
  token gate is the only door. KV caps values at 25 MiB (fine for 48 kbps
  chapters) and 1 GB total on the free plan.
- Responses carry `noindex` robots headers, `referrer-policy: no-referrer`,
  and private cache headers; the RSS feed includes `<itunes:block>Yes</itunes:block>`
  and must never be submitted to podcast directories.

## Progress codes

Progress export/import is plain text (`ABP1.` + base64url JSON) processed
entirely in the browser. Codes contain book id, chapter, position, speed, and
per-chapter positions — no token, no identity. Sharing a code shares only your
listening place.

## Agent / automation lessons

- **Clipboard isolation**: an agent's browser clipboard may not be the user's
  clipboard. Copying an API token out of a dashboard can silently fail or paste
  nothing. Prefer device-login flows that need no copy-paste:
  `npx wrangler login --device` (user approves a code in their own browser),
  `gh auth login --web`. If a token must be created, have the user paste it
  into a secret prompt themselves, and delete any token whose value was lost.
- **Secrets in repos**: before every push, grep for your real token, storage
  file IDs, account IDs, and email addresses. The templates here ship only
  placeholders (`REPLACE_WITH_…`).
- **Credential storage on agent VMs**: CLI logins (Wrangler, `gh`) may fall back
  to plaintext token files when no keyring exists. Know where they live,
  restrict permissions, and revoke (`wrangler logout`, `gh auth logout`, or the
  provider dashboard) when done.
- **Telegram bots**: the bot token is a full credential for the bot — keep it
  in an environment variable, never in code or git.

## Rights

Token gating limits exposure; it does not license anything. Public release
only for public-domain or owned/licensed titles. Private sharing of
in-copyright works is your legal responsibility in your jurisdiction.
