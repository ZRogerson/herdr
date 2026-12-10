import { View, div } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Textarea, TextareaState } from "gpui-base";
import { appHome, closeOverlay, exec, openOverlay, props, run, setShared, shared, theme } from "herdr";
import { cardNote, changeCards, saveCardNote, trashCardNote } from "./store.js";

const branchName = title => title.toLowerCase().normalize("NFC")
  .replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 64);

export default class ProjectIdea extends View {
  init(_props, cx) {
    this.deleteCard = props()?.deleteCard ?? null;
    if (this.deleteCard) {
      this.deleting = false;
      this.deleteArchive = true;
      this.error = "";
      return;
    }
    this.card = props()?.card ?? null;
    this.id = this.card?.id ?? `idea-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    this.repos = [...(props()?.repos?.length ? props().repos : (shared("projects.repos") ?? []))];
    if (this.card?.repo && !this.repos.some(repo =>
      repo.folder === this.card.repo && repo.machine === (this.card.machine ?? null))) {
      this.repos.push({ name: this.card.repo.split("/").pop(), folder: this.card.repo,
        machine: this.card.machine ?? null });
    }
    const matchingRepo = this.repos.findIndex(repo =>
      repo.folder === this.card?.repo && repo.machine === (this.card?.machine ?? null));
    this.repoIndex = this.card?.fromSpace ? matchingRepo : Math.max(0, matchingRepo);
    this.repoOpen = false;
    this.title = InputState.new({ value: this.card?.title ?? "", placeholder: "Project title" });
    this.branch = InputState.new({ value: this.card?.branch ?? "", placeholder: "Branch name" });
    this.notes = TextareaState.new({ value: "", placeholder: "What do you want done? This stays a note until you start it.", rows: 12 });
    this.branchEdited = Boolean(this.card);
    this.loadingNotes = Boolean(this.card);
    this.generatedBranch = null;
    this.revision = 0;
    this.queue = Promise.resolve();
    this.lastSaved = null;
    this.status = this.card ? "Loading notes…" : "Enter a title to create an idea.";
    this.error = "";
    this.title.on("change", (_event, cx) => {
      if (!this.branchEdited) {
        this.generatedBranch = branchName(this.title.value());
        this.branch.set_value(this.generatedBranch);
      }
      this.scheduleSave(cx);
    });
    this.branch.on("change", (_event, cx) => {
      if (this.branch.value() !== this.generatedBranch) this.branchEdited = true;
      this.scheduleSave(cx);
    });
    this.notes.on("change", (_event, cx) => {
      if (!this.loadingNotes) this.scheduleSave(cx);
    });
    for (const field of [this.title, this.branch, this.notes])
      field.on("blur", (_event, cx) => cx.spawn(async cx => { await this.persist(); cx.notify(); }));
    if (this.card) cx.spawn(async cx => {
      try {
        this.notes.set_value(await cardNote(this.card));
        this.loadingNotes = false;
        if (this.revision > 0) this.scheduleSave(cx);
        else if (this.card.fromSpace) this.status = "Choose project details to save this space.";
        else { this.lastSaved = JSON.stringify(this.snapshot()); this.status = "Saved"; }
      } catch (error) { this.error = String(error); }
      cx.notify();
    });
    cx.timer.after(100, () => this.title.focus());
  }

  editable() {
    return !this.card || this.card.fromSpace
      || (["idea", "backlog"].includes(this.card.stage) && !this.card.checkout);
  }

  snapshot() {
    const editable = this.editable();
    const repo = editable ? (this.repos[this.repoIndex] ?? (this.card?.fromSpace ? null : this.card)) : this.card;
    return {
      title: this.title.value().trim(),
      branch: editable ? this.branch.value().trim() : this.card.branch,
      repo: repo?.folder ?? repo?.repo,
      machine: repo?.machine ?? null,
      note: this.notes.value(),
    };
  }

  scheduleSave(cx) {
    const revision = ++this.revision;
    this.error = "";
    this.status = "Saving…";
    cx.timer.after(350, cx => {
      if (revision === this.revision) cx.spawn(async cx => { await this.persist(); cx.notify(); });
    });
    cx.notify();
  }

  async persist() {
    if (this.loadingNotes) return false;
    const snapshot = this.snapshot();
    if (!snapshot.title || !snapshot.branch || !snapshot.repo) {
      this.status = "Enter a title, branch, and repository to save.";
      return false;
    }
    const key = JSON.stringify(snapshot);
    if (key === this.lastSaved) return true;
    const revision = this.revision;
    this.queue = this.queue.catch(() => {}).then(async () => {
      const updatedCards = await changeCards(cards => {
        const current = cards.find(card => card.id === this.id);
        if (this.card && !current && !this.card.fromSpace) throw new Error("This card was deleted.");
        const mutable = !current || (["idea", "backlog"].includes(current.stage) && !current.checkout);
        const updated = { ...(current ?? {}), id: this.id, title: snapshot.title,
          branch: mutable ? snapshot.branch : current.branch,
          repo: mutable ? snapshot.repo : current.repo,
          machine: mutable ? snapshot.machine : current.machine,
          spaceId: current?.spaceId ?? this.card?.spaceId,
          stage: current?.stage ?? this.card?.stage ?? "backlog", updatedAt: Date.now() };
        return cards.some(card => card.id === this.id)
          ? cards.map(card => card.id === this.id ? updated : card)
          : [...cards, updated];
      });
      await saveCardNote(updatedCards.find(card => card.id === this.id), snapshot.note);
      this.lastSaved = key;
      setShared("projects.changed", Date.now());
      if (revision === this.revision) { this.status = "Saved"; this.error = ""; }
    });
    try { await this.queue; return true; }
    catch (error) { this.error = `Could not save card: ${error?.message ?? error}`; this.status = "Save failed"; return false; }
  }

  finish(cx) {
    cx.spawn(async cx => {
      const saved = await this.persist();
      if (saved) closeOverlay(props().overlay);
      else cx.notify();
    });
  }

  async close() {
    if (this.deleteCard) return;
    if (this.revision > 0) await this.persist();
  }

  confirmDelete(cx) {
    if (this.deleting) return;
    const card = this.deleteCard;
    const archive = this.deleteArchive;
    if (card.checkout) {
      closeOverlay(props().overlay);
      openOverlay({ mod: "zro-worktree", kind: "dialog", width: 620, height: 720,
        props: { folder: card.checkout, machine: card.machine, action: "remove",
          cardId: card.id } });
      return;
    }
    this.deleting = true;
    cx.spawn(async cx => {
      try {
        if (archive) {
          const note = await cardNote(card);
          const result = await exec("python3", [`${appHome()}/mods/zro-notes/archive.py`, "archive-card",
            JSON.stringify({ title: card.title, repo: card.repo, branch: card.branch, note })]);
          if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "Could not archive project card.");
        }
        if (!card.fromSpace) {
          let deleted = false;
          await changeCards(cards => {
            deleted = false;
            return cards.filter(current => {
              if (current.id !== card.id) return true;
              if (current.checkout) return true;
              deleted = true;
              return false;
            });
          });
          if (!deleted) throw new Error("This project changed. Reopen it before deleting.");
        }
        if (card.spaceId) run("space.close", { id: card.spaceId, confirmed: true });
        setShared("projects.changed", Date.now());
        await trashCardNote(card);
        closeOverlay(props().overlay);
      } catch (error) {
        this.error = `Could not delete project: ${error?.message ?? error}`;
        this.deleting = false;
        cx.notify();
      }
    });
  }

  renderDelete(cx) {
    const t = theme();
    const card = this.deleteCard;
    const button = (id, label, color, click) => div().id(id).px(12).py(7).rounded(6)
      .bg(color).text_color(t.foreground).font_semibold().cursor_pointer()
      .hover(el => el.opacity(0.8)).on_click(click).child(label);
    const choice = (id, label, detail, selected, archive) => v_flex().id(id).flex_1().p(10).gap(3)
      .rounded(7).bg(selected ? t.selected : t.surface).border(1).border_color(selected ? t.accent : t.border)
      .cursor_pointer().on_click((_event, clickCx) => { this.deleteArchive = archive; clickCx.notify(); })
      .child(div().font_semibold().text_color(t.foreground).child(label))
      .child(div().text_size(10).text_color(t.muted).child(detail));
    return v_flex().id("confirm-idea-delete").size_full().p(18).gap(12).bg(t.popover).text_size(12)
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child(`Close project · ${card.title}`))
      .child(div().text_color(t.muted).child(card.checkout
        ? `Will remove worktree ${card.checkout}, its local branch, matching spaces, and this card.`
        : card.spaceId
          ? "Will close this space and its terminals, remove any saved card, and move its project note to local trash."
          : "Will remove this card and move its project note to local trash."))
      .child(h_flex().gap(8)
        .child(choice("delete-archive", "Archive", "Save project note to the configured archive", this.deleteArchive, true))
        .child(choice("delete-discard", "Discard", "Skip archive", !this.deleteArchive, false)))
      .child(div().flex_1())
      .when(Boolean(this.error), el => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().justify_end().gap(8)
        .child(button("delete-cancel", "Cancel", t.raised, () => closeOverlay(props().overlay)))
        .child(button("delete-confirm", "Confirm close", t.blocked,
          (_event, clickCx) => this.confirmDelete(clickCx))));
  }

  render(cx) {
    if (this.deleteCard) return this.renderDelete(cx);
    const t = theme();
    const locked = !this.editable();
    const selected = locked
      ? { name: this.card.repo?.split("/").pop(), machine: this.card.machine }
      : this.repos[this.repoIndex] ?? (this.card
        && this.card.repo ? { name: this.card.repo.split("/").pop(), machine: this.card.machine } : null);
    const button = (id, label, action, primary = false) => div().id(id).px(11).py(7).rounded(6)
      .bg(primary ? t.selected : t.raised).text_color(primary ? t.accent : t.foreground)
      .font_semibold().cursor_pointer().hover(el => el.bg(t.hover).text_color(t.foreground))
      .on_click(action).child(label);
    const label = value => div().text_size(10).font_semibold().text_color(t.muted).child(value);
    return v_flex().id("project-idea").size_full().p(18).gap(11).bg(t.popover).text_size(13)
      .child(h_flex().items_center().gap(9)
        .child(div().size(8).rounded_full().bg(t.accent))
        .child(div().text_size(16).font_semibold().text_color(t.foreground)
          .child(this.card ? "Edit project card" : "New idea"))
        .child(div().flex_1())
        .child(div().text_size(10).text_color(t.dim).child("Autosaved")))
      .child(div().h(1).bg(t.border))
      .child(label("REPOSITORY"))
      .child(h_flex().id("repo-dropdown").items_center().gap(8).h(38).px(10).rounded(6)
        .bg(t.surface).border(1).border_color(this.repoOpen ? t.accent : t.border)
        .when(!locked && this.repos.length > 0, el => el.cursor_pointer()
          .hover(el => el.bg(t.hover))
          .on_click((_event, cx) => { this.repoOpen = !this.repoOpen; cx.notify(); }))
        .child(div().flex_1().truncate().text_color(t.foreground)
          .child(selected ? `${selected.name}${selected.machine ? ` · ${selected.machine}` : ""}` : "No repository space found"))
        .when(!locked && this.repos.length > 0, el => el.child(div().text_color(t.muted).child(this.repoOpen ? "▴" : "▾"))))
      .when(this.repoOpen && !locked, el => el.child(v_flex().id("repo-options")
        .h(Math.min(180, this.repos.length * 38 + 2)).overflow_y_scrollbar()
        .rounded(6).bg(t.surface).border(1).border_color(t.border)
        .children(this.repos.map((repo, index) => h_flex().id(`repo-option-${index}`)
          .items_center().gap(8).h(38).px(10).cursor_pointer()
          .bg(index === this.repoIndex ? t.selected : t.surface)
          .hover(el => el.bg(t.hover))
          .on_click((_event, cx) => {
            this.repoIndex = index;
            this.repoOpen = false;
            this.scheduleSave(cx);
          })
          .child(div().flex_1().truncate().text_color(t.foreground)
            .child(`${repo.name}${repo.machine ? ` · ${repo.machine}` : ""}`))
          .when(index === this.repoIndex, el => el.child(div().text_color(t.accent).child("✓")))))))
      .child(label("TITLE"))
      .child(Input.new(this.title).h(38).px(10).bg(t.background).border(1).border_color(t.input).rounded(6).text_color(t.foreground))
      .child(label("BRANCH"))
      .child(locked
        ? div().h(38).px(10).items_center().bg(t.background).border(1).border_color(t.border).rounded(6).text_color(t.muted).child(this.card.branch)
        : Input.new(this.branch).h(38).px(10).bg(t.background).border(1).border_color(t.input).rounded(6).text_color(t.foreground))
      .child(label("NOTES"))
      .child(div().flex_1().min_h(0).bg(t.background).border(1).border_color(t.input).rounded(6).child(Textarea.new(this.notes).size_full()))
      .when(Boolean(this.error), el => el.child(div().text_color(t.blocked).child(this.error)))
      .child(h_flex().justify_between().items_center().gap(8).pt(5).border_t(1).border_color(t.border)
        .child(div().text_size(11).text_color(t.muted).child(this.status))
        .child(button("idea-done", "Done", (_event, cx) => this.finish(cx), true)));
  }
}
