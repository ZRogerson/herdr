import { View, div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { checking, exec, layout, openOverlay, panes, run, setShared, shared, spaces, theme, settings } from "herdr";
import { boardConfig, changeCards, loadCards } from "./store.js";

const stages = [
  ["idea", "Idea"], ["backlog", "Backlog"], ["in_progress", "In progress"],
  ["review", "Review"], ["done", "Done"],
];
const boardPadding = 10;
const columnGap = 10;
const columnMinWidth = 230;
const stageTone = (stage, t) => ({
  idea: t.ansi5, backlog: t.ansi4, in_progress: t.accent,
  review: t.ansi3, done: t.done,
})[stage] ?? t.muted;
const normalized = value => value?.replace(/\\/g, "/").replace(/\/+$/, "");
const place = (space, all) => {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return all.find(pane => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
};
const errorText = error => String(error?.message ?? error);
const node = (root, id) => root?.id === id ? root
  : root?.children?.map(child => node(child, id)).find(Boolean);

export default class ProjectBoard extends View {
  init(_props, cx) {
    this.cards = [];
    this.repos = [];
    this.message = "Loading board…";
    this.busy = false;
    this.polling = false;
    this.createdAt = shared("zro-board.worktree-created")?.at ?? null;
    this.removedAt = shared("zro-worktree.removed")?.at ?? null;
    this.changedAt = shared("zro-board.changed") ?? null;
    this.drag = null;
    this.boardSize = null;
    this.boardScroll = ScrollHandle.new();
    if (checking()) return;
    this.reload(cx);
    this.discoverRepos(cx);
    cx.timer.every(5000, cx => this.tick(cx));
    cx.timer.every(300000, cx => this.discoverRepos(cx));
  }

  reload(cx) {
    cx.spawn(async cx => {
      try {
        this.cards = await loadCards();
        this.message = "";
        this.pollPrs(cx);
      } catch (error) { this.message = errorText(error); }
      cx.notify();
    });
  }

  discoverRepos(cx) {
    if (this.discovering) return;
    this.discovering = true;
    cx.spawn(async cx => {
      try {
        const unique = new Map();
        const worktrees = new Map();
        const all = panes();
        for (const space of spaces().slice(0, 40)) {
          const folder = place(space, all);
          if (!folder) continue;
          const on = space.machine ?? null;
          try {
            const result = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on, timeout: 10000 });
            if (result.code !== 0) continue;
            const common = normalized(result.stdout.trim());
            const main = common.endsWith("/.git") ? common.slice(0, -5) : common;
            const key = JSON.stringify([on, main]);
            if (!unique.has(key)) unique.set(key, { name: main.split("/").pop(), folder: main, machine: on, spaces: [] });
            unique.get(key).spaces.push(space.id);
            const topResult = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on, timeout: 10000 });
            const top = topResult.code === 0 ? normalized(topResult.stdout.trim()) : null;
            if (top && top !== main) {
              const branchResult = await exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"],
                { cwd: top, on, timeout: 10000 });
              if (branchResult.code === 0) worktrees.set(JSON.stringify([on, top]), {
                title: space.name || branchResult.stdout.trim(), branch: branchResult.stdout.trim(),
                repo: main, machine: on, checkout: top, stage: "in_progress",
              });
            }
          } catch { /* A disconnected machine or non-repository space is skipped. */ }
        }
        this.repos = [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
        if (JSON.stringify(shared("zro-board.repos")) !== JSON.stringify(this.repos))
          setShared("zro-board.repos", this.repos);
        if (worktrees.size) {
          let changed = false;
          this.cards = await changeCards(cards => {
            changed = false;
            // A newly started idea may reach repo discovery before the board's
            // creation event. Attach its checkout before importing spaces.
            const created = shared("zro-board.worktree-created");
            const target = created?.cardId && cards.find(card => card.id === created.cardId);
            if (target && !target.checkout
              && worktrees.has(JSON.stringify([target.machine ?? null, normalized(created.path)]))) {
              changed = true;
              target.checkout = created.path;
              target.stage = "in_progress";
              target.updatedAt = Date.now();
            }
            const known = new Set(cards.flatMap(card => [card.checkout, ...(card.previousCheckouts ?? [])]
              .filter(Boolean).map(checkout => JSON.stringify([card.machine ?? null, normalized(checkout)]))));
            for (const [key, worktree] of worktrees) {
              if (known.has(key)) continue;
              changed = true;
              cards.push({ ...worktree, id: `worktree-${Date.now()}-${Math.random().toString(36).slice(2, 9)}` });
            }
            return cards;
          });
          if (changed) setShared("zro-board.changed", Date.now());
          if (changed) this.pollPrs(cx);
        }
      } catch (error) {
        this.message = errorText(error);
      } finally { this.discovering = false; cx.notify(); }
    });
  }

  tick(cx) {
    const changed = shared("zro-board.changed");
    if (changed && changed !== this.changedAt) { this.changedAt = changed; this.reload(cx); }
    const created = shared("zro-board.worktree-created");
    if (created?.at && created.at !== this.createdAt) {
      this.createdAt = created.at;
      this.change(created.cardId, card => ["idea", "backlog"].includes(card.stage) && !card.checkout
        ? { ...card, stage: "in_progress", checkout: created.path, updatedAt: Date.now() }
        : card, cx);
    }
    const removed = shared("zro-worktree.removed");
    if (removed?.at && removed.at !== this.removedAt) {
      this.removedAt = removed.at;
      if (removed.boardCardId) this.removeCard(removed.boardCardId, cx);
    }
    this.pollPrs(cx);
  }

  change(id, update, cx) {
    cx.spawn(async cx => {
      try {
        this.cards = await changeCards(cards => cards.map(card => card.id === id ? update(card) : card));
        this.message = "";
      } catch (error) { this.message = errorText(error); }
      cx.notify();
    });
  }

  removeCard(id, cx) {
    cx.spawn(async cx => {
      try {
        this.cards = await changeCards(cards => cards.filter(card => card.id !== id));
        this.message = "";
      } catch (error) { this.message = errorText(error); }
      cx.notify();
    });
  }

  pollPrs(cx) {
    if (this.polling || !this.cards.length) return;
    this.polling = true;
    cx.spawn(async cx => {
      try {
        const { githubPollMs } = await boardConfig();
        const due = this.cards.filter(card => ["in_progress", "review"].includes(card.stage)
          && Date.now() - (card.pr?.checkedAt ?? 0) >= githubPollMs).slice(0, 10);
        for (const card of due) {
          let pr;
          try {
            const lookingForNextPr = card.stage === "in_progress"
              && ((card.previousPrNumbers?.length ?? 0) > 0 || (card.previousCheckouts?.length ?? 0) > 0);
            const fields = "number,url,state,isDraft,reviewDecision,statusCheckRollup,mergedAt,mergeable";
            const args = lookingForNextPr
              ? ["pr", "list", "--state", "open", "--head", card.branch, "--limit", "10", "--json", fields]
              : ["pr", "view", String(card.pr?.number ?? card.branch), "--json", fields];
            const result = await exec("gh", args,
              { cwd: card.repo, on: card.machine ?? null, timeout: 20000 });
            if (result.code === 0) {
              const response = JSON.parse(result.stdout);
              const data = lookingForNextPr
                ? response.find(item => !(card.previousPrNumbers ?? []).includes(item.number))
                : response;
              if (!data) {
                pr = { detail: "Awaiting next PR" };
              } else {
                const failed = (data.statusCheckRollup ?? []).some(check =>
                  ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(check.conclusion)
                  || ["FAILURE", "ERROR"].includes(check.state));
                const merged = Boolean(data.mergedAt || data.state === "MERGED");
                pr = { number: data.number, url: data.url, state: data.state,
                  isDraft: data.isDraft, reviewDecision: data.reviewDecision,
                  mergedAt: data.mergedAt, mergeable: data.mergeable,
                  attention: !merged && (failed || data.reviewDecision === "CHANGES_REQUESTED" || data.mergeable === "CONFLICTING"
                    || data.state === "CLOSED"),
                  detail: merged ? "Merged" : failed ? "Checks failed" : data.reviewDecision === "CHANGES_REQUESTED" ? "Changes requested"
                    : data.mergeable === "CONFLICTING" ? "Merge conflict" : data.state === "CLOSED" && !data.mergedAt ? "PR closed"
                      : data.isDraft ? "Draft PR" : "PR open" };
              }
            } else {
              const reason = (result.stderr || result.stdout || "").trim();
              pr = /no pull requests found|could not find pull request/i.test(reason)
                ? { detail: "No PR found" }
                : { detail: `PR check unavailable: ${reason.slice(0, 100) || `gh exited ${result.code}`}` };
            }
          } catch (error) { pr = { detail: `PR check unavailable: ${errorText(error).slice(0, 100)}` }; }
          pr.checkedAt = Date.now();
          const nextStage = pr.number && (pr.state === "OPEN" || pr.state === "MERGED") ? "review" : card.stage;
          const fields = ["number", "url", "state", "isDraft", "reviewDecision", "mergedAt", "mergeable", "attention", "detail"];
          const changed = nextStage !== card.stage || fields.some(field => card.pr?.[field] !== pr[field]);
          if (changed) this.cards = await changeCards(cards => cards.map(item => item.id === card.id ? {
            ...item, pr, stage: nextStage,
          } : item));
          else this.cards = this.cards.map(item => item.id === card.id ? { ...item, pr } : item);
          cx.notify();
        }
      } catch (error) { this.message = errorText(error); }
      this.polling = false;
      cx.notify();
    });
  }

  createIdea() {
    const active = spaces().find(space => space.active)?.id;
    const repos = [...this.repos].sort((a, b) =>
      Number(b.spaces?.includes(active)) - Number(a.spaces?.includes(active)));
    openOverlay({ mod: "zro-board-card", kind: "dialog", width: 620, height: 580,
      props: { repos } });
  }

  edit(card) {
    openOverlay({ mod: "zro-board-card", kind: "dialog", width: 620, height: 580,
      props: { card, repos: this.repos } });
  }

  start(card, cx) {
    const checkout = card.checkout ?? card.previousCheckouts?.at(-1);
    if (checkout) {
      cx.spawn(async cx => {
        try {
          const result = await exec("git", ["rev-parse", "--show-toplevel"],
            { cwd: checkout, on: card.machine ?? null, timeout: 10000 });
          if (result.code !== 0 || normalized(result.stdout.trim()) !== normalized(checkout))
            throw new Error("The previous worktree is unavailable. Restore it or choose another checkout.");
          const branch = await exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"],
            { cwd: checkout, on: card.machine ?? null, timeout: 10000 });
          if (branch.code !== 0) throw new Error("The previous worktree has no active branch.");
          this.cards = await changeCards(cards => cards.map(item => item.id === card.id ? {
            ...item, stage: "in_progress", checkout, branch: branch.stdout.trim(), updatedAt: Date.now(),
          } : item));
          this.selectCheckout(checkout, card.machine);
          this.message = "";
        } catch (error) { this.message = errorText(error); }
        cx.notify();
      });
      return;
    }
    openOverlay({ mod: "zro-worktree", kind: "dialog", width: 560, height: 480,
      props: { folder: card.repo, machine: card.machine, branch: card.branch, cardId: card.id, action: "new" } });
  }

  select(card) {
    if (!card.checkout) return this.edit(card);
    this.selectCheckout(card.checkout, card.machine);
  }

  selectCheckout(checkout, machine) {
    const all = panes();
    const space = spaces().find(space => (space.machine ?? null) === (machine ?? null)
      && (() => {
        const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
        const folders = all.filter(pane => tabs.has(pane.tab) && pane.cwd).map(pane => pane.cwd);
        if (!folders.length) folders.push(space.folder);
        return folders.some(folder => normalized(folder) === normalized(checkout)
          || normalized(folder)?.startsWith(`${normalized(checkout)}/`));
      })());
    if (space) {
      if (space.active) return;
      const root = layout();
      const panel = node(root, "panel");
      const body = node(root, "panel-body");
      if (panel && !panel.hidden && body?.active)
        setShared("zro-board.panel-switch", { space: space.id, panel: body.active, at: Date.now() });
      run("space.select", { id: space.id });
    }
    else run("space.new", { folder: checkout, machine: machine ?? "" });
  }

  closeCard(card) {
    if (!card.checkout) return;
    openOverlay({ mod: "zro-worktree", kind: "dialog", width: 620, height: 600,
      props: { folder: card.checkout, machine: card.machine, action: "remove",
        cardId: card.id, requireArchive: true } });
  }

  beginDrag(card, event, cx) {
    cx.stop_propagation();
    this.drag = { id: card.id, start: event.position, active: false, target: card.stage };
    cx.notify();
  }

  dragMove(event, cx) {
    if (!this.drag) return;
    if (event.pressed_button !== "left") {
      this.drag = null;
      return cx.notify();
    }
    const drag = this.drag;
    const distance = Math.hypot(event.position.x - drag.start.x, event.position.y - drag.start.y);
    if (distance < 5 && !drag.active) return;
    drag.active = true;
    const zoom = settings().zoom || 1;
    const width = (this.boardSize?.width ?? 0) / zoom;
    const height = (this.boardSize?.height ?? 0) / zoom;
    const viewX = event.local_position.x / zoom;
    const x = viewX + this.boardScroll.offset().x;
    const y = event.local_position.y / zoom;
    const contentWidth = Math.max(width, this.boardScroll.content_size().width);
    let target = null;
    if (width && height && viewX >= 0 && viewX < width
      && x >= boardPadding && x < contentWidth - boardPadding && y >= 0 && y < height) {
      const column = (contentWidth - 2 * boardPadding - (stages.length - 1) * columnGap) / stages.length;
      const offset = x - boardPadding;
      const index = Math.floor(offset / (column + columnGap));
      if (index >= 0 && index < stages.length && offset - index * (column + columnGap) <= column)
        target = stages[index][0];
    }
    if (drag.target !== target) { drag.target = target; cx.notify(); }
  }

  endDrag(cx) {
    const drag = this.drag;
    if (!drag) return;
    this.drag = null;
    if (drag.active && drag.target) {
      const card = this.cards.find(item => item.id === drag.id);
      if (card && card.stage !== drag.target) this.moveCard(card, drag.target, cx);
    }
    cx.notify();
  }

  moveCard(card, target, cx) {
    if (["idea", "backlog"].includes(card.stage)) {
      if (target === "in_progress") this.start(card, cx);
      else if (["idea", "backlog"].includes(target))
        this.change(card.id, current => ({ ...current, stage: target, updatedAt: Date.now() }), cx);
      else { this.message = "Start the card before moving it to Review or Done."; cx.notify(); }
      return;
    }
    if (["idea", "backlog"].includes(target)) {
      this.change(card.id, current => {
        const previousPrNumbers = [...new Set([...(current.previousPrNumbers ?? []), current.pr?.number].filter(Boolean))];
        return { ...current, stage: target, pr: null, previousPrNumbers, updatedAt: Date.now() };
      }, cx);
      return;
    }
    this.change(card.id, current => ({ ...current, stage: target, updatedAt: Date.now() }), cx);
  }

  renderCard(card, t, cx) {
    const tone = stageTone(card.stage, t);
    const statusTone = card.pr?.attention ? t.blocked
      : card.pr?.state === "MERGED" ? t.done : card.pr?.state === "OPEN" ? t.accent : t.dim;
    const action = (id, label, fn, primary = false) => div().id(id).px(9).py(5).rounded(5)
      .bg(primary ? t.selected : t.chrome).text_size(10).font_semibold()
      .text_color(primary ? t.accent : t.muted).cursor_pointer()
      .hover(el => el.bg(t.hover).text_color(t.foreground))
      .on_click((event, clickCx) => { clickCx.stop_propagation(); fn(); }).child(label);
    return v_flex().id(`board-card-${card.id}`).relative().overflow_hidden().flex_none().px(12).py(10).gap(8).rounded(7)
      .bg(t.surface).border(1).border_color(card.pr?.attention ? t.blocked : t.border)
      .when(this.drag?.active && this.drag.id === card.id, el => el.opacity(0.55))
      .hover(el => el.bg(t.hover).border_color(card.pr?.attention ? t.blocked : t.input))
      .cursor_pointer().on_click(() => this.select(card))
      .child(div().absolute().left(0).top(0).bottom(0).w(3).bg(tone))
      .child(h_flex().items_center().gap(8)
        .child(div().id(`board-handle-${card.id}`).size(20).flex_none().flex().items_center().justify_center()
          .rounded(4).bg(t.raised).text_size(14).text_color(t.muted)
          .cursor_grab().tooltip("Drag card to another stage")
          .on_mouse_down("left", (event, cx) => this.beginDrag(card, event, cx))
          .on_click((_event, cx) => cx.stop_propagation()).child("⠿"))
        .child(div().flex_1().min_w(0).text_size(12).font_semibold().text_color(t.foreground)
          .truncate().tooltip(card.title).child(card.title))
        .when(card.stage === "idea", el => el.child(div().id(`board-delete-${card.id}`)
          .size(20).flex_none().flex().items_center().justify_center().rounded(4)
          .text_size(15).text_color(t.dim).cursor_pointer().tooltip("Delete idea")
          .hover(el => el.bg(t.raised).text_color(t.blocked))
          .on_click((_event, clickCx) => {
            clickCx.stop_propagation();
            openOverlay({ mod: "zro-board-card", kind: "dialog", width: 440, height: 205,
              props: { deleteCard: card } });
          }).child("×"))))
      .child(h_flex().items_center().gap(6)
        .child(div().flex_none().px(6).py(2).rounded(4).bg(t.chrome).border(1).border_color(t.border)
          .text_size(9).text_color(t.muted).child(card.repo?.split("/").pop() ?? "Repository"))
        .child(div().flex_1().min_w(0).text_size(10).text_color(t.dim)
          .truncate().tooltip(card.branch).child(card.branch)))
      .when(Boolean(card.pr?.detail), el => el.child(h_flex().items_center().gap(6)
        .child(div().size(6).flex_none().rounded_full().bg(statusTone))
        .child(div().flex_1().min_w(0).text_size(10)
          .text_color(card.pr?.attention ? t.blocked : t.muted).truncate().child(card.pr.detail))))
      .child(h_flex().gap(6).mt(2)
        .child(action(`board-edit-${card.id}`, "Edit details", () => this.edit(card)))
        .when(["idea", "backlog"].includes(card.stage), el => el.child(action(`board-start-${card.id}`, "Start →", () => this.start(card, cx), true)))
        .when(card.stage === "done", el => el.child(action(`board-close-${card.id}`, "Close", () => this.closeCard(card)))));
  }

  render(cx) {
    const t = theme();
    const collapsed = (node(layout(), "blank")?.size?.px ?? Infinity) <= 50;
    const total = this.cards.length;
    return v_flex().id("project-board").size_full().bg(t.background).text_size(12)
      .child(h_flex().h(42).flex_none().items_center().px(12).gap(9).border_b(1).border_color(t.border)
        .child(div().size(7).rounded_full().bg(t.accent))
        .child(div().font_semibold().text_color(t.foreground).child("Projects"))
        .child(div().px(6).py(2).rounded(4).bg(t.raised).text_size(10).text_color(t.muted).child(String(total)))
        .when(Boolean(this.message), el => el.child(div().flex_1().min_w(0).truncate().text_size(10)
          .text_color(t.blocked).child(this.message)))
        .when(!this.message, el => el.child(div().flex_1()))
        .when(!collapsed, el => el.child(div().text_size(10).text_color(t.dim).child("Drag ⠿ to move")))
        .child(div().id("board-collapse").px(9).py(5).rounded(5).bg(t.raised)
          .text_size(10).font_semibold().text_color(t.muted).cursor_pointer()
          .hover(el => el.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("layout.resize", collapsed
            ? { id: "blank", weight: 1 } : { id: "blank", px: 42 }))
          .child(collapsed ? "Expand ▾" : "Collapse ▴")))
      .when(!collapsed, root => root.child(h_flex().id("board-columns").flex_1().min_w(0).min_h(0)
        .items_stretch().gap(columnGap).px(boardPadding).py(9)
        .overflow_x_scrollbar().track_scroll(this.boardScroll)
        .on_size_change(size => { this.boardSize = size; })
        .on_window_mouse_move((event, cx) => this.dragMove(event, cx))
        .on_window_mouse_up("left", (_event, cx) => this.endDrag(cx))
        .children(stages.map(([stage, label]) => {
          const cards = this.cards.filter(card => card.stage === stage);
          const over = this.drag?.active && this.drag.target === stage;
          const tone = stageTone(stage, t);
          return v_flex().id(`board-${stage}`).flex_1().min_w(columnMinWidth).h_full().rounded(8)
            .bg(over ? t.selected : t.chrome).border(1).border_color(over ? t.accent : t.border)
            .child(h_flex().h(38).flex_none().items_center().px(10).gap(7).border_b(1).border_color(t.border)
              .child(div().size(7).rounded_full().bg(tone))
              .child(div().font_semibold().text_size(11).text_color(t.foreground).child(label))
              .child(div().px(6).py(2).rounded(4).bg(t.raised).text_size(9).text_color(t.muted).child(String(cards.length)))
              .child(div().flex_1())
              .when(stage === "idea", el => el.child(div().id("board-new").size(22).rounded(5)
                .flex().items_center().justify_center().bg(t.selected).text_size(16).text_color(t.accent)
                .cursor_pointer().tooltip("New idea").hover(el => el.bg(t.hover).text_color(t.foreground))
                .on_click(() => this.createIdea()).child("+"))))
            .child(v_flex().flex_1().min_h(0).overflow_y_scroll().gap(7).p(7)
              .when(cards.length === 0, el => el.child(v_flex().py(18).gap(5).items_center()
                .child(div().text_size(11).text_color(over ? t.accent : t.dim)
                  .child(over ? "Release to move" : stage === "idea" ? "Ideas start here" : "No cards yet"))
                .when(stage === "idea" && !over, el => el.child(div().text_size(10).text_color(t.dim).child("Use + to capture one")))))
              .children(cards.map(card => this.renderCard(card, t, cx))));
        }))));
  }
}
