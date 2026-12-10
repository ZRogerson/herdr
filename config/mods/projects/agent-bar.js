import { div, image, PathBuilder } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";

const CONTEXT_BANDS = ["0-19", "20-39", "40-59", "60-79", "80-100"];
const SHEEN = "#70ff50";
const ATTENTION_COLOR = "#FF6A00";
const ERROR_COLOR = "#FF2D9A";
const SHEEN_ALPHA = 88;
const ATTENTION_EDGE_ALPHA = 128;

function portrait(status, contextUsed, frame, workingSet = 0) {
  const state = status === "dead" || status === "done" ? status
    : contextUsed === null ? "unknown" : status === "error" ? "blocked" : status;
  if (state === "dead" || state === "done") return `${state}.png`;
  if (state === "unknown") return "usage-unavailable.png";
  const band = Math.min(4, Math.floor(Math.max(0, Math.min(100, contextUsed)) / 20));
  const context = `context-${CONTEXT_BANDS[band]}`;
  const animationFrame = Math.floor(Math.max(0, frame)) % 3 + 1;
  if (state === "working")
    return `working-set-${workingSet === 1 ? 2 : 1}-frame-${animationFrame}-${context}.png`;
  if (state === "blocked") return `needs-attention-frame-${animationFrame}-${context}.png`;
  return `idle-${context}.png`;
}

function attentionFill(id, width, height, moving, color) {
  const slant = height * Math.tan(Math.PI / 6);
  const wedgeWidth = Math.min(width * 0.38, 230);
  const wedge = div().id(`agent-bar-bright-${id}`).absolute().top(0)
    .w(wedgeWidth).h_full().left(width - wedgeWidth)
    .when(moving, el => el.loop("left", {
      from: width, to: width - wedgeWidth, period: 1800, easing: "ease-in-out",
    }));
  const strips = 48;
  const step = wedgeWidth / strips;
  for (let i = 0; i < strips; i++) {
    const progress = (i + 0.5) / strips;
    const eased = progress * progress * (3 - 2 * progress);
    const alpha = Math.round(ATTENTION_EDGE_ALPHA * eased);
    const path = PathBuilder.fill().move_to(i * step, 0).line_to((i + 1) * step, 0)
      .line_to((i + 1) * step + slant, height).line_to(i * step + slant, height)
      .close().build();
    wedge.child(globalThis.window.paint_path(path,
      `${color}${alpha.toString(16).padStart(2, "0")}`)
      .absolute().top(0).left(0).w(wedgeWidth).h_full());
  }
  return div().id(`agent-bar-attention-${id}`).absolute().top(0).size_full()
    .bg("#0d0d0d").child(wedge);
}

function workingSheen(id, width, height, moving) {
  const slant = height * Math.tan(Math.PI / 6);
  const sweepWidth = 96 + slant;
  const sheen = div().id(`agent-bar-sheen-${id}`).absolute().top(0).w(sweepWidth).h_full()
    .left(moving ? width : -sweepWidth)
    .transition("left", { duration: moving ? 2200 : 0, easing: "linear" });
  for (let i = 0; i < 48; i++) {
    const alpha = Math.round(SHEEN_ALPHA * Math.pow(Math.sin(Math.PI * (i + 0.5) / 48), 2));
    const path = PathBuilder.fill().move_to(i * 2, 0).line_to((i + 1) * 2, 0)
      .line_to((i + 1) * 2 + slant, height).line_to(i * 2 + slant, height).close().build();
    sheen.child(globalThis.window.paint_path(path, `${SHEEN}${alpha.toString(16).padStart(2, "0")}`)
      .absolute().top(0).left(0).size_full());
  }
  return sheen;
}

// Visual component extracted from the Kanban agent card. The host supplies state;
// this function does not focus terminals, rename agents, or reorder siblings.
export function renderAgentBar(host, state, t) {
  const { id, label, app = "codex", status = "idle", selected = false,
    contextUsed = null, frame = 0, workingSet = 0, compact = false,
    attentionStopped = host.attentionStopped, onAttentionClick = null } = state;
  const width = host.cardWidths?.[id] ?? 300;
  const height = host.cardHeights?.[id] ?? 76;
  const borderColor = selected ? "#008F20" : t.border;
  const appBorder = app.toLowerCase().includes("claude") ? "#D97757"
    : app.toLowerCase().includes("codex") ? "#FFFFFF" : null;
  const attention = status === "blocked" || status === "error" || status === "done";
  const attentionColor = status === "done" ? SHEEN : status === "error" ? ERROR_COLOR : ATTENTION_COLOR;
  const known = Number.isFinite(contextUsed);
  const used = known ? Math.max(0, Math.min(100, contextUsed)) : 0;
  const row = h_flex().relative().h(38).flex_none().px(compact ? 0 : 8).gap(7)
    .items_center().when(compact, el => el.justify_center())
    .child(div().w(30).h(34).flex_none().flex().items_center().justify_center()
      .child(image(`mods/projects/doomguy-faces/${portrait(status, contextUsed, frame, workingSet)}`).w(28).h(34)));
  if (!compact) row.child(div().flex_1().min_w(0).truncate().text_size(16)
    .text_color(selected ? t.foreground : t.muted).child(label));

  const card = v_flex().id(`agent-bar-${id}`).relative().w_full().overflow_hidden().flex_none()
    .pt(4).rounded(5).border(selected ? 2 : 1).border_color(borderColor).bg("#070707")
    .on_size_change((size, cx) => {
      host.cardWidths ??= {};
      host.cardHeights ??= {};
      if (host.cardWidths[id] !== size.width || host.cardHeights[id] !== size.height) {
        host.cardWidths[id] = size.width;
        host.cardHeights[id] = size.height;
        cx.notify();
      }
    })
    .when(attention, el => el.child(attentionFill(id, width, height,
      status !== "done" && !attentionStopped, attentionColor)))
    .when(status === "blocked" || status === "error", el => el.cursor_pointer().on_click((_event, cx) => {
      if (onAttentionClick) onAttentionClick(cx);
      else host.attentionStopped = true;
      cx.notify();
    }))
    .when(status === "working", el => el.child(workingSheen(id, width, height, host.sheenMoving)))
    .child(row);
  card.child(v_flex().relative().px(8).pb(6)
    .child(div().id(`agent-bar-context-${id}`).w_full().h(5).rounded(3)
      .bg(t.border).overflow_hidden()
      .tooltip(known ? `Context used: ${Math.round(used)}%` : "Context usage unavailable")
      .when(known, el => el.child(div().h_full().w(`${used}%`).rounded(3).bg(t.accent)))));
  if (appBorder) card.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(appBorder));
  return card;
}
