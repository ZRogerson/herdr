---
name: herdr-worktree-notes
description: Read and update the local Markdown note for the current Herdr linked worktree when sharing task context across its agents or when asked to maintain worktree notes.
---

# Herdr worktree notes

Each linked worktree has one local note outside its repository. Use it for task context that another agent in this worktree should be able to pick up. Do not put the note in the project checkout or commit it to the project repo.

Run the helper from the worktree or pass `--cwd <folder>` before the command:

```sh
python3 ~/.config/herdr-app/mods/zro-notes/notes.py read
python3 ~/.config/herdr-app/mods/zro-notes/notes.py path
```

The helper rejects the main checkout and reports the exact note path used by Herdr's Notes pane. Read the current note before changing it and preserve other agents' entries. Update it when shared task context changes, not after every command.

## Note structure

Keep the note short enough to read in under a minute. It has exactly three sections, in this order:

```md
# <Project name>

<One to three sentences: what this work is and why.>

**Need to know**
- <Constraint, convention, gotcha, or location a newcomer would otherwise get wrong>
- <Keep to about 5 bullets; replace stale ones instead of adding>

## Decisions
- YYYY-MM-DD: <Decision and the reason, one line.>

## Open questions / next steps
- [ ] <Next step or unresolved question>
```

Rules:

- **Summary and Need to know** describe the current state. Edit them in place when they change; never append a second summary.
- **Decisions** is a timeline, oldest first, one line each. Record only choices that shape the work or that someone might otherwise reopen (direction chosen, option rejected, scope cut). Leave out progress, command output, file lists, test results, and anything already visible in git or the PR.
- **Open questions / next steps** is the live to-do list. Check off or delete items when done, so it only holds what is still open.
- Do not keep a running log or status history. If a line would not help an agent starting cold, leave it out.
- When an existing note has grown past this shape, condense it into the structure above rather than appending to it.

## Updating

Because the summary, need-to-know list, and next steps change in place, prefer editing the file directly: run `path`, edit that file, then reread it.

`append` adds to the end of the file, which is the wrong place for Decisions entries once the note has an Open questions section. Use it only when the note is empty and you are writing the initial structure:

```sh
python3 ~/.config/herdr-app/mods/zro-notes/notes.py append <<'NOTE'
<Markdown to add>
NOTE
```

If the Notes pane has an unsaved edit, its optimistic save may report a conflict rather than overwrite an agent's update; reconcile the two versions before continuing.
