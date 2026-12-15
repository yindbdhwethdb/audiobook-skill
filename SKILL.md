---
name: audiobook
description: Create a chapter-by-chapter AI-narrated audiobook from a book text and share it privately with friends via a token-gated Cloudflare Worker player + private RSS feed (Google Drive / KV / R2 storage), with voice-sample approval gate, spoken provenance, progress codes, one-click full-zip download, a mainland-China-reachable pages.dev mirror, mobile-first player, and optional Telegram delivery. Use when a user asks to make an audiobook, narrate a book, or share audio privately.
---

# Audiobook production + private sharing

Distilled from a real end-to-end run (35 chapters, ~18 hours, deployed and
verified live). Follow the steps in order; do not skip the approval gates.
Templates referenced below live in `templates/` next to this file.

## 0. Intake and rights gate

Establish before producing anything:

- **Source text**: file, scan/OCR, or public-domain source. Note language and
  chapter structure.
- **Rights lane** — decide explicitly and record it:
  - *Public lane*: public-domain, or owned/licensed for audio. May go to
    podcast directories / public feeds.
  - *Private lane*: anything else. Token-gated sharing to known people only;
    never submit the feed to directories; keep `<itunes:block>Yes</itunes:block>`.
  Access control limits exposure; it does not change copyright.
- **Audience and devices**: browser only, podcast apps, Telegram, all three?
  This decides which delivery lanes you build.
- **Voice preferences**: language/accent, gender, pace, character. Ask, but
  decide by samples (next step), not descriptions.

## 1. Voice sampling gate (do not scale past this without approval)

1. Generate short samples (one representative paragraph, ~30–60 s) in 3–9
   candidate voices spanning the user's stated preferences. Same text for all.
2. Deliver samples with stable labels (Sample 1…N, voice name, one-line
   character). Let the user compare real audio, not descriptions.
3. A first pick is not final commitment — the user may ask for another round
   (different accents, etc.). Confirm the final voice explicitly.
4. Produce **chapter one only** in the chosen voice and get explicit assurance
   before synthesizing the rest. Long runs are costly to redo.

## 2. Text cleaning

- OCR output: fix hyphenation across line breaks, ligatures, running
  headers/footers, page numbers, footnote markers; normalize quotes/dashes.
- Split into chapters; keep a manifest (`chapters.json`: n, title, source
  file, char count). Sanity-check chapter count and order against the table
  of contents.
- Prepare TTS-friendly text: expand abbreviations that read badly, spell out
  numbers where the engine mangles them, keep paragraph breaks as pauses.
  Keep the cleaned text per chapter so re-synthesis is cheap.

## 3. Synthesis pipeline (resumable)

- One file per chapter; skip chapters whose output already exists and passes
  checks (duration > 0, size plausible) so an interrupted run resumes.
- **Spoken provenance intro** at the start of every chapter, e.g.:
  "Chapter twelve. Created <date time timezone> on the <platform> platform.
  Voice: <voice name>, <description>." Provenance matters to listeners and
  proves AI narration.
- Log per chapter: start/finish, duration, bytes, voice, engine. Report real
  numbers (total duration, total size) from the log, not estimates.
- Spot-check: listen to / transcribe the first minute of a few chapters;
  check for truncation at chapter ends.

## 4. Encoding and packaging

- Encode **48 kbps mono MP3** (24 kHz is enough for speech; ~21 MB/hour,
  streams fine on mobile data). Put the quality in the filename:
  `12-chapter-twelve-<voice>-<yyyymmdd-hhmm>-48kbps.mp3`.
  Keep higher-bitrate masters only if a public platform lane needs them
  (podcast platforms typically want 128 kbps).
- Package a full zip with `README.txt` (book, voice, platform, creation time,
  chapter list with durations) and a playlist (`.m3u`), plus `sha256sums`.
  Verify the zip (`unzip -t`) and record its sha256.
- If a file host refuses the full zip (size limits are common), split into
  part-zips by chapter ranges and say so plainly.
- Helper: `templates/scripts/package_zip.py`.

## 5. Storage: choose one

| Option | Free tier | Payment method? | Notes |
|---|---|---|---|
| Google Drive | 15 GB | No | Anyone-with-link files; IDs stay server-side; Worker range-proxies |
| Workers KV | 1 GB, 25 MiB/value | No | Chapter must fit 25 MiB (≈70 min at 48 kbps) |
| R2 | 10 GB-month, free egress | **Yes, to enable** | Cleanest; billing alert recommended |

Default to Drive when the user declines a payment method. Upload chapters to
a dedicated folder, share the folder/files "anyone with the link" (reader),
and record filename → file ID in a **private** `drive-file-ids.json`
(never commit it). Verify one file's range streaming byte-exactly before
uploading all (HTTP 206, correct `content-range`).
Helper: `templates/scripts/merge_drive_ids.py` (merges IDs into the catalog);
upload itself via your Drive connector/API/rclone — see comments there.

## 6. Catalog generation

`catalog.json` is the single source of truth: network name, books (id,
column, title, author, voice, voiceDescription, platform, language,
encoding, description), chapters (n, title, file, key, durationSecs, bytes,
createdAt, driveFileId). Generate `catalog.js` from it — never hand-edit
both. Helper: `templates/scripts/make_catalog.py` builds/refreshes the
catalog from a chapters directory + manifest and emits `catalog.js`.
Real catalogs contain storage IDs: keep them out of public repos; the
template ships placeholder IDs only.

## 7. Worker deploy (templates/worker/)

1. Copy `templates/worker/` to the project; put the real `catalog.json` /
   `catalog.js` in `src/`; set `name` in `wrangler.toml`.
   `compatibility_date` must not be in the future **in UTC** — if the user's
   local date is ahead of UTC, use yesterday's date.
2. First deploy may require registering a `workers.dev` subdomain in the
   Cloudflare dashboard — do that when Wrangler prompts.
3. Log in with the device flow: `npx wrangler login --device`. The user
   approves a code in their own browser. **Do not rely on copying an API
   token out of a dashboard** — an agent browser's clipboard is often isolated
   from the user's device, and the paste silently fails. If a token was
   created but its value lost, delete it in the dashboard.
4. Set the share secret: `openssl rand -hex 24`, then
   `npx wrangler secret put SHARE_TOKEN`. Store the value in a password
   manager or a `chmod 600` gitignored file. Never commit it.
5. `npx wrangler deploy`. Share link: `<worker-url>/s/<token>/`.
   Feed URL: `<worker-url>/s/<token>/feed/<book-id>.xml`.
6. Optional: custom domain + Cloudflare Access email-PIN allowlist as a
   second layer for the web player (podcast apps still use the token).

### Two hostnames: "the global one" and "the Chinese one"

`*.workers.dev` is DNS-poisoned / blocked in mainland China (the shared
suffix is singled out; Cloudflare itself is not). If any listener is in
mainland China, deploy the **same code** a second time as a Cloudflare
**Pages** project — `*.pages.dev` currently resolves cleanly there. Name
them with the user (real run: workers.dev = "the global one",
pages.dev = "the Chinese one") and keep both links in the share message.

```bash
# templates/worker/ already contains functions/[[path]].js (Pages adapter
# that forwards to the Worker fetch handler) and pages-dist/index.html.
npx wrangler pages project create <name> --production-branch main
# note the assigned hostname, e.g. <name>-d92.pages.dev
npx wrangler pages secret put SHARE_TOKEN --project-name <name>  # SAME token
npx wrangler pages deploy pages-dist --project-name <name> --branch main
```

Rules learned the hard way:
- Same token on both hostnames; rotating it cuts off both.
- Audio bytes are fetched server-side by Cloudflare, so Drive being
  unreachable from China does not matter — listeners only need the
  pages.dev hostname to resolve.
- A fresh Pages hostname may return 522 for a minute during propagation;
  recheck before debugging.
- `pages.dev` is also a shared suffix: clean today is not a guarantee.
  The durable fix is the user's own domain as a custom domain (expect
  Cloudflare free-edge latency/timeouts from mainland China; no ICP
  filing needed while hosting stays outside China).
- If the two sites must diverge (e.g. mobile improvements only on the
  Chinese one, global one byte-for-byte unchanged), fork the project
  directory per hostname, hash the untouched site's player page before
  and after, and keep catalogs in sync manually. Every code/catalog
  update redeploys **both** unless divergence is intentional.
- Verify the Chinese link from an actual mainland network without VPN;
  the agent usually cannot test that itself — say so and ask.

## 8. Verification checklist (run all, report results)

- [ ] No-token root returns 401; wrong token returns 401.
- [ ] Player loads with token, lists every chapter, sets cookie.
- [ ] Chapter plays; seeking mid-chapter works (range request → 206).
- [ ] RSS feed renders with one item per chapter and `<itunes:block>Yes</itunes:block>`.
- [ ] Player HTML and `/catalog.json` contain **no** Drive file IDs
      (including the zip `download.driveFileId` — public catalog keeps
      only filename + bytes).
- [ ] Full-zip download: no-token 401; range request 206 byte-exact
      against the local zip; invalid range 416; attachment filename.
- [ ] If a pages.dev mirror exists: same checks on that hostname, plus
      confirmation from a mainland-China network without VPN.
- [ ] Progress export → clear site data → import restores chapter, position,
      and speed; invalid code changes nothing and shows an error.
- [ ] `node test/worker.test.mjs` passes (mock storage, no account needed).
- [ ] Secret scan of anything you push/share: token, file IDs, account ID,
      email — none present.

## 9. Progress codes (cross-device place-keeping)

The player exports plain text: a human line
(`Example Book — Chapter two (2/35), 14:03 / 30:00, speed 1.25`) plus
`ABP1.` + base64url(JSON `{v:1, book, n, t, s, p, u}`) — position, speed,
per-chapter positions, timestamp. Import tolerates surrounding text, validates
everything before changing anything, and resumes playback. No server storage,
no accounts. Teach listeners: export on one device, paste anywhere (notes,
chat), import on the other.

## 9b. One-click full-zip download (preferred over Telegram for large files)

Upload the full-book zip to the same Drive folder; add
`download: {filename, bytes, driveFileId}` to the book in the catalog.
The player shows "Download full audiobook zip (N MB, resumable)" linking
to `/s/<token>/download/<book-id>.zip`; the Worker range-proxies it as an
attachment. Recipients never see a Drive link or file ID (no redirect;
network tab shows only your hostname), downloads resume after
interruption, and there is no expiry. This beats Telegram bots (50 MB
cap, part reassembly), expiring file-host links, and public GitHub
Releases (wrong lane for in-copyright titles) for known-people sharing.
Caveat to state: Drive files are anyone-with-link, so a leaked file ID
would bypass the token — IDs must never reach browsers (tested).

## 9c. Mobile-first player (Chrome Modern Web Guidance)

Use the Modern Web Guidance skill (developer.chrome.com/docs/
modern-web-guidance; `npx modern-web-guidance@latest search/retrieve`,
guides `form-factor-adaptation` + `responsive-design`) for player UI.
Template already applies: `viewport-fit=cover` + safe-area insets,
44px touch targets under `@media (pointer: coarse)`, sticky blurred
player bar with `scroll-padding-bottom`, fluid `clamp()` type, `100dvh`,
`overflow-wrap: anywhere` for long feed links (no horizontal scroll at
320px), 16px textarea font (prevents iOS focus zoom), text-wrap
balance/pretty, and Media Session API (lock-screen title/author/album,
prev/next, +/-15s seek). Keep the audio element native — platform
controls beat custom ones for accessibility and background playback.

## 10. Sharing

- Send the token link to known people with one line of instructions
  (browser: tap chapter; podcast app: add feed URL). State plainly that
  anyone with the link can listen and forward it.
- Rotate the token to revoke everyone; re-share the new link.
- For expiring public file links (zip downloads), always state the expiry.

## 11. Telegram delivery (optional lane)

- Bot API `sendDocument` limit is **50 MB** per file (bots cannot use the
  2 GB user limit). At 48 kbps a chapter is ~10 MB, so single chapters fit;
  zips usually don't — split into ≤45 MB parts (by chapter ranges) with a
  manifest message listing part → chapters + sha256.
- Helper: `templates/scripts/telegram_send.py` (token from `TELEGRAM_BOT_TOKEN`
  env var, splits/checks sizes, sends with captions). Never hardcode the bot
  token; it is a full credential for the bot.
- Send a sample chapter first and confirm receipt/playback before bulk sends.
- Prefer the one-click zip download (9b) for large files; Telegram is a
  fallback lane, and a stored bot token may be dead — test `getMe`
  before promising delivery. Single-file >50 MB needs a local Bot API
  server (2 GB cap) — rarely worth maintaining.

## Troubleshooting (from real failures)

| Symptom | Cause / fix |
|---|---|
| Wrangler deploy rejects `compatibility_date` | Date is in the future in UTC (local timezone ahead). Use UTC today or earlier. |
| API token "copied" from dashboard pastes as empty/wrong | Agent-browser clipboard isolated from user device. Use `wrangler login --device`; delete the orphaned token. |
| First deploy asks for subdomain | Register the `workers.dev` subdomain in the dashboard, redeploy. |
| R2 enablement demands payment method | Expected even for free tier. Use Drive (15 GB) or KV (1 GB) instead, or add card + billing alert. |
| Seeking doesn't work / restarts chapter | Range header not forwarded/handled. Proxy must forward `Range` and return 206 + `content-range`; verify byte-exact. |
| Drive download returns HTML interstitial | Use `drive.usercontent.google.com/download?id=…&export=download&confirm=t` and follow redirects. |
| File host refuses full-book zip | Split into part-zips by chapter ranges; publish sha256 for each. |
| Telegram rejects document | >50 MB bot limit. Split; check size before sending. |
| Feed appears in podcast directories | You submitted it, or missing `<itunes:block>`. Private feeds: block tag + never submit. |
| Player page leaks storage IDs | Strip `driveFileId` server-side before rendering (template does this; keep the test). |
| Voice pick treated as final, user wanted more samples | Sampling is a gate: confirm final voice + chapter one explicitly before the full run. |
| Link dead in mainland China, fine elsewhere | `workers.dev` suffix blocked/DNS-poisoned there. Deploy pages.dev mirror (same token) or bind own domain; verify from mainland network without VPN. |
| Fresh pages.dev returns 522 | Hostname propagation. Wait ~1 minute and recheck before debugging. |
| Download recipients see Drive link | They must not: proxy server-side, no redirect, strip `download.driveFileId` from public catalog, test for ID leakage. |
| Chapter audio truncated / wrong order | Manifest-driven pipeline; verify duration/bytes per chapter and spot-check ends. |

## Security summary

See `SECURITY.md`: token = key, rotate to revoke; Drive IDs are secrets;
clipboard isolation; credential files on agent VMs may be plaintext —
restrict and revoke; grep before pushing anything public.
