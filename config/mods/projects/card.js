import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";

const STAGE_LABELS = {
  idea: "Backlog", backlog: "Backlog", in_progress: "In progress",
  review: "Review", done: "Done",
};
const AGENT_LABELS = {
  blocked: "Needs attention", done: "Done", working: "Working",
  idle: "Idle", dead: "Dead",
};

function action(id, label, fn, c, primary = false, compact = false) {
  return div().id(id).px(compact ? 5 : 9).py(compact ? 4 : 5).rounded(5)
    .bg(primary ? c.selected : c.chrome).text_size(compact ? 9 : 10).font_semibold()
    .text_color(primary ? c.accent : c.muted)
    .when(Boolean(fn), el => el.cursor_pointer()
      .hover(hover => hover.bg(c.hover).text_color(c.foreground))
      .on_click((_event, cx) => { cx.stop_propagation(); fn(cx); }))
    .child(label);
}

function startAction(card, fn, c, compact) {
  return div().id(`kanban-start-${card.id}`).size(compact ? 16 : 20).flex_none()
    .flex().items_center().justify_center().rounded(4).bg(c.selected)
    .text_color(c.accent).tooltip("Start project")
    .when(Boolean(fn), button => button.cursor_pointer()
      .hover(hover => hover.bg(c.hover).text_color(c.foreground))
      .on_click((_event, cx) => { cx.stop_propagation(); fn(cx); }))
    .child(svg("mods/projects/start.svg").size(compact ? 10 : 12));
}

function attentionBubble(card, count, c) {
  return div().id(`kanban-attention-${card.id}`).flex_none().min_w(18).h(18)
    .px(4).rounded_full().flex().items_center().justify_center()
    .bg(c.accent).text_size(10).font_semibold().text_color(c.background)
    .tooltip(`${count} ${count === 1 ? "agent needs" : "agents need"} attention`)
    .child(String(count));
}

// Visual project card. The host owns data, drag,
// selection, folding, and actions. Agent rows are supplied as GPUI elements.
export function renderKanbanCard(state, t) {
  const { card, agentRows = [], agentCount = agentRows.length,
    folded = false, dragging = false, attentionCount = 0, actions = {}, colors = {},
    host = null, minWidth = null, compact: compactOverride } = state;
  const c = { ...t, ...colors };
  const tone = c.stageTone ?? c.muted;
  const spaceOnly = card.spaceId && !card.checkout && !card.repo;
  const compact = compactOverride ?? ((host?.cardWidths?.[card.id] ?? Infinity) < 180);
  const sizing = el => el
    .when(Number.isFinite(minWidth), item => item.min_w(Math.max(0,
      minWidth - (compact ? 14 : 26))))
    .when(Boolean(host), item => item.on_size_change((size, cx) => {
      host.cardWidths ??= {};
      if (host.cardWidths[card.id] !== size.width) {
        host.cardWidths[card.id] = size.width;
        cx.notify();
      }
    }));
  const notStarted = !card.checkout && !(card.previousCheckouts?.length) && !card.spaceId;
  const showStart = ["idea", "backlog"].includes(card.stage) && notStarted;
  const showClose = card.stage === "done" && Boolean(card.checkout);
  const statusTone = card.pr?.attention ? c.blocked
    : card.pr?.state === "MERGED" ? c.done : card.pr?.state === "OPEN" ? c.accent : c.dim;
  const prDetail = card.pr?.detail === "No PR found" ? null : card.pr?.detail;
  if (compact) return sizing(v_flex().id(`kanban-card-${card.id}`).relative().w_full()
    .overflow_hidden().flex_none().px(6).py(8).gap(5).rounded(7)
    .bg(c.surface).border(1).border_color(card.pr?.attention ? c.blocked : c.border)
    .when(dragging, el => el.opacity(0.55))
    .hover(el => el.bg(c.hover).border_color(card.pr?.attention ? c.blocked : c.input))
    .when(Boolean(actions.select), el => el.cursor_pointer().on_click(() => actions.select()))
    .child(div().absolute().left(1).top(7).bottom(7).w(3).rounded_full().bg(tone))
    .child(h_flex().items_center().gap(2)
      .child(div().id(`kanban-handle-${card.id}`).size(16).flex_none().flex()
        .items_center().justify_center().rounded(4).bg(c.raised).text_size(11).text_color(c.muted)
        .when(Boolean(actions.dragStart), el => el.cursor_grab().tooltip("Drag card to another stage")
          .on_mouse_down("left", (event, cx) => actions.dragStart(event, cx)))
        .on_click((_event, cx) => cx.stop_propagation()).child("⠿"))
      .when(agentCount > 0, el => el.child(div().id(`kanban-fold-${card.id}`).size(16)
        .flex_none().flex().items_center().justify_center().rounded(4).text_color(c.muted)
        .when(Boolean(actions.fold), button => button.cursor_pointer()
          .tooltip(`${folded ? "Expand" : "Collapse"} agents`)
          .on_click((_event, cx) => { cx.stop_propagation(); actions.fold(cx); }))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(10))))
      .when(folded && attentionCount > 0, el => el.child(attentionBubble(card, attentionCount, c)))
      .child(div().flex_1())
      .child(div().id(`kanban-edit-${card.id}`).size(16).flex_none().flex()
        .items_center().justify_center().rounded(4).text_color(c.dim)
        .when(Boolean(spaceOnly ? actions.rename : actions.edit), button => button.cursor_pointer()
          .tooltip(spaceOnly ? "Rename space" : "Edit details")
          .on_click((_event, cx) => {
            cx.stop_propagation();
            (spaceOnly ? actions.rename : actions.edit)(cx);
          }))
        .child(svg("mods/projects/pencil.svg").size(11)))
      .when(showStart, el => el.child(startAction(card, actions.start, c, true)))
      .when(!spaceOnly, el => el.child(div().id(`kanban-delete-${card.id}`).size(16)
        .flex_none().flex().items_center().justify_center().rounded(4)
        .text_size(13).text_color(c.dim)
        .when(Boolean(actions.delete), button => button.cursor_pointer()
          .tooltip("Delete project")
          .on_click((_event, cx) => { cx.stop_propagation(); actions.delete(cx); }))
        .child("×"))))
    .child(div().w_full().min_w(0).pl(4).truncate().text_size(18).font_semibold()
      .text_color(c.foreground).tooltip(card.title).child(card.title))
    .when(Boolean(prDetail), el => el.child(div().w_full().min_w(0).truncate()
      .text_size(9).text_color(card.pr?.attention ? c.blocked : statusTone)
      .tooltip(prDetail).child(prDetail)))
    .when(Boolean(card.spaceId), el => el.child(div().w_full().min_w(0).truncate()
      .text_size(9).text_color(card.spaceStatus ? c[card.spaceStatus] ?? c.muted : c.dim)
      .child(`${card.spaceStatus ? AGENT_LABELS[card.spaceStatus] ?? "Unknown" : "No active agent"}${agentCount ? ` · ${agentCount}` : ""}`)))
    .when(!folded && agentRows.length > 0, el => el.child(v_flex().w_full().gap(4)
      .children(agentRows)))
    .when(showClose, el => el.child(h_flex().mt(2)
      .child(div().flex_1())
      .when(showClose, row => row.child(
        action(`kanban-close-${card.id}`, "Close", actions.close, c, false, true))))));
  return sizing(v_flex().id(`kanban-card-${card.id}`).relative().w_full().overflow_hidden()
    .flex_none().px(12).py(10).gap(8).rounded(7)
    .bg(c.surface).border(1).border_color(card.pr?.attention ? c.blocked : c.border)
    .when(dragging, el => el.opacity(0.55))
    .hover(el => el.bg(c.hover).border_color(card.pr?.attention ? c.blocked : c.input))
    .when(Boolean(actions.select), el => el.cursor_pointer().on_click(() => actions.select()))
    .child(div().absolute().left(1).top(7).bottom(7).w(3).rounded_full().bg(tone))
    .child(h_flex().items_center().gap(8)
      .child(div().id(`kanban-handle-${card.id}`).size(20).flex_none().flex()
        .items_center().justify_center().rounded(4).bg(c.raised).text_size(14).text_color(c.muted)
        .when(Boolean(actions.dragStart), el => el.cursor_grab().tooltip("Drag card to another stage")
          .on_mouse_down("left", (event, cx) => actions.dragStart(event, cx)))
        .on_click((_event, cx) => cx.stop_propagation()).child("⠿"))
      .when(agentCount > 0, el => el.child(div().id(`kanban-fold-${card.id}`).size(18).flex_none()
        .flex().items_center().justify_center().rounded(4).text_color(c.muted)
        .when(Boolean(actions.fold), button => button.cursor_pointer()
          .hover(hover => hover.bg(c.hover).text_color(c.foreground))
          .tooltip(`${folded ? "Expand" : "Collapse"} agents`)
          .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
          .on_mouse_up("left", (_event, cx) => cx.stop_propagation())
          .on_click((_event, cx) => { cx.stop_propagation(); actions.fold(cx); }))
        .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))))
      .child(div().flex_1().min_w(0).text_size(18).font_semibold().text_color(c.foreground)
        .truncate().tooltip(card.title).child(card.title))
      .when(folded && agentCount > 0, el => el.child(div().flex_none().text_size(10)
        .text_color(c.dim).child(String(agentCount))))
      .when(folded && attentionCount > 0, el => el.child(attentionBubble(card, attentionCount, c)))
      .child(div().px(5).py(2).rounded(4).bg(c.chrome).text_size(9).text_color(tone)
        .child(STAGE_LABELS[card.stage] ?? card.stage))
      .when(!spaceOnly, el => el.child(div().id(`kanban-edit-${card.id}`).size(20)
        .flex_none().flex().items_center().justify_center().rounded(4)
        .text_color(c.dim)
        .when(Boolean(actions.edit), button => button.cursor_pointer().tooltip("Edit details")
          .hover(hover => hover.bg(c.raised).text_color(c.foreground))
          .on_click((_event, cx) => { cx.stop_propagation(); actions.edit(cx); }))
        .child(svg("mods/projects/pencil.svg").size(13))))
      .when(showStart, el => el.child(startAction(card, actions.start, c, false)))
      .when(!spaceOnly, el => el.child(div().id(`kanban-delete-${card.id}`).size(20)
        .flex_none().flex().items_center().justify_center().rounded(4)
        .text_size(15).text_color(c.dim)
        .when(Boolean(actions.delete), button => button.cursor_pointer().tooltip("Delete project")
          .hover(hover => hover.bg(c.raised).text_color(c.blocked))
          .on_click((_event, cx) => { cx.stop_propagation(); actions.delete(cx); }))
        .child("×"))))
    .child(h_flex().items_center().gap(6)
      .child(div().flex_none().px(6).py(2).rounded(4).bg(c.chrome).border(1).border_color(c.border)
        .text_size(9).text_color(c.muted)
        .child(card.repo?.split("/").pop() ?? card.spaceName ?? "Repository"))
      .child(div().flex_1().min_w(0).text_size(10).text_color(c.dim)
        .truncate().tooltip(card.branch || card.folder).child(card.branch || card.folder || "")))
    .when(Boolean(prDetail), el => el.child(h_flex().items_center().gap(6)
      .child(div().size(6).flex_none().rounded_full().bg(statusTone))
      .child(div().flex_1().min_w(0).text_size(10)
        .text_color(card.pr?.attention ? c.blocked : c.muted).truncate().child(prDetail))))
    .when(Boolean(card.spaceId), el => el.child(
      v_flex().gap(4).pt(2).child(
        h_flex().items_center().gap(5)
          .child(div().text_size(10)
            .text_color(card.spaceStatus ? c[card.spaceStatus] ?? c.muted : c.dim)
            .child(card.spaceStatus ? AGENT_LABELS[card.spaceStatus] ?? "Unknown" : "No active agent"))
          .when(card.spaceActive, row => row.child(
            div().text_size(9).text_color(c.accent).child("Selected")))
      )
    ))
    .when(!folded && agentRows.length > 0, el => el.child(v_flex().w_full().gap(4)
      .children(agentRows)))
    .when(spaceOnly || showClose, el => el.child(h_flex().gap(6).mt(2)
      .when(spaceOnly, row => row.child(
        action(`kanban-rename-${card.id}`, "Rename space", actions.rename, c)))
      .child(div().flex_1())
      .when(showClose, row => row.child(
        action(`kanban-close-${card.id}`, "Close", actions.close, c))))));
}
