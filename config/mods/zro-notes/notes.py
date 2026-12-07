#!/usr/bin/env python3
"""Find or append to the local Herdr note for the current linked worktree."""

import argparse
import fcntl
import os
from pathlib import Path
import subprocess
import sys
import unicodedata


def worktree_root(cwd: str) -> Path:
    result = subprocess.run(
        ["git", "-C", cwd, "rev-parse", "--show-toplevel"],
        capture_output=True, text=True, check=False,
    )
    if result.returncode:
        raise ValueError("Current folder is not in a Git worktree")
    root = Path(result.stdout.strip())
    if not (root / ".git").is_file():
        raise ValueError("Notes are available for linked worktrees, not the main checkout")
    return root


def note_path(root: Path) -> Path:
    # Match store.js: normalized path, signed 64-bit FNV-1a over Unicode code points.
    path = unicodedata.normalize("NFC", str(root).replace("\\", "/").rstrip("/"))
    value = 0xCBF29CE484222325
    for char in path:
        value = ((value ^ ord(char)) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    name = path.rsplit("/", 1)[-1]
    slug = []
    last_invalid = False
    for char in name:
        allowed = unicodedata.category(char)[0] in "LN" or char in "._-"
        if allowed:
            slug.append(char)
        elif not last_invalid:
            slug.append("-")
        last_invalid = not allowed
    short = "".join(slug).encode("utf-16-le")[:128].decode("utf-16-le", "ignore") or "worktree"
    app_home = Path(os.environ.get("HERDR_APP_HOME", "~/.config/herdr-app")).expanduser()
    signed = value if value < (1 << 63) else value - (1 << 64)
    hash_text = ("-" + format(-signed, "x")) if signed < 0 else format(signed, "x")
    return app_home / "data" / "worktree-notes" / f"{short}-{hash_text.rjust(16, '0')}.md"


def ensure_note(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.touch(exist_ok=True)


def append_note(path: Path, text: str) -> None:
    if not text.strip():
        raise ValueError("Refusing to append an empty note")
    with path.open("r+", encoding="utf-8") as note:
        fcntl.flock(note, fcntl.LOCK_EX)
        note.seek(0, os.SEEK_END)
        length = note.tell()
        separator = ""
        if length:
            note.seek(length - 1)
            if note.read(1) != "\n":
                separator = "\n"
        note.seek(0, os.SEEK_END)
        note.write(separator + text.rstrip("\n") + "\n")
        note.flush()
        os.fsync(note.fileno())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cwd", default=os.getcwd(), help="Folder inside the target worktree")
    parser.add_argument("command", choices=("path", "read", "append"))
    args = parser.parse_args()
    try:
        path = note_path(worktree_root(args.cwd))
        ensure_note(path)
        if args.command == "path":
            print(path)
        elif args.command == "read":
            sys.stdout.write(path.read_text(encoding="utf-8"))
        else:
            append_note(path, sys.stdin.read())
            print(path)
    except (OSError, ValueError) as error:
        print(f"worktree notes: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
