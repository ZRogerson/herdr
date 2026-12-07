---
name: herdr-worktree-notes
description: Maintain a concise Markdown handoff note for the current Herdr linked worktree when sharing task context across its agents or when asked to update worktree notes.
---

# Herdr worktree notes

Each linked worktree has one local note outside its repository. It is a quick handoff for agents in that worktree, not a running log. Do not put it in the project checkout or commit it to the project repo.

Run the helper from the worktree or pass `--cwd <folder>` before the command:

```sh
python3 ~/.config/herdr-app/mods/zro-notes/notes.py read
python3 ~/.config/herdr-app/mods/zro-notes/notes.py path
```

The helper rejects the main checkout and reports the exact path used by Herdr's Notes pane. Read the note before changing it, then edit that file. Aim for roughly 200 words or less; shorten older material when an update would make it longer.

Use this shape:

```markdown
# Project or task
One or two sentences on the goal and current state.

## Need to know
- Three to five facts, constraints, or links needed to resume the work.

## Decisions
- YYYY-MM-DD — Important choice and its reason or consequence.

## Open questions / next steps
- The next concrete action or unresolved question.
```

Rewrite the summary and next steps as the work changes. Keep decisions in date order, and add an entry only for a choice that will still matter to the next agent. Do not record commands, routine progress, test output, or a transcript. Replace superseded facts and completed steps instead of accumulating them. Preserve still-relevant decisions from other agents.

Reread after editing. If another agent or the Notes pane changed the file meanwhile, reconcile their changes before writing again; the pane may report a save conflict rather than overwrite them.
