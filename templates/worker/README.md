# Worker template — private audiobook player + RSS

Token-gated Cloudflare Worker: web player (resume, speed, sleep timer,
progress codes), private RSS per book (`<itunes:block>Yes</itunes:block>`),
range streaming from Google Drive (default), Workers KV, or R2.

## Deploy

Prerequisites: Cloudflare account, Node.js, chapter MP3s uploaded to storage,
real `src/catalog.json` + generated `src/catalog.js` (see
`../scripts/make_catalog.py`). The shipped catalog is an example with
placeholder Drive IDs — replace it, and keep the real one out of public repos.

```bash
npm install
npx wrangler login --device        # approve the code in your own browser;
                                   # avoids clipboard copy of API tokens
openssl rand -hex 24               # generate the share token
npx wrangler secret put SHARE_TOKEN # paste it here; store it safely
npx wrangler deploy
```

First deploy may ask you to register a `workers.dev` subdomain in the
dashboard. `compatibility_date` in `wrangler.toml` must not be in the future
in UTC.

Share link: `<worker-url>/s/<token>/`
Feed URL: `<worker-url>/s/<token>/feed/<book-id>.xml` (also on the player page).

## Test

```bash
npm test   # mock storage, no account needed
```

## Adding a book

1. Produce chapters (48 kbps MP3, spoken provenance intro).
2. Upload to Drive/KV/R2; record IDs privately.
3. Regenerate catalog (`../scripts/make_catalog.py`, `../scripts/merge_drive_ids.py`).
4. `npx wrangler deploy`, then run the verification checklist in `../../SKILL.md`.
