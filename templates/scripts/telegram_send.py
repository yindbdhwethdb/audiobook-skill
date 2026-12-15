#!/usr/bin/env python3
"""Send audiobook files to a Telegram chat via a bot (sendDocument).

Telegram bots are limited to 50 MB per sendDocument (the 2 GB limit is for
user accounts). At 48 kbps a chapter is ~10 MB and fits; full-book zips do
not — split first with package_zip.py --max-mb 45.

Setup: create a bot with @BotFather, get its token, message the bot once,
then read your chat id from https://api.telegram.org/bot<TOKEN>/getUpdates.
The bot token is a full credential: pass it via the TELEGRAM_BOT_TOKEN
environment variable, never hardcode or commit it.

Usage:
  TELEGRAM_BOT_TOKEN=... python3 telegram_send.py --chat-id 123456789 \
      --caption "Example Book, part 1" example-book-part1.zip
  ... --dry-run   # check sizes only, send nothing
"""
import argparse, json, os, pathlib, sys, urllib.request, uuid

LIMIT = 50 * 1000 * 1000  # Telegram bot sendDocument limit

def send(token: str, chat_id: str, path: pathlib.Path, caption: str) -> dict:
    boundary = uuid.uuid4().hex
    body = b""
    for name, value in [("chat_id", chat_id), ("caption", caption)]:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\""
                 f"\r\n\r\n{value}\r\n").encode()
    body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"document\"; "
             f"filename=\"{path.name}\"\r\nContent-Type: application/octet-stream\r\n\r\n").encode()
    body += path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendDocument", data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read())

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chat-id", required=True)
    ap.add_argument("--caption", default="")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("files", nargs="+")
    args = ap.parse_args()

    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    if not token and not args.dry_run:
        print("set TELEGRAM_BOT_TOKEN in the environment", file=sys.stderr); return 1

    for name in args.files:
        path = pathlib.Path(name)
        size = path.stat().st_size
        if size > LIMIT:
            print(f"{path}: {size/1e6:.1f} MB exceeds Telegram's 50 MB bot limit; "
                  "split with package_zip.py --max-mb 45", file=sys.stderr)
            return 1
        if args.dry_run:
            print(f"dry-run ok: {path} {size/1e6:.1f} MB")
            continue
        result = send(token, args.chat_id, path, args.caption or path.name)
        if not result.get("ok"):
            print(f"{path}: Telegram error {result}", file=sys.stderr); return 1
        print(f"sent {path} ({size/1e6:.1f} MB), message_id "
              f"{result['result']['message_id']}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
