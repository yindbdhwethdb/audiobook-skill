#!/usr/bin/env python3
"""Merge Google Drive file IDs into catalog.json and regenerate catalog.js.

Uploading itself is environment-specific — use whichever route your agent has:
  * a Google Drive connector / MCP tool (upload file, share anyone-with-link,
    read back the file ID),
  * rclone:  rclone copy ./chapters gdrive:AudiobookLibrary/ExampleBook
             rclone link gdrive:AudiobookLibrary/ExampleBook/<file>  (share)
  * the Drive API with your own OAuth client / service account.
Whichever route: share each file "anyone with the link" (reader), and record
filename -> file ID in a PRIVATE drive-file-ids.json like:
  {"01-chapter-one-...-48kbps.mp3": "REPLACE_WITH_DRIVE_FILE_ID_1", ...}
Drive IDs are secrets (anyone with an ID can download the file directly):
never commit drive-file-ids.json or a real catalog to a public repo.

Usage:
  python3 merge_drive_ids.py --ids drive-file-ids.json --catalog-dir ../worker/src
"""
import argparse, json, pathlib, sys

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", required=True, help="private JSON: filename -> Drive file ID")
    ap.add_argument("--catalog-dir", default=".")
    args = ap.parse_args()

    ids = json.loads(pathlib.Path(args.ids).read_text())
    cat_dir = pathlib.Path(args.catalog_dir)
    catalog = json.loads((cat_dir / "catalog.json").read_text())

    missing = []
    for book in catalog["books"]:
        for ch in book["chapters"]:
            if ch["file"] in ids:
                ch["driveFileId"] = ids[ch["file"]]
            elif not ch.get("driveFileId"):
                missing.append(ch["file"])
    if missing:
        print("missing Drive IDs for:", *missing, sep="\n  ", file=sys.stderr)
        return 1

    (cat_dir / "catalog.json").write_text(json.dumps(catalog, indent=2) + "\n")
    (cat_dir / "catalog.js").write_text(
        "// Generated from catalog.json — regenerate both when adding books.\n"
        "// Contains storage IDs: keep the real catalog out of public repos.\n"
        "export default " + json.dumps(catalog, indent=2) + ";\n")
    print(f"merged {len(ids)} Drive IDs into {cat_dir}/catalog.json + catalog.js")
    print("reminder: verify one file streams with HTTP 206 before deploying")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
