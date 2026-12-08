# Zro project board

The `zro` layout shows this board below its terminal section. The right drawer
keeps its full height. The board mod, its card editor, and project records are
tracked in this repo. The layout authors the board block as hidden, then this
machine's local layout state shows it. Other machines keep the terminal full
height when the mod is absent.

## Data and configuration

Card metadata lives in `config/mods/zro-board/data/cards.json`. Card notes are
the project notes in `config/mods/zro-notes/projects/`; the board and the Notes
panel edit the same file. These records are tracked with the mods and installed
with the repo. The board imports existing linked worktree spaces as In progress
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
branch for new branches.

Closing a project from the board or Spaces uses the same review dialog. Archive
uses `archive_dir` in the ignored file `~/.config/herdr-app/data/zro-notes.json`;
the configured directory must exist. Herdr prepares an AI summary from the
project note, lets the user review it, then writes the summary and source note
to the archive before removing the worktree. It does not run `git push` on the
archive directory.

## Board actions

The Backlog `+` creates a new space, as in the Spaces sidebar. Drag the `⠿`
handle to another column. Backlog holds cards before In progress. Moving a new
Backlog card to In progress creates its worktree and space; cancelling
the dialog leaves it in Backlog. Moving an existing card back to
Backlog resumes its original worktree and space. Clicking an active card
selects its space. An open PR
moves the card to Review. A merged PR stays in Review until you drag it to Done
or back to Backlog for another iteration. Moving it back keeps its checkout
and branch; the prior PR is remembered so it does not move the card back to
Review. Use Spaces to archive and remove the checkout when ready.
Failed checks, requested changes, merge conflicts, and closed unmerged PRs are
marked for attention. `Close` on a Done card starts the archive and worktree
removal flow.

The × on a card with a worktree opens the shared close dialog directly. It lists
the worktree, local branch, matching spaces, project note, and board card. The
user chooses Archive or Discard, then Cancel or Confirm. After the worktree and
local branch are removed, a worktree-specific project note moves to
`projects/.trash/` for recovery. A shared project note is kept. A note-only card
uses a similar review dialog and can archive its note before removal.

The card editor saves title, branch, repository, and notes after changes. It
shows Saved or an error; Done flushes pending changes and closes the editor.
