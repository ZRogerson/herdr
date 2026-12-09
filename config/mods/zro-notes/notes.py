#!/usr/bin/env python3
"""Read or update the note for a Herdr project folder."""

import argparse
import fcntl
import os
from pathlib import Path
import re
import subprocess
import sys
import unicodedata


def app_home() -> Path:
    return Path(os.environ.get("HERDR_APP_HOME", "~/.config/herdr-app")).expanduser()


def project_note_path(folder: Path) -> Path:
    name = unicodedata.normalize("NFC", folder.name)
    slug = re.sub(r"^-+|-+$", "", re.sub(r"[^\w.\-]+", "-", name, flags=re.UNICODE))
    if not slug or slug in (".", ".."):
        raise ValueError("The project folder needs a name")
    return app_home() / "data" / "zro-notes" / "projects" / f"{slug}.md"


def previous_project_note_path(folder: Path) -> Path:
    return app_home() / "mods" / "zro-notes" / "projects" / project_note_path(folder).name


def legacy_note_path(folder: Path) -> Path:
    normalized = unicodedata.normalize("NFC", str(folder).replace("\\", "/").rstrip("/"))
    value = 0xCBF29CE484222325
    for char in normalized:
        value = ((value ^ ord(char)) * 0x100000001B3) & 0xFFFFFFFFFFFFFFFF
    name = normalized.rsplit("/", 1)[-1]
    slug = re.sub(r"[^\w.\-]+", "-", name, flags=re.UNICODE)[:64] or "worktree"
    signed = value if value < (1 << 63) else value - (1 << 64)
    hash_text = ("-" + format(-signed, "x")) if signed < 0 else format(signed, "x")
    return app_home() / "data" / "worktree-notes" / f"{slug}-{hash_text.rjust(16, '0')}.md"


def project_folder(cwd: str, explicit: str | None) -> Path:
    if explicit:
        folder = Path(explicit).expanduser().resolve()
    else:
        result = subprocess.run(
            ["git", "-C", cwd, "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, check=False,
        )
        folder = Path(result.stdout.strip()).resolve() if result.returncode == 0 else Path(cwd).resolve()
        parent = folder.parent
        if project_note_path(parent).exists() or previous_project_note_path(parent).exists():
            folder = parent
    if not folder.is_dir():
        raise ValueError(f"Project folder does not exist: {folder}")
    return folder


def ensure_note(folder: Path) -> Path:
    file = project_note_path(folder)
    file.parent.mkdir(parents=True, exist_ok=True)
    if file.exists():
        return file
    previous_file = previous_project_note_path(folder)
    if previous_file.exists():
        try:
            with file.open("x", encoding="utf-8") as note:
                note.write(previous_file.read_text(encoding="utf-8"))
        except FileExistsError:
            pass
        return file
    previous = []
    direct = legacy_note_path(folder)
    if direct.exists() and direct.read_text(encoding="utf-8").strip():
        previous.append(direct.read_text(encoding="utf-8").strip())
    for child in sorted(folder.iterdir()):
        if not child.is_dir() or not (child / ".git").is_file():
            continue
        old = project_note_path(child)
        if not old.exists():
            old = previous_project_note_path(child)
        if not old.exists():
            old = legacy_note_path(child)
        if old.exists() and old.read_text(encoding="utf-8").strip():
            previous.append(f"## {child.name}\n\n{old.read_text(encoding='utf-8').strip()}")
    content = (f"# {folder.name}\n\n" + "\n\n".join(previous) + "\n") if previous else (
        f"# {folder.name}\n\n## Current state\n\n## Completed\n\n## Next steps\n"
    )
    try:
        with file.open("x", encoding="utf-8") as note:
            note.write(content)
    except FileExistsError:
        pass
    return file


def append_note(file: Path, content: str) -> None:
    if not content.strip():
        raise ValueError("Refusing to append an empty note")
    with file.open("r+", encoding="utf-8") as note:
        fcntl.flock(note, fcntl.LOCK_EX)
        note.seek(0, os.SEEK_END)
        length = note.tell()
        separator = ""
        if length:
            note.seek(length - 1)
            if note.read(1) != "\n":
                separator = "\n"
        note.seek(0, os.SEEK_END)
        note.write(separator + content.rstrip("\n") + "\n")
        note.flush()
        os.fsync(note.fileno())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cwd", default=os.getcwd(), help="Current folder for project discovery")
    parser.add_argument("--project-dir", help="Exact project folder, useful when working in a child repo")
    parser.add_argument("command", choices=("path", "read", "append"))
    args = parser.parse_args()
    try:
        file = ensure_note(project_folder(args.cwd, args.project_dir))
        if args.command == "path":
            print(file)
        elif args.command == "read":
            sys.stdout.write(file.read_text(encoding="utf-8"))
        else:
            append_note(file, sys.stdin.read())
            print(file)
    except (OSError, ValueError) as error:
        print(f"project notes: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
