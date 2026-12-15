#!/usr/bin/env python3
"""Build/refresh catalog.json + catalog.js from a chapters directory.

Usage:
  python3 make_catalog.py --chapters-dir ./chapters \
      --book-id example-book --title "Example Book" --author "Example Author" \
      --voice "Example Voice" --platform "Example Platform" \
      --out-dir ../worker/src

Chapter files must sort in reading order (zero-padded numbers, e.g.
01-chapter-one-...-48kbps.mp3). Duration is read with ffprobe if available,
else estimated from bytes at 48 kbps. Existing driveFileId values in an
existing catalog.json are preserved by filename. The real catalog contains
storage IDs: keep it out of public repos.
"""
import argparse, json, pathlib, re, subprocess, sys
from datetime import datetime, timezone

def duration_secs(path: pathlib.Path, size: int) -> int:
    try:
        out = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30)
        return int(float(out.stdout.strip()))
    except Exception:
        return round(size * 8 / 48000)  # estimate at 48 kbps

def chapter_title(filename: str, n: int) -> str:
    stem = re.sub(r"^\d+[-_ ]*", "", pathlib.Path(filename).stem)
    stem = re.sub(r"-\d{8}-\d{4}.*$", "", stem)  # drop timestamp/quality tail
    words = stem.replace("-", " ").replace("_", " ").strip()
    return words[:1].upper() + words[1:] if words else f"Chapter {n}"

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--chapters-dir", required=True)
    ap.add_argument("--book-id", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--author", default="")
    ap.add_argument("--voice", default="")
    ap.add_argument("--voice-description", default="")
    ap.add_argument("--platform", default="")
    ap.add_argument("--column", default="Fiction")
    ap.add_argument("--language", default="en_GB")
    ap.add_argument("--network", default="Audiobooks")
    ap.add_argument("--description", default="Chapter-by-chapter AI narration. Private sharing to known people.")
    ap.add_argument("--out-dir", default=".")
    args = ap.parse_args()

    files = sorted(pathlib.Path(args.chapters_dir).glob("*.mp3"))
    if not files:
        print("no .mp3 files found", file=sys.stderr); return 1

    out = pathlib.Path(args.out_dir); out.mkdir(parents=True, exist_ok=True)
    old_ids = {}
    old_path = out / "catalog.json"
    if old_path.exists():
        old = json.loads(old_path.read_text())
        for book in old.get("books", []):
            for ch in book.get("chapters", []):
                if ch.get("driveFileId"):
                    old_ids[ch["file"]] = ch["driveFileId"]

    chapters = []
    for i, f in enumerate(files, 1):
        size = f.stat().st_size
        ch = {
            "n": i,
            "title": chapter_title(f.name, i),
            "file": f.name,
            "key": f"books/{args.book_id}/chapters/{f.name}",
            "durationSecs": duration_secs(f, size),
            "bytes": size,
            "createdAt": datetime.fromtimestamp(f.stat().st_mtime, timezone.utc).isoformat(),
        }
        if f.name in old_ids:
            ch["driveFileId"] = old_ids[f.name]
        chapters.append(ch)

    catalog = {"network": args.network, "books": [{
        "id": args.book_id, "column": args.column, "title": args.title,
        "author": args.author, "voice": args.voice,
        "voiceDescription": args.voice_description, "platform": args.platform,
        "language": args.language, "encoding": "MP3 48 kbps mono 24 kHz",
        "description": args.description, "chapters": chapters,
    }]}
    (out / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n")
    (out / "catalog.js").write_text(
        "// Generated from catalog.json — regenerate both when adding books.\n"
        "// Contains storage IDs: keep the real catalog out of public repos.\n"
        "export default " + json.dumps(catalog, indent=2) + ";\n")
    total = sum(c["durationSecs"] for c in chapters)
    print(f"{len(chapters)} chapters, {total//3600}h {total%3600//60:02d}m, "
          f"{sum(c['bytes'] for c in chapters)/1e6:.1f} MB -> {out}/catalog.json + catalog.js")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
