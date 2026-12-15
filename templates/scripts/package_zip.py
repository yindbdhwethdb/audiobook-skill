#!/usr/bin/env python3
"""Package chapter MP3s into a verified zip (plus optional size-limited parts).

Writes README.txt + playlist.m3u into the archive, prints sha256 for every
zip, and with --max-mb splits into part-zips by chapter ranges (needed for
file hosts with size caps and Telegram's 50 MB bot limit).

Usage:
  python3 package_zip.py --chapters-dir ./chapters --name example-book-audiobook \
      --title "Example Book" --voice "Example Voice" --platform "Example Platform"
  python3 package_zip.py ... --max-mb 45   # also write -part1.zip, -part2.zip, ...
"""
import argparse, hashlib, pathlib, zipfile
from datetime import datetime, timezone

def sha256(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def write_zip(path: pathlib.Path, files, readme: str, playlist: str) -> None:
    with zipfile.ZipFile(path, "w", zipfile.ZIP_STORED) as z:  # MP3s don't compress
        z.writestr("README.txt", readme)
        z.writestr("playlist.m3u", playlist)
        for f in files:
            z.write(f, f"chapters/{f.name}")
    with zipfile.ZipFile(path) as z:
        bad = z.testzip()
    if bad:
        raise SystemExit(f"zip verification failed at {bad}")
    print(f"{path}  {path.stat().st_size/1e6:.1f} MB  sha256 {sha256(path)}")

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chapters-dir", required=True)
    ap.add_argument("--name", required=True, help="archive base name, no extension")
    ap.add_argument("--title", default="")
    ap.add_argument("--voice", default="")
    ap.add_argument("--platform", default="")
    ap.add_argument("--max-mb", type=float, default=0, help="also split into parts under this size")
    ap.add_argument("--out-dir", default=".")
    args = ap.parse_args()

    files = sorted(pathlib.Path(args.chapters_dir).glob("*.mp3"))
    if not files:
        raise SystemExit("no .mp3 files found")
    out = pathlib.Path(args.out_dir); out.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    readme = (f"{args.title or args.name}\nAI narration: {args.voice} on the {args.platform} platform.\n"
              f"Packaged {stamp}. {len(files)} chapters, MP3 48 kbps mono.\n"
              "Private sharing to known people.\n\nChapters:\n"
              + "\n".join(f"  {f.name}" for f in files) + "\n")
    playlist = "#EXTM3U\n" + "\n".join(f"chapters/{f.name}" for f in files) + "\n"

    write_zip(out / f"{args.name}.zip", files, readme, playlist)

    if args.max_mb:
        limit = int(args.max_mb * 1_000_000)
        parts, current, size = [], [], 0
        for f in files:
            if current and size + f.stat().st_size > limit:
                parts.append(current); current, size = [], 0
            current.append(f); size += f.stat().st_size
        if current:
            parts.append(current)
        for i, part in enumerate(parts, 1):
            write_zip(out / f"{args.name}-part{i}.zip", part,
                      readme + f"\nPart {i} of {len(parts)}: {part[0].name} .. {part[-1].name}\n",
                      "#EXTM3U\n" + "\n".join(f"chapters/{f.name}" for f in part) + "\n")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
