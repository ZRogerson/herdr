// Worktree dialog: { space, action: "new" | "open" | "remove" } or
// { folder, machine } for a repo without a space; optional { branch, tab, argv }.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, Textarea, TextareaState } from "gpui-base";
import { run, props, closeOverlay, shared, setShared, theme, spaces, panes, exec, home, appHome, readTextFile, writeTextFile } from "herdr";
import * as fs from "fs/promises";

const noteDirectory = () => `${appHome()}/mods/zro-notes/projects`;
const archiveHook = () => `${appHome()}/mods/zro-notes/archive.py`;
const archiveConfig = () => `${appHome()}/data/zro-notes.json`;
const dateStamp = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};
function notePath(folder) {
  const name = folder.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop().normalize("NFC");
  const slug = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (!slug || slug === "." || slug === "..") throw new Error("The project folder needs a name.");
  return `${noteDirectory()}/${slug}.md`;
}
function legacyNotePath(worktree) {
  const path = worktree.replace(/\\/g, "/").replace(/\/+$/, "").normalize("NFC");
  let hash = 0xcbf29ce484222325n;
  for (const char of path) hash = BigInt.asIntN(64, (hash ^ BigInt(char.codePointAt(0))) * 0x100000001b3n);
  const name = path.split("/").pop().replace(/[^\p{L}\p{N}._-]/gu, "-").slice(0, 64) || "worktree";
  return `${appHome()}/data/worktree-notes/${name}-${hash.toString(16).padStart(16, "0")}.md`;
}
async function resolveWorktreeNote(worktree) {
  const worktreeFile = notePath(worktree);
  if ((await readTextFile(worktreeFile)) !== null) return { file: worktreeFile };
  const project = worktree.replace(/\\/g, "/").replace(/\/[^/]+$/, "");
  const parentFile = notePath(project);
  const parentNote = await readTextFile(parentFile);
  const hasProjectWork = parentNote?.replace(/^\s*#{1,6}[^\n]*$/gm, "").trim();
  return { file: hasProjectWork ? parentFile : worktreeFile };
}
async function createNote(worktree) {
  const target = await resolveWorktreeNote(worktree);
  if (await readTextFile(target.file) !== null) return;
  await fs.mkdir(noteDirectory(), { recursive: true });
  const name = worktree.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop();
  const content = (await readTextFile(legacyNotePath(worktree))) ||
    `# ${name}\n\n## Current state\n\n## Completed\n\n## Next steps\n`;
  try { await writeTextFile(target.file, content, null); }
  catch (error) { if (await readTextFile(target.file) === null) throw error; }
}

async function moveCardNote(cardId, worktree) {
  if (!/^(?:idea|worktree)-[a-zA-Z0-9-]+$/.test(cardId ?? "")) return;
  const source = `${noteDirectory()}/${cardId}.md`;
  const note = await readTextFile(source);
  if (note === null) return;
  const target = await resolveWorktreeNote(worktree);
  const current = await readTextFile(target.file);
  if (current === null) throw new Error("Could not find the worktree project note.");
  const content = current.replace(/^\s*#{1,6}[^\n]*$/gm, "").trim()
    ? `${current.trimEnd()}\n\n${note.trim()}\n` : note;
  await writeTextFile(target.file, content, current);
  await fs.unlink(source);
}

// Where a space is now: its first terminal's live folder, else where it was made.
function place(s, all = panes()) {
  if (!s) return null;
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder || null;
}

// The mod owns this preference; paths belong to the space's machine, not the app.
async function root(userHome) {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = (raw === null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error("worktrees.directory must be a non-empty path.");
  let path = directory.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) path = userHome.replace(/\\/g, "/").replace(/\/$/, "") + path.slice(1);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) throw new Error("worktrees.directory must be an absolute path or start with ~/.");
  return path.replace(/\/+$/, "");
}
// Home as ~ (git says C:/Users/x where Windows says C:\Users\x).
const tilde = (path, userHome) => {
  const [p, h] = [path, userHome].map((s) => s.replace(/\\/g, "/"));
  return p.startsWith(h) ? `~${p.slice(h.length)}` : path;
};
const slug = (branch) => {
  const normalized = branch.normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name) return name;
  // Hash the original name so symbol-only branches do not share a folder.
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return `branch-${(hash >>> 0).toString(16).padStart(8, "0")}`;
};
const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};

// Every checkout of a repo (`git worktree list`), the main one first, then
// the most recently committed: { path, branch, main, at }.
async function checkouts(repo, on) {
  const list = await git(repo.main, ["worktree", "list", "--porcelain", "-z"], on);
  if (!list.ok) throw new Error(list.err || "Could not list worktrees.");
  const refs = await git(repo.main, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"], on);
  const when = new Map(refs.out.split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) || 0]));
  const out = [];
  for (const block of list.out.split("\0\0")) {
    const lines = block.split("\0");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path, branch, main: out.length === 0, at: branch ? (when.get(branch) ?? 0) : 0 });
  }
  return out.sort((a, b) => b.main - a.main || b.at - a.at);
}

// The space showing a checkout: its first terminal is in it (the deepest checkout wins).
function spaceOf(path, all, on, spaceList, paneList) {
  const inside = (p, dir) => p === dir || p.startsWith(dir + "/");
  return spaceList.find((s) => (s.machine ?? null) === (on ?? null) && (() => {
    const at = place(s, paneList)?.replace(/\\/g, "/");
    if (!at || !inside(at, path)) return false;
    return !all.some((c) => c.path !== path && c.path.length > path.length && inside(at, c.path));
  })());
}

async function git(cwd, args, on, timeout) {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

// The submodule repos git keeps for a checkout (nested ones too, checked out
// or not): { name, dir, pinned }. `config` is the args that read its
// .gitmodules; `pinned` is the commit its parent records ("" if none).
async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out; // no .gitmodules, or no submodules in it
  // -z: "key\nvalue" records ended by NUL, so names and paths may hold spaces.
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue; // never checked out
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    // Names are only unique within their parent: nested ones carry its name.
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok) await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
  }
  return out;
}

// The worktree's submodules, and the names of those with commits that exist
// nowhere else: not on a remote, and not the commit the parent pins (git
// fetches that by hash, so it is often on no remote branch here).
async function submodules(top, on) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"], on);
  if (!gitDir.ok) throw new Error(gitDir.err || "git rev-parse failed.");
  const mods = await modules(gitDir.out, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (!local.ok) throw new Error(local.err || `Couldn't check submodule ${m.name}.`);
    if (local.out) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

// The repo a folder belongs to: its main checkout and name, and whether
// the folder is itself a linked worktree. null outside git.
async function repoOf(folder, on) {
  const top = await git(folder, ["rev-parse", "--show-toplevel"], on);
  const common = await git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on);
  if (!top.ok || !common.ok) return null;
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  return { top: top.out, main, name: main.split("/").pop(), linked: main !== top.out };
}

export default class Worktree extends View {
  init(_props, cx) {
    this.overlayId = props()?.overlay;
    this.closed = false;
    this.on = this.space()?.machine;
    this.userHome = this.on ? null : home();
    this.opening = props()?.action !== "remove";
    this.text = props()?.branch ?? "";
    this.list = undefined; // open: the checkouts, once read
    this.at = 0;
    this.input = InputState.new({ value: this.text, placeholder: "Branch name — open or create" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); this.error = ""; this.at = 0; this.chosen = false; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus(); // the root is mounted from the first frame: keep the keyboard here while loading
    if (props()?.action !== "remove") this.input.focus();
    this.busy = false;
    this.error = "";
    this.repo = undefined; // undefined: looking, null: not in git
    this.dirty = false;
    this.unpushed = [];
    this.summary = TextareaState.new({ placeholder: "Describe what this project accomplished…", rows: 16 });
    this.summary.on("change", (_event, cx) => {
      if (this.settingSummary) return;
      this.summaryEdited = true;
      this.summaryReady = true;
      this.error = "";
      cx.notify();
    });
    this.summaryReady = false;
    this.summaryEdited = false;
    this.archiveEnabled = false;
    this.processNote = true;
    this.summarizing = false;
    cx.spawn(async (cx) => {
      try {
        if (this.on) {
          let result;
          try { result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }); } catch {}
          if (!result || result.code !== 0 || !result.stdout.trim()) result = await exec("powershell.exe", ["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: this.on });
          if (result.code !== 0 || !result.stdout.trim()) throw new Error("Could not find the remote home folder.");
          this.userHome = result.stdout.trim().replace(/\\/g, "/");
        }
        if (props()?.action !== "remove") this.root = await root(this.userHome);
        this.folder = props()?.folder || place(this.space()) || this.userHome;
        // The repo is set last: Enter does nothing until the warnings it consents to are known.
        const repo = await repoOf(this.folder, this.on);
        if (repo && props().action === "remove") {
          const status = await git(repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on);
          if (!status.ok) throw new Error(status.err || "Could not check worktree changes.");
          const branch = await git(repo.top, ["symbolic-ref", "--quiet", "--short", "HEAD"], this.on);
          if (!branch.ok && branch.err) throw new Error(branch.err);
          repo.branch = branch.ok ? branch.out : null;
          this.dirty = status.out !== "";
          this.statusSnapshot = status.out;
          this.unpushed = (await submodules(repo.top, this.on)).unpushed;
          if (repo.linked) {
            this.removalCheckouts = await checkouts(repo, this.on);
            await createNote(repo.top);
            const target = await resolveWorktreeNote(repo.top);
            this.noteFile = target.file;
            this.noteShared = target.file !== notePath(repo.top);
            const note = (await readTextFile(target.file))?.trim() ?? "";
            this.noteSnapshot = note;
            const archiveSettings = await readTextFile(archiveConfig());
            const archiveOptions = archiveSettings ? JSON.parse(archiveSettings) : {};
            this.archiveDirectory = archiveOptions.archive_dir || archiveOptions.obsidian_projects_dir || "";
            this.archiveEnabled = Boolean(this.archiveDirectory);
            const cardsText = await readTextFile(`${appHome()}/mods/zro-board/data/cards.json`);
            const cards = cardsText ? JSON.parse(cardsText) : [];
            this.boardCardId = props()?.cardId || (Array.isArray(cards) ? cards.find(card =>
              card.checkout === repo.top && (card.machine ?? null) === (this.on ?? null))?.id : null);
            this.repo = repo;
            cx.notify();
            if (this.archiveEnabled && this.processNote) {
              this.summarizing = true;
              cx.notify();
              const commits = await git(repo.top, ["log", "--max-count=30", "--format=%h %s", "master..HEAD"], this.on);
              const commitLines = commits.ok ? commits.out.split("\n").filter(Boolean) : [];
              let summary = props()?.summary;
              let generated = Boolean(summary);
              if (!summary) {
                try {
                  const result = await exec("python3", [archiveHook(), "draft", JSON.stringify({
                    note_path: target.file, name: repo.name, branch: repo.branch,
                  })], { timeout: 130000 });
                  if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "The archive hook did not return a summary.");
                  summary = result.stdout.trim();
                  generated = true;
                } catch (error) {
                  summary = `<!-- Automatic summary unavailable; edit this draft before removing. -->\n\n${note || (commitLines.length ? commitLines.map(line => `- ${line}`).join("\n") : "Describe what this worktree accomplished.")}`;
                  this.error = `Could not summarize automatically: ${error}. Edit the draft before removing.`;
                }
              }
              const draft = [
                `# ${repo.name}: ${repo.branch || "detached worktree"}`,
                "",
                `Date: ${dateStamp()}`,
                `Worktree: ${repo.top}`,
                "",
                "## Summary",
                "",
                summary,
                "",
                "## Branch commits relative to master",
                "",
                commits.ok ? (commitLines.length ? commitLines.map(line => `- ${line}`).join("\n") : "No branch-only commits found.") : `Could not read commits: ${commits.err}`,
                "",
                "## Uncommitted changes at review",
                "",
                status.out ? `\`\`\`text\n${status.out}\n\`\`\`` : "None.",
                "",
              ].join("\n");
              if (!this.summaryEdited) {
                this.settingSummary = true;
                this.summary.set_value(draft);
                this.settingSummary = false;
                this.summaryReady = generated;
              }
            }
          }
        }
        if (repo && this.opening) this.list = await checkouts(repo, this.on);
        this.repo = repo;
        cx.notify();
        // The list (and with it the filter input) only mounts once loading is
        // done, so the keyboard must move there now — a focus call made while
        // loading lands on nothing and the dialog stays keyboard-dead.
        this.handle.focus();
        if (props().action !== "remove") cx.timer.after(100, () => this.input.focus());
        if (props().branch) await this.work(cx);
      } catch (error) { this.repo = null; this.error = String(error); cx.notify(); }
      finally { this.summarizing = false; cx.notify(); }
    });
  }

  space() {
    const p = props() ?? {};
    return spaces().find((s) => s.id === p.space) ?? (p.folder ? { folder: p.folder, machine: p.machine ?? null, name: p.name ?? "" } : undefined);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    closeOverlay(this.overlayId ?? props()?.overlay);
  }

  submit(cx) {
    if (this.busy || !this.repo) return;
    const selected = this.shown()[this.at];
    if (this.opening && selected && (this.chosen || !this.text.trim())) this.open(selected);
    else this.go(cx);
  }

  go(cx) {
    if (this.busy || !this.repo) return;
    if (props().action === "remove") return this.queueRemoval(cx);
    cx.spawn(async (cx) => this.work(cx));
  }

  queueRemoval(cx) {
    if (!this.repo?.linked) return;
    if (this.processNote && !this.archiveEnabled) {
      this.error = `Set archive_dir in ${archiveConfig()} or choose Discard.`;
      cx.notify();
      return;
    }
    const processNote = this.processNote;
    if (processNote && this.summarizing) {
      this.error = "Wait for the completed work summary to finish before removing this project.";
      cx.notify();
      return;
    }
    const summary = processNote ? this.summary.value() : null;
    if (processNote) {
      if (!this.summaryReady || !summary.trim() || summary.includes("Describe what this worktree accomplished.") || summary.includes("Automatic summary unavailable")) {
        this.error = "Add a completed work summary before removing this worktree.";
        cx.notify();
        return;
      }
      if (/\bnext steps\b|^\s*#{1,6}\s*(?:open questions|to.?dos?|action items|follow.?ups?)\b/im.test(summary)) {
        this.error = "Remove next steps and open questions from the archive summary before closing this worktree.";
        cx.notify();
        return;
      }
    }
    const jobs = shared("zro-worktree.remove-jobs") ?? [];
    if (jobs.some(job => job.repo.top === this.repo.top && job.on === (this.on ?? null))) return this.close();
    setShared("zro-worktree.remove-jobs", [...jobs, {
      id: `${Date.now()}-${Math.random()}`,
      repo: { main: this.repo.main, top: this.repo.top, name: this.repo.name, branch: this.repo.branch },
      on: this.on ?? null, archive: processNote, summary, boardCardId: this.boardCardId ?? null,
      statusSnapshot: this.statusSnapshot, noteSnapshot: this.noteSnapshot,
      noteFile: this.noteFile, noteShared: this.noteShared,
      unpushed: [...this.unpushed], dirty: this.dirty,
    }]);
    this.close();
  }

  async work(cx) {
    if (this.busy || !this.repo) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try { this.error = await this.create(); }
    catch (error) { this.error = String(error); }
    this.busy = false;
    if (!this.error) this.close();
    cx.notify();
  }

  async create() {
    const branch = this.text.trim();
    if (!branch) return "Type a branch name.";
    const path = `${this.root}/${this.repo.name}/${slug(branch)}`;
    this.list = await checkouts(this.repo, this.on);
    const checkout = this.list.find(c => c.branch === branch || c.path === branch);
    if (checkout) {
      if (props()?.cardId) {
        await createNote(checkout.path);
        await moveCardNote(props().cardId, checkout.path);
      }
      this.open(checkout);
      return "";
    }
    const valid = await git(this.repo.main, ["check-ref-format", "--branch", branch], this.on);
    if (!valid.ok) return valid.err || "Enter a valid branch name.";
    const exists = (await git(this.repo.main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], this.on)).ok;
    let add;
    if (exists) add = ["worktree", "add", path, branch];
    else {
      const master = await git(this.repo.main, ["rev-parse", "--verify", "refs/heads/master^{commit}"], this.on);
      if (!master.ok) return "Local master is unavailable. New branches require master.";
      add = ["worktree", "add", "-b", branch, path, master.out];
    }
    const r = await git(this.repo.top, add, this.on, 600_000);
    if (!r.ok) return r.err || "git worktree add failed.";
    const p = props();
    await createNote(path);
    await moveCardNote(p.cardId, path);
    if (p.cardId) setShared("zro-board.worktree-created", { cardId: p.cardId, path, at: Date.now() });
    this.close();
    // Leave spaces unnamed so they follow the checkout folder and nest under the repo.
    run("space.new", { folder: path, machine: this.on ?? "", tab: p.tab, argv: p.argv });
    return "";
  }

  shown() {
    const f = this.text.trim().toLowerCase();
    return (this.list ?? []).filter((c) => !f || `${c.branch ?? ""} ${c.path}`.toLowerCase().includes(f));
  }

  open(c) {
    if (!c) return;
    if (props()?.cardId) setShared("zro-board.worktree-created", { cardId: props().cardId, path: c.path, at: Date.now() });
    this.close();
    const s = spaceOf(c.path, this.list, this.on, spaces(), panes());
    if (s) run("space.select", { id: s.id });
    else run("space.new", { folder: c.path, machine: this.on ?? "" });
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (this.opening) {
      const n = this.shown().length;
      if (e.key === "enter") this.submit(cx);
      else if ((e.key === "down" || e.key === "up") && n) { this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n; this.chosen = true; }
      else return;
      cx.stop_propagation();
      return cx.notify();
    }
    // Removal uses the button so Enter can add a line to the summary.
  }

  renderOpen(t, cx) {
    const r = this.repo;
    const rows = this.shown();
    const all = this.list ?? [];
    const spaceList = spaces();
    const paneList = panes();
    const row = (c, i) => {
      const on = i === this.at;
      const there = spaceOf(c.path, all, this.on, spaceList, paneList);
      return v_flex()
        .id(`wt-${i}`)
        .flex_none()
        .h(44)
        .px(10)
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => this.open(c))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.branch ?? "detached"))
            .when(c.main, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("main checkout")))
            .when(Boolean(there), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child("open")))
            .when(!there && c.at > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.at)))),
        )
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(tilde(c.path, this.userHome ?? "")));
    };
    const count = rows.length === all.length ? `${all.length} checkouts` : `${rows.length}/${all.length} checkouts`;
    return v_flex()
      .id("worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
        .child(h_flex().child(div().flex_1().font_semibold().text_color(t.foreground).child(`Open or create project${r ? ` in ${r.name}` : ""}`)).child(div().text_size(11).text_color(t.dim).child(r ? count : "")))
      .when(r === undefined || (r && this.list === undefined), (el) => el.child(div().text_color(t.muted).child("\u2026")))
      .when(r === null, (el) => el.child(div().text_color(t.muted).child(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "This folder"} is not in a git repository.`)))
      .when(Boolean(r && this.list), (el) =>
        el
          .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground))
          .child(
            div()
              .relative()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .id("wt-list")
                  .size_full()
                  .overflow_y_scroll()
                  .children(rows.map(row))
                  .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child("No matching projects."))),
              )
              .child(Scrollbar.vertical("wt-list").absolute().inset_0()),
          ),
      )
      .when(Boolean(this.error), el => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().text_size(11).text_color(t.muted).child("Existing checkouts open directly. New branches start from master."))
      .child(h_flex().justify_end().gap(10)
        .child(div().text_size(11).text_color(t.dim).child(this.busy ? "Working…" : "↑↓ choose · ↵ open or create · esc close"))
        .child(div().id("worktree-submit").px(10).py(5).rounded(5).bg(t.raised).cursor_pointer()
          .on_click((_e, cx) => this.submit(cx)).child("Open or create")));
  }

  renderRemove(t, cx) {
    const r = this.repo;
    const affected = r?.linked ? spaces().filter(space => {
      if ((space.machine ?? null) !== (this.on ?? null)) return false;
      const at = place(space)?.replace(/\\/g, "/");
      return at && (at === r.top || at.startsWith(`${r.top}/`))
        && !this.removalCheckouts?.some(checkout => checkout.path !== r.top
          && checkout.path.length > r.top.length && (at === checkout.path || at.startsWith(`${checkout.path}/`)));
    }) : [];
    const item = (name, value) => h_flex().gap(10).py(3)
      .child(div().w(92).flex_none().text_color(t.muted).child(name))
      .child(div().flex_1().min_w(0).text_color(t.foreground).child(value));
    const choice = (id, name, detail, selected) => v_flex().id(id).flex_1().min_w(0).p(10).gap(3)
      .rounded(7).border(1).border_color(selected ? t.accent : t.border)
      .bg(selected ? t.selected : t.surface).cursor_pointer().hover(el => el.bg(t.hover))
      .on_click((_event, clickCx) => { this.processNote = id === "worktree-archive"; this.error = ""; clickCx.notify(); })
      .child(div().font_semibold().text_color(t.foreground).child(name))
      .child(div().text_size(11).text_color(t.muted).child(detail));
    return v_flex().id("worktree").track_focus(this.handle)
      .on_key_down((event, keyCx) => this.key(event, keyCx))
      .size_full().p(16).gap(12).bg(t.popover).text_size(13)
      .child(div().font_semibold().text_size(17).text_color(t.foreground)
        .child(`Close project${r?.top ? ` · ${r.top.split("/").pop()}` : ""}`))
      .when(r === undefined, el => el.child(div().text_color(t.muted).child("Checking the project…")))
      .when(r === null, el => el.child(div().text_color(t.blocked).child("This folder is not a Git repository.")))
      .when(r && !r.linked, el => el.child(div().text_color(t.blocked).child("The main checkout cannot be removed as a worktree.")))
      .when(r?.linked, el => el.child(v_flex().p(10).gap(2).rounded(7).bg(t.surface).border(1).border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child("CLOSE PLAN"))
        .child(item("Worktree", r.top))
        .child(item("Branch", r.branch ? `${r.branch} · local only` : "Detached HEAD"))
        .child(item("Spaces", affected.length
          ? `${affected.map(space => space.name).join(", ")} · ${affected.length} space${affected.length === 1 ? "" : "s"} and their terminals`
          : "No matching spaces"))
        .child(item("Project note", this.noteShared ? `${this.noteFile} · shared, kept` : this.noteFile || "Checking…"))
        .when(Boolean(this.boardCardId), row => row.child(item("Board card", "Removed")))))
      .when(r?.linked, el => el.child(h_flex().gap(8)
        .child(choice("worktree-archive", "Archive", "AI summary and source note → configured archive", this.processNote))
        .child(choice("worktree-discard", "Discard", this.noteShared
          ? "Skip archive; keep shared project note" : "Skip archive; move note to local trash", !this.processNote))))
      .when(r?.linked && this.processNote, el => el.child(div().text_size(11).text_color(t.muted)
        .child(this.archiveDirectory ? `Archive location: ${this.archiveDirectory}` : `Archive location not configured · ${archiveConfig()}`)))
      .when(r?.linked && this.dirty, el => el.child(div().text_color(t.blocked).child("Uncommitted worktree changes will be lost.")))
      .when(r?.linked && this.unpushed.length > 0, el => el.child(div().text_color(t.blocked)
        .child(`Submodule commits without a remote: ${this.unpushed.join(", ")}`)))
      .when(r?.linked && this.processNote, el => el.child(v_flex().flex_1().min_h(0).gap(5)
        .child(div().text_size(11).font_semibold().text_color(t.foreground).child("AI archive draft · review or edit"))
        .when(this.summarizing, row => row.child(div().text_size(11).text_color(t.muted).child("Preparing summary…")))
        .child(div().flex_1().min_h(240).bg(t.background).border(1).border_color(t.input).rounded(6)
          .child(Textarea.new(this.summary).size_full()))))
      .when(Boolean(this.error), el => el.child(div().p(9).rounded(6).bg(t.background).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().justify_end().gap(8)
        .child(div().id("worktree-cancel").px(12).py(7).rounded(6).bg(t.raised)
          .text_color(t.foreground).cursor_pointer().on_click(() => this.close()).child("Cancel"))
        .when(r?.linked, el => el.child(div().id("worktree-remove").px(12).py(7).rounded(6)
          .bg(t.blocked).text_color(t.foreground).font_semibold().cursor_pointer()
          .on_click((_event, clickCx) => this.go(clickCx)).child("Confirm close"))));
  }

  render(cx) {
    const t = theme();
    return this.opening ? this.renderOpen(t, cx) : this.renderRemove(t, cx);
  }
}
