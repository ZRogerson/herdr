import { View, div } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, TextView } from "gpui-base";
import * as fs from "fs/promises";
import { appHome, checking, exec, home, panes, readTextFile, spaces, theme, watchFolder, writeTextFile } from "herdr";
import { createProjectNote, createSpaceNote, projectName, projectsDirectory, spaceNotePath } from "./store.js";

export default class Notes extends View {
  init(_props, cx) {
    this.input = TextareaState.new({ placeholder: "Project notes…", rows: 20 });
    this.input.on("change", (_event, cx) => {
      if (this.loading || !this.file) return;
      this.pending = { file: this.file, project: this.project, text: this.input.value() };
      const revision = ++this.revision;
      cx.timer.after(350, cx => {
        if (revision === this.revision) cx.spawn(async cx => { await this.savePending(); cx.notify(); });
      });
      cx.notify();
    });
    this.input.on("blur", (_event, cx) => cx.spawn(async cx => { await this.savePending(); cx.notify(); }));
    this.revision = 0;
    this.saved = new Map();
    this.queue = Promise.resolve();
    this.file = null;
    this.project = null;
    this.noteName = null;
    this.space = null;
    this.mode = "preview";
    this.processing = false;
    this.message = "Select a project or worktree to see its notes.";
    if (checking()) return;
    this.select(cx);
    cx.timer.every(10000, cx => {
      if (!this.file) return;
      this.watch(cx);
      cx.spawn(async cx => this.refresh(cx));
    });
  }

  watch(cx) {
    if (this.watching || !this.file) return;
    this.watching = true;
    cx.spawn(async cx => {
      try {
        while (this.watching) {
          await watchFolder(projectsDirectory());
          if (this.watching) await this.refresh(cx);
        }
      } catch { this.watching = false; }
    });
  }

  async refresh(cx) {
    const file = this.file;
    if (!file) return;
    try {
      const content = await readTextFile(file);
      if (this.file !== file || content === this.saved.get(file)) return;
      const previous = this.saved.get(file) ?? "";
      if (this.pending || this.input.value() !== previous) {
        this.message = "Note changed outside Herdr; local edits need review.";
      } else if (content === null) {
        this.message = "The note was removed.";
      } else {
        this.saved.set(file, content);
        this.loading = true;
        this.input.set_value(content);
        this.loading = false;
        this.message = "Updated";
      }
    } catch (error) {
      if (this.file === file) this.message = `Could not read notes: ${error}`;
    }
    cx.notify();
  }

  async savePending() {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.queue = this.queue.catch(() => {}).then(async () => {
      if (!await fs.exists(pending.project)) return;
      const expected = this.saved.get(pending.file) ?? null;
      if (expected === pending.text) return;
      await writeTextFile(pending.file, pending.text, expected);
      this.saved.set(pending.file, pending.text);
      if (this.file === pending.file) this.message = "Saved";
    });
    try { await this.queue; }
    catch (error) { this.message = `Could not save notes: ${error}`; }
  }

  async processNote(cx) {
    if (this.processing || !this.file) return;
    const file = this.file;
    const project = this.project;
    this.processing = true;
    this.message = "Archiving completed work…";
    cx.notify();
    try {
      await this.savePending();
      if (this.input.value() !== this.saved.get(file)) throw new Error("Save the note before archiving completed work.");
      const result = await exec("python3", [
        `${appHome()}/mods/zro-notes/archive.py`, "process",
        JSON.stringify({ note_path: file, name: this.noteName ?? projectName(project) }),
      ], { timeout: 130000 });
      if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "The archive failed.");
      if (this.file === file) {
        await this.refresh(cx);
        if (this.message === "Updated") this.message = `Completed work archived: ${result.stdout.trim().split("/").pop()}`;
      }
    } catch (error) {
      if (this.file === file) this.message = `Could not archive completed work: ${error?.message ?? error}`;
    } finally {
      this.processing = false;
      cx.notify();
    }
  }

  select(cx) {
    const space = spaces().find(s => s.active);
    if ((space?.id ?? null) === this.space) {
      if (this.noteName !== null && space) this.noteName = space.name;
      return;
    }
    this.space = space?.id ?? null;
    this.file = null;
    this.project = null;
    this.noteName = null;
    this.loading = true;
    this.input.set_value("");
    this.loading = false;
    this.message = space ? "Loading notes…" : "Select a project or worktree to see its notes.";
    if (!space) return;
    const id = space.id;
    const tabs = new Set((space.tabs ?? []).map(t => t.id));
    const folder = space.folder || panes().find(p => tabs.has(p.tab) && p.cwd)?.cwd;
    cx.spawn(async cx => {
      try {
        if (!folder || space.machine) throw new Error("Notes are available for local projects.");
        if (folder.replace(/\/+$/, "") === home().replace(/\/+$/, ""))
          throw new Error("Select a project folder to see its notes.");
        if (this.space !== id) return;
        await this.queue.catch(() => {});
        const gitEntry = await fs.stat(`${folder.replace(/\/+$/, "")}/.git`).catch(() => null);
        const independentSpace = !gitEntry || await readTextFile(spaceNotePath(space.id)) !== null;
        const file = independentSpace
          ? await createSpaceNote(space.id, space.name)
          : await createProjectNote(folder);
        const content = await readTextFile(file);
        if (this.space !== id) return;
        this.file = file;
        this.project = folder;
        this.noteName = independentSpace ? space.name : null;
        this.saved.set(file, content);
        this.loading = true;
        this.input.set_value(content ?? "");
        this.loading = false;
        this.message = content === null ? "Notes will be created when you type." : "Saved";
        this.watch(cx);
      } catch (error) {
        if (this.space === id) this.message = error?.message ?? String(error);
      }
      cx.notify();
    });
  }

  async close() {
    await this.savePending();
  }

  render(cx) {
    if (!checking()) this.select(cx);
    const t = theme();
    const modeButton = (mode, label) => div().id(`notes-${mode}`).px(9).py(4).rounded(5)
      .text_size(11).text_color(this.mode === mode ? t.foreground : t.dim)
      .bg(this.mode === mode ? t.raised : t.surface).cursor_pointer()
      .on_click((_event, cx) => { this.mode = mode; cx.notify(); }).child(label);
    return v_flex().id("notes").size_full().bg(t.surface)
      .child(h_flex().h(40).px(12).items_center().justify_between().border_b(1).border_color(t.border)
        .child(div().flex_none().font_semibold().text_color(t.foreground).child("Notes"))
        .child(h_flex().flex_1().min_w(0).gap(8).items_center().justify_end()
          .child(div().min_w(0).truncate().text_size(11).text_color(this.message.startsWith("Could not") ? t.blocked : t.dim).child(this.message))
          .when(Boolean(this.file), el => el.child(div().flex_none().px(8).py(4).rounded(5)
            .bg(t.raised).text_size(11).text_color(t.foreground).cursor_pointer()
            .on_click((_event, cx) => cx.spawn(async cx => this.processNote(cx)))
            .child(this.processing ? "Archiving…" : "Archive completed work")))
          .when(Boolean(this.file), el => el.child(h_flex().gap(2).p(2).rounded(6).border(1).border_color(t.border)
            .child(modeButton("source", "Source"))
            .child(modeButton("preview", "Preview"))))))
      .when(Boolean(this.file) && this.mode === "source", el => el.child(div().flex_1().min_h(0).p(8).child(Textarea.new(this.input).size_full())))
      .when(Boolean(this.file) && this.mode === "preview", el => el.child(div().flex_1().min_h(0).p(12)
        .child(TextView.markdown("notes-preview", this.input.value()).raw_html(false).selectable().scrollable().size_full())))
      .when(!this.file, el => el.child(div().p(12).text_color(t.muted).child(this.message)));
  }
}
