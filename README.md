# audiobook-skill

A reusable **agent skill** for turning a book into a chapter-by-chapter AI-narrated
audiobook and sharing it **privately with friends** — a token-gated web player,
a private podcast (RSS) feed for podcast apps, per-device resume, and plain-text
progress codes to move your place between devices. No app to install, no public
listing, and it runs on free tiers.

Point any AI agent (Claude, Codex, Muse, …) at [`SKILL.md`](SKILL.md) and ask it
to make you an audiobook. The skill is the step-by-step playbook; [`templates/`](templates/)
contains the deployable Cloudflare Worker and helper scripts it uses.

## What you get

- **Production pipeline** — voice sampling with a human approval gate (compare
  short samples, approve chapter one, *then* scale), OCR/text cleaning, resumable
  per-chapter synthesis, spoken provenance intro in every chapter (creation time,
  platform, voice), 48 kbps mono MP3, zip packaging with checksums.
- **Private sharing** — one Cloudflare Worker serves everything behind a secret
  share token: `https://<your-worker>.workers.dev/s/<token>/`
  - Web player: chapters, resume position per device, playback speed, sleep
    timer, auto-next chapter.
  - Private RSS per book (`<itunes:block>Yes</itunes:block>`, never submitted to
    directories) — friends add it by URL in Pocket Casts / Apple Podcasts.
  - HTTP range streaming, so seeking and resume work in browsers and podcast apps.
  - **One-click full-zip download** — resumable, token-gated, recipients
    never see a Google Drive link.
  - **Two hostnames** — workers.dev ("the global one") plus a pages.dev
    mirror ("the Chinese one") for mainland-China reachability, where
    `workers.dev` is blocked; same token, same library.
  - **Mobile-first player** — 44px touch targets, safe-area insets,
    sticky player bar, lock-screen Media Session controls (Chrome
    Modern Web Guidance).
  - **Progress codes**: export your place as plain text (a human-readable line
    plus an `ABP1.…` code), paste it on another device, resume exactly there.
    Nothing is stored on the server.
- **Optional Telegram delivery** — send chapter/part zips via a bot, respecting
  Telegram's 50 MB `sendDocument` limit by splitting.

## Architecture

```
 book text ──► clean ──► voice samples ──► human approves voice + chapter 1
                                                    │
                              resumable TTS pipeline ▼
                              chapter MP3s (48 kbps mono, spoken provenance)
                                                    │
                    ┌───────────────────────────────┼────────────────────────┐
                    ▼                               ▼                        ▼
             zip parts (≤50 MB               Google Drive folder      catalog.json
             for Telegram)                   anyone-with-link,        (metadata +
                                             IDs kept server-side)    Drive file IDs)
                                                    │                        │
                                                    └──────────┬─────────────┘
                                                               ▼
                                          Cloudflare Worker (free tier)
                                          token gate on every route
                                          ├─ /s/<token>/            web player
                                          ├─ /s/<token>/feed/*.xml  private RSS
                                          ├─ /s/<token>/audio/*     range proxy to Drive
                                          └─ /s/<token>/download/*  full-zip download
                                          (deploy twice: workers.dev + pages.dev mirror)
                                                               │
                                          friends: browser or podcast app
```

Storage alternatives the Worker also supports: Workers KV (1 GB free, no payment
method) and R2 (10 GB free, but enabling it requires a payment method on file).
Google Drive (15 GB free) is the default in the templates because most people
already have it.

## Quickstart (human + agent)

1. Clone this repo and give your agent [`SKILL.md`](SKILL.md) plus the book text
   and your rights basis (public domain / owned / licensed / private-only).
2. The agent offers voice samples; you pick one and approve chapter one before
   the full run.
3. The agent produces chapter MP3s, uploads them to a Drive folder shared
   "anyone with the link", generates the catalog, and deploys
   [`templates/worker/`](templates/worker/) with Wrangler
   (`npx wrangler login --device` works even when clipboard copy is impossible).
4. You get one share link. Send it to known people; rotate the token to revoke.

Manual deploy of just the player is also possible — see
[`templates/worker/README.md`](templates/worker/README.md).

## Costs (free tiers)

| Piece | Free tier | Notes |
|---|---|---|
| Cloudflare Workers | 100k requests/day | Player + RSS + audio proxy |
| Google Drive | 15 GB | ~40 hours of audio at 48 kbps per GB |
| Workers KV (alt.) | 1 GB, 25 MiB/value | No payment method needed |
| R2 (alt.) | 10 GB-month, free egress | Needs payment method on file to enable |
| Telegram bot | Free | 50 MB per `sendDocument` — split zips |

## Rights note

Access control limits exposure; it does not change copyright. Only publish
publicly (directories, public feeds, stores) titles that are public-domain or
that you own/license for audio. In-copyright titles belong in the private,
token-gated lane shared with known people — and even then, know your local law.
See [`SECURITY.md`](SECURITY.md) for the privacy model and its limits.

## License

MIT — see [`LICENSE`](LICENSE). The templates contain no real tokens, file IDs,
or book content; bring your own.
