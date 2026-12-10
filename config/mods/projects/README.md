# Projects

One mod serves the bottom board, Spaces sidebar, and project editor in the
personal `zro` layout. `main.js` selects the view from `props.view` (`sidebar`
or `editor`; the board is the default). The views share `card.js`, `column.js`,
`agent-bar.js`, colors, UI state, assets, and the project store.

The board links saved project records to current Herdr spaces and renders
Backlog, In progress, Review, and Done. The sidebar shows live spaces whose
project is In progress, or live spaces without a saved project. Its compact
rail remains available when narrowed.

Collapse uses a fixed 90 px height and compact cards and agents. Peek saves
its height as `projects.peek-height` in local storage whenever the panel's
top divider is dragged. Open takes 75% of the available work height. All three sizes place
the four columns in one row. The active position is stored as
`projects.position`.

Columns stay open in the horizontal layout. A folded card shows how many
hidden agents need attention.
Drag a card by its grip into another column to change its saved stage. The
target column highlights and a translucent copy of the card follows the pointer
during the drag; releasing outside a column cancels it.
Done and Blocked agents both count as needing attention.
The board and sidebar share each card's fold state through
`projects.card-folded`. Acknowledging a blocked agent's attention animation
in either view updates both through `projects.agent-attention-acknowledged`.
Within each column, the most recent card edit or agent state change appears
first. Agent exits count as activity; PR polling does not reorder cards.

Project records live in the Git-ignored `data/cards.json`. `store.js` writes them, and
`usage.py` supplies context usage for the agent bars. The `projects.changed`
shared value reloads both views after edits or stage moves.
Projects discovers linked worktrees and polls GitHub PR state for In progress
and Review cards. Optional settings are read from
`~/.config/herdr-app/data/projects-config.json`; the previous
`zro-board-config.json` is supported as a fallback.
