// A column owns the stage color and any card color overrides it chooses.
// Cards receive this palette from the host that renders them in the column.
export function columnColors(stage, t, overrides = {}) {
  const stageTone = ({
    idea: t.ansi5, backlog: t.ansi4, in_progress: t.accent,
    review: t.ansi3, done: t.done,
  })[stage] ?? t.muted;
  return { stageTone, ...overrides };
}
