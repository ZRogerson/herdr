# Zro project board

The `zro` layout shows this board below its terminal section. The right drawer
keeps its full height. The board mod, its card editor, and project records are
tracked in this repo. The layout authors the board block as hidden, then this
machine's local layout state shows it. Other machines keep the terminal full
height when the mod is absent.

## Data and configuration

Cards and their Markdown notes live in `config/mods/zro-board/data/`.
`cards.json` holds card metadata; `notes/<card-id>.md` holds the note typed in
the Idea dialog. These records are tracked with the mods and installed with
the repo. The board imports existing linked worktree spaces as In progress
cards when they have no matching card.
Card checkout and repository paths are absolute paths on the machine where they
were created. On another machine, the board shows the cards but checkout
actions need those paths to exist there.

Optional settings live in the ignored file
`~/.config/herdr-app/data/zro-board-config.json`:

```json
{
  "github_poll_minutes": 10
}
```

The GitHub interval defaults to 10 minutes and is clamped to 5–60 minutes.
The board checks only In progress and Review cards,
one `gh pr view` or `gh pr list` call per card per interval, sequentially. The selected
repository's machine must have the GitHub CLI installed and authenticated.
Unavailable checks leave the card in its current stage.

The existing worktree dialog uses `settings.json`'s `worktrees.directory` on
the selected repository's machine. It currently requires a local `master`
branch for new branches. The board appends the Idea note to the existing Herdr
project note when the worktree starts.

Closing a Done card uses the existing worktree removal dialog. It requires
`archive_dir` in the ignored file `~/.config/herdr-app/data/zro-notes.json`;
the configured directory must exist. The dialog requires a completed work
summary and writes a Markdown archive there before removing the worktree.
It does not run `git push` on the archive directory.

## First iteration

Use `+` in Idea to make a card. Drag the `⠿` handle to another column. Backlog
holds cards between Idea and In progress without starting work. Moving a new
Idea or Backlog card to In progress creates its worktree and space; cancelling
the dialog leaves it in its current column. Moving an existing card back through
Idea or Backlog resumes its original worktree and space. Clicking an active card
selects its space. An open PR
moves the card to Review. A merged PR stays in Review until you drag it to Done
or back to Idea or Backlog for another iteration. Moving it back keeps its checkout
and branch; the prior PR is remembered so it does not move the card back to
Review. Use Spaces to archive and remove the checkout when ready.
Failed checks, requested changes, merge conflicts, and closed unmerged PRs are
marked for attention. `Close` on a Done card starts the archive and worktree
removal flow.

The × in the top right of an Idea card opens a confirmation dialog. A
note-only idea is removed from the board and its Markdown note is moved to
`notes/.trash/` for recovery. An Idea card with an existing checkout continues
to the archive and worktree removal dialog after confirmation.

The card editor saves title, branch, repository, and notes after changes. It
shows Saved or an error; Done flushes pending changes and closes the editor.
