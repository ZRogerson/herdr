# Herdr zro setup

This repo contains my personal Herdr desktop setup, based on Herdr 0.1.16. On
this Mac, `~/.config/herdr-app` is a symlink to `~/dev/personal/herdr/config`.
Edits under `config/` affect the live app.

| Path | Contents |
| --- | --- |
| `config/layouts/zro.json` and `zro.svg` | zro layout and preview |
| `config/themes/zro-grid.json` | Zro Grid theme |
| `config/mods/` | Supporting mods and their assets |
| `config/mods/projects/data/cards.json` | Local project cards and workflow stages (Git-ignored) |
| `config/keys.json` and `config/settings.json` | Shortcuts and app preferences |

Herdr writes local state, bundled defaults, and program icons into this
directory. Git ignores those paths. `zro` uses some bundled mods and assets
that Herdr supplies on first launch. New custom layouts, themes, mods, and
assets can be added with ordinary `git add`.

## Projects and worktrees

Each Herdr space is a project, with tabs and agents for its active work. The
Projects board stores the same projects as cards and tracks their workflow stage.
The Herdr UI workspace is the exception. The sidebar shows projects in progress,
with repository and branch details as subtext. The board, sidebar, editor,
columns, cards, and agent bars live in `config/mods/projects/`. Cards stay local
in `config/mods/projects/data/cards.json`; notes stay local under
`config/data/zro-notes/projects/`. The four columns scroll horizontally when
space is narrow.

The project menu can open or create a Git worktree for another project space.
Enter an exact branch name to open an existing checkout, create a checkout for
an existing local branch, or create a new branch from local `master`. Existing
project spaces are selected instead of duplicated. Removing a project checkout
also removes its local branch, including an unmerged branch; remote branches
are untouched. The dialog reviews the worktree before removal.

Drag a space card to change its order within the same machine. Drag an agent
card onto another card in its group to reorder them; sub-agents stay with their
parent. Agent card order is saved locally and also controls next/previous agent
navigation.

## Project notes and agent skill

The **Notes** button opens one Markdown note for the selected Herdr project.
Projects outside a Git checkout use the space's stable ID for the note filename,
so projects sharing `~/dev` have separate notes and renaming does not change
the file. The Projects sidebar creates the note when the space appears, updates
its heading on rename, and moves it to local trash when the space closes.
Checkout notes continue to use their folder name and are moved to trash when
the worktree is removed. Notes live in the Git-ignored
`config/data/zro-notes/projects/` directory. Opening an older folder note
carries forward matching worktree content from `config/data/worktree-notes/`;
the originals remain as recovery copies. Agents use
`config/mods/zro-notes/notes.py read` or `path` from a Herdr terminal to
access the same note; outside Herdr, pass `--space-id <id>` for a project
without a checkout or `--project-dir <folder>` for a checkout. The main agent
keeps the note current, including results from subagents and every repository
in the project.

Worktree removal uses the tracked `config/mods/zro-notes/archive.py` to draft
a reviewable summary and archive completed work. Configure the destination in
the local, Git-ignored `config/data/zro-notes.json`:

```json
{ "archive_dir": "/absolute/path/to/archives" }
```

The close dialog defaults to **Archive completed work**; uncheck it to
remove the worktree without drafting or archiving completed work. When checked, the
archive location is added to the retained project note. The **Archive completed work**
button in the Notes pane archives a phase while the project stays open. It
writes a summary of changes since the previous phase and a full source snapshot
to the configured archive, then adds its path to the local note. Without the
config, worktree removal skips the archive step and the pane action reports the
missing destination. The project
note remains after a worktree is removed when it is shared with a parent project.

The reusable skill is in `skills/herdr-worktree-notes/`. On each Mac, from this
repo's root, link it into the local agent skill directories:

```sh
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s "$PWD/skills/herdr-worktree-notes" ~/.agents/skills/herdr-worktree-notes
ln -s "$PWD/skills/herdr-worktree-notes" ~/.claude/skills/herdr-worktree-notes
```

Codex discovers `~/.agents/skills`; Claude discovers `~/.claude/skills`.
The main agent reads the project note at the start of Herdr project work and
updates it before finishing, including work done by subagents. The Markdown
notes stay only on the machine where the projects live.

Check worktree behavior with `node --test tests/zro-worktree.test.cjs`.

## Included mods and credits

I include modified copies of other authors’ mods alongside the mods I use
to tie the `zro` layout together. These credits identify the upstream
projects and contributors.

| Included mod | Credit |
| --- | --- |
| `better-changes` | [Munza · Better Changes](https://github.com/munza/herdr-mods/tree/main/better-changes) |
| `drover-files` | [Drover Files contributors](config/mods/drover-files/NOTICE), based on Herdr’s Files mod |
| `drover-open` | [Drover Open contributors](config/mods/drover-open/NOTICE) |
| `drover-viewer` | [Drover Viewer contributors](config/mods/drover-viewer/NOTICE) |
| `agent-name-prompt` | Adapted from the [Herdr](https://github.com/herdrdev/herdr-app) Prompt mod |
| `zro-menu` | Adapted from Herdr’s Menu mod |
| `zro-new-menu` | Adapted from Herdr’s New Menu mod |
| `zro-tabs` | Adapted from Herdr’s Tabs mod |
| `zro-worktree` | Adapted from Herdr’s Worktree mod |
| `projects` | Board, sidebar, and editor; sidebar adapted from Herdr’s Spaces mod |
| `agent-name-menu` | Setup-specific menu for agent names |

The Drover notices also credit the icon projects whose assets they use.

## Install on another Mac

1. Install Herdr, launch it once, then quit its window.
2. From a fresh clone of this repo, run `python3 install.py`. The installer
   backs up the settings and assets it replaces in a timestamped folder
   beside the destination config. It uses `~/.config/herdr-app` by default, or
   the directory set in `HERDR_APP_HOME`.
3. Reopen Herdr and select `zro`.

   ```sh
   herdr-app do layout.switch '{"name":"zro"}'
   ```

Workspace history, sessions, and per-workspace preferences stay local.
See [AGENTS.md](AGENTS.md) for repo maintenance instructions.
