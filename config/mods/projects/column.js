import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { columnColors } from "./colors.js";

const LABELS = {
  backlog: "Backlog", in_progress: "In progress", review: "Review", done: "Done",
};

// Visual column. The host owns card data, drag state,
// and the Backlog action. A cards callback receives the column's color palette.
export function renderKanbanColumn(state, t) {
  const { stage = "backlog", id = stage, label = LABELS[stage] ?? stage,
    cards = [], over = false, onNew = null, colors = {}, minWidth = 230,
    horizontal = false, collapsible = false, collapsed = false,
    onToggle = null, attentionCount = 0, cardCount = null, compactHeader = false,
    onDragMove = null } = state;
  const palette = columnColors(stage, t, colors);
  const c = { ...t, ...palette };
  const cardElements = typeof cards === "function" ? cards(palette) : cards;
  return v_flex().id(`kanban-column-${id}`)
    .when(Boolean(onDragMove), el => el.on_window_mouse_move((event, cx) => onDragMove(event, cx)))
    .when(horizontal, el => el.w(0)).flex_1().min_w(minWidth).h_full().rounded(8)
    .bg(over ? c.selected : c.chrome).border(1).border_color(over ? c.accent : c.border)
    .child(h_flex().h(38).flex_none().items_center().px(10).gap(compactHeader ? 5 : 7)
      .border_b(1).border_color(c.border)
      .when(collapsible, el => el.cursor_pointer().on_click((_event, cx) => onToggle?.(cx)))
      .when(collapsible, el => el.child(div().flex_none().size(14).flex()
        .items_center().justify_center().text_size(12).text_color(c.muted)
        .child(collapsed ? "▸" : "▾")))
      .child(div().size(7).rounded_full().bg(c.stageTone))
      .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(11)
        .text_color(c.foreground).child(label))
      .when(!compactHeader, el => el.child(div().flex_none().px(6).py(2).rounded(4)
        .bg(c.raised).text_size(9).text_color(c.muted)
        .child(String(cardCount ?? cardElements.length))))
      .when(collapsed && attentionCount > 0, el => el.child(div().flex_none()
        .min_w(18).h(18).px(4).rounded_full().flex().items_center().justify_center()
        .bg(c.accent).text_size(10).font_semibold().text_color(c.background)
        .tooltip(`${attentionCount} ${attentionCount === 1 ? "card needs" : "cards need"} attention`)
        .child(String(attentionCount))))
      .when(stage === "backlog", el => el.child(div().id(`kanban-new-${id}`).size(22).rounded(5)
        .flex().items_center().justify_center().bg(c.selected).text_size(16).text_color(c.accent)
        .when(Boolean(onNew), button => button.cursor_pointer().tooltip("New space")
          .hover(hover => hover.bg(c.hover).text_color(c.foreground))
          .on_click((_event, cx) => { cx.stop_propagation(); onNew(cx); }))
        .child("+"))))
    .when(!collapsed, el => el.child(v_flex().flex_1().min_h(0).overflow_y_scroll().gap(7).p(7)
      .when(cardElements.length === 0, el => el.child(v_flex().py(18).gap(5).items_center()
        .child(div().text_size(11).text_color(over ? c.accent : c.dim)
          .child(over ? "Release to move" : "No cards yet"))))
      .children(cardElements)));
}
