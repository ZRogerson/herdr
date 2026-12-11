// Project spaces, grouped by machine when more than one is known. Show the
// first terminal's repo and branch as context, without grouping projects by repo.
// Agent state lives below each project. Click to switch, drag to reorder.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { appHome, home, checking, agents, terminals, focused, setAgentOrder, spaces, machines, panes, run, openOverlay, notify, exec, hc, theme, shared, setShared, readTextFile, watchFolder, window, layout } from "herdr";
import { removeWorktree } from "./worktree-removal.js";
import { renderKanbanCard } from "./card.js";
import { renderAgentBar } from "./agent-bar.js";
import { openProjectClose } from "./close.js";
import { columnColors } from "./colors.js";
import { cardFolded, toggleCardFold, attentionAcknowledged, acknowledgeAttention } from "./ui-state.js";
import { createSpaceNote, renameSpaceNote, trashSpaceNote } from "./space-notes.js";
import * as fs from "fs/promises";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const RAIL_CELL = 32;
const newSpace = (machine = "") => run("space.new", { name: "Name Me", folder: machine ? undefined : `${home()}/dev`, machine });
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
const normalized = value => value?.replace(/\\/g, "/").replace(/\/+$/, "");
function projectCard(space, ps, cards) {
  const bySpace = cards.find(card => card.spaceId === space.id
    && (card.machine ?? null) === (space.machine ?? null));
  if (bySpace) return bySpace;
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  const folders = ps.filter(pane => tabs.has(pane.tab) && pane.cwd).map(pane => normalized(pane.cwd));
  if (!folders.length && space.folder) folders.push(normalized(space.folder));
  const on = space.machine ?? null;
  const matches = roots => cards.find(card => (card.machine ?? null) === on && roots(card).some(root => {
    const path = normalized(root);
    return path && folders.some(folder => folder === path || folder.startsWith(`${path}/`));
  }));
  return matches(card => [card.checkout, ...(card.checkouts ?? [])].filter(Boolean))
    ?? matches(card => card.previousCheckouts ?? []);
}
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

// An unsaved live space appears in the board's In progress column.
export const inProgressProject = row => !row.card || row.card.stage === "in_progress";

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.cards = [];
    this.cardsChanged = shared("projects.changed");
    this.cardsLoading = false;
    this.reloadCards(cx);
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait briefly for their Git branch label.
    this.shown = new Set(spaces().map((s) => s.id));
    try { this.spaceNotes = new Map(JSON.parse(localStorage.getItem("projects.space-notes") ?? "[]")); }
    catch { this.spaceNotes = new Map(); }
    this.syncSpaceNotes(cx);
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.agentPressed = null;
    this.agentOver = null;
    try {
      this.agentOrders = JSON.parse(localStorage.getItem("zro.agent.orders") ?? "{}");
      if (!this.agentOrders || typeof this.agentOrders !== "object" || Array.isArray(this.agentOrders)) this.agentOrders = {};
    } catch { this.agentOrders = {}; }
    this.scroll = ScrollHandle.new(); // the list's position: the active space is brought into view through it
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    this.usage = {};
    this.cardWidths = {};
    this.cardHeights = {};
    this.sidebarWidth = 0;
    this.faceFrame = 0;
    this.workingSet = Math.random() < 0.5 ? 0 : 1;
    this.sheenMoving = false;
    const sweep = (cx) => {
      const removing = (shared("zro-worktree.remove-jobs") ?? []).length > 0;
      if (!removing && (checking() || !agents().some(a => a.status === "working"))) return;
      this.sheenMoving = false;
      cx.notify();
      cx.spawn(async cx => {
        await cx.sleep(100);
        this.sheenMoving = true;
        this.sheenEndsAt = Date.now() + 2200;
        cx.notify();
        await cx.sleep(2200);
        cx.notify();
      });
    };
    this.startSheen = sweep;
    sweep(cx);
    cx.timer.every(2600, sweep);
    this.refreshUsage(cx);
    cx.timer.every(15000, cx => this.refreshUsage(cx));
    cx.timer.every(400, cx => this.tickFaces(cx));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  refreshUsage(cx) {
    if (checking() || this.usageBusy) return;
    this.usageBusy = true;
    const list = terminals().filter(k => k.state === "live").map(k => ({
      address: k.address, title: k.title || "", app: k.report?.app || k.app || k.program?.id,
      cwd: k.foreground?.cwd || k.cwd, pid: k.foreground?.pid,
    }));
    // Agent identity is exposed separately from terminal process metadata.
    const apps = new Map(agents().map(a => [a.address, a.app]));
    for (const item of list) item.app = apps.get(item.address) || item.app;
    cx.spawn(async cx => {
      try {
        const r = await exec("python3", [`${appHome()}/mods/projects/usage.py`, JSON.stringify(list), appHome()], { timeout: 10000 });
        this.usage = r.code === 0 ? JSON.parse(r.stdout) : {};
      } catch { this.usage = {}; }
      finally { this.usageBusy = false; cx.notify(); }
    });
  }

  tickFaces(cx) {
    if (!agents().some(agent => agent.status === "working")) return;
    this.faceFrame = (this.faceFrame + 1) % 3;
    if (this.faceFrame === 0) this.workingSet = Math.random() < 0.5 ? 0 : 1;
    cx.notify();
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    this.syncSpaceNotes(cx, sp);
    const cardsChanged = shared("projects.changed");
    if (!this.cardsLoading && cardsChanged && cardsChanged !== this.cardsChanged) {
      this.cardsChanged = cardsChanged;
      this.reloadCards(cx);
    }
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    this.processRemoval(cx);
    const removed = shared("zro-worktree.removed");
    if (removed && removed.at !== this.removedAt) {
      this.removedAt = removed.at;
      const repo = JSON.stringify([removed.on ?? null, `${removed.main}/.git`]);
      for (const [key, git] of Object.entries(this.git)) if (git?.repo === repo) due.add(key);
      cx.notify();
    }
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id))) cx.notify();
  }

  syncSpaceNotes(cx, all = spaces()) {
    if (checking() || this.spaceNotesBusy) return;
    const local = all.filter(space => !space.machine);
    const signature = JSON.stringify(local.map(space => [space.id, space.name, space.folder]));
    if (signature === this.spaceNotesSignature) return;
    this.spaceNotesBusy = true;
    cx.spawn(async cx => {
      try {
        const current = new Set(local.map(space => space.id));
        for (const [id] of this.spaceNotes) if (!current.has(id)) {
          await trashSpaceNote(id);
          this.spaceNotes.delete(id);
        }
        const ps = panes();
        for (const space of local) {
          const folder = place(space, ps);
          if (!folder || !(await fs.stat(folder).catch(() => null))?.isDirectory()) continue;
          const tracked = this.spaceNotes.get(space.id);
          const git = await fs.stat(`${folder.replace(/\/+$/, "")}/.git`).catch(() => null);
          if (!tracked && git) continue;
          await createSpaceNote(space.id, space.name);
          if (tracked) await renameSpaceNote(space.id, tracked, space.name);
          this.spaceNotes.set(space.id, space.name);
        }
        localStorage.setItem("projects.space-notes", JSON.stringify([...this.spaceNotes]));
        this.spaceNotesSignature = signature;
        this.spaceNotesError = null;
      } catch (error) {
        const message = String(error?.message ?? error);
        if (message !== this.spaceNotesError) notify({ title: "Could not update project notes", body: message, level: "error" });
        this.spaceNotesError = message;
      } finally { this.spaceNotesBusy = false; cx.notify(); }
    });
  }

  reloadCards(cx) {
    if (checking() || this.cardsLoading) return;
    this.cardsLoading = true;
    cx.spawn(async cx => {
      try {
        const raw = await readTextFile(`${appHome()}/mods/projects/data/cards.json`);
        const cards = raw ? JSON.parse(raw) : [];
        if (Array.isArray(cards)) {
          this.cards = cards;
          this.syncProjectNames();
        }
      }
      catch { /* Keep the spaces usable if the board store is unavailable. */ }
      this.cardsLoading = false;
      cx.notify();
    });
  }

  syncProjectNames() {
    const ps = panes();
    for (const space of spaces()) {
      const card = projectCard(space, ps, this.cards);
      if (card?.title && card.title !== space.name)
        run("space.rename", { id: space.id, name: card.title });
    }
  }

  processRemoval(cx) {
    if (this.removalBusy) return;
    const job = (shared("zro-worktree.remove-jobs") ?? [])[0];
    if (!job) return;
    this.removalBusy = true;
    this.startSheen?.(cx);
    const key = JSON.stringify([job.on ?? null, job.repo.top]);
    const errors = { ...(shared("zro-worktree.remove-errors") ?? {}) };
    delete errors[key];
    setShared("zro-worktree.remove-errors", errors);
    cx.spawn(async cx => {
      let error, removed = false;
      try { await removeWorktree(job); }
      catch (cause) { error = String(cause?.message ?? cause); removed = Boolean(cause?.removed); }
      setShared("zro-worktree.remove-jobs", (shared("zro-worktree.remove-jobs") ?? []).filter(item => item.id !== job.id));
      if (!error || removed)
        setShared("zro-worktree.removed", { top: job.repo.top, main: job.repo.main, on: job.on,
          boardCardId: job.boardCardId ?? null, at: Date.now() });
      if (error) {
        setShared("zro-worktree.remove-errors", { ...(shared("zro-worktree.remove-errors") ?? {}), [key]: error });
        notify({ title: `Could not remove ${job.repo.branch || job.repo.name}`, body: error, level: "error" });
      } else {
        notify({ title: `Removed project ${job.repo.branch || job.repo.name}` });
      }
      this.removalBusy = false;
      cx.notify();
      this.processRemoval(cx);
    });
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), top, linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w, card) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "zro-menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id, card } } });
  }

  orderedAgents(items, group) {
    const order = this.agentOrders[group] ?? [];
    if (!Array.isArray(order)) return items;
    const ranks = new Map(order.map((address, index) => [address, index]));
    return [...items].sort((a, b) => (ranks.get(a.address) ?? Infinity) - (ranks.get(b.address) ?? Infinity));
  }

  projectAgents(spaceId, allAgents, allTerminals) {
    const members = allAgents.filter(agent => agent.space === spaceId);
    const addresses = new Set(members.map(agent => agent.address));
    const terminalsByAddress = new Map(allTerminals.map(terminal => [terminal.address, terminal]));
    const parentOf = agent => {
      let parent = terminalsByAddress.get(agent.address)?.parent;
      const seen = new Set([agent.address]);
      while (parent && !seen.has(parent)) {
        if (addresses.has(parent)) return parent;
        seen.add(parent);
        parent = terminalsByAddress.get(parent)?.parent;
      }
      return null;
    };
    const children = new Map();
    for (const agent of members) {
      const parent = parentOf(agent);
      const siblings = children.get(parent) ?? [];
      siblings.push(agent);
      children.set(parent, siblings);
    }
    const result = [], seen = new Set();
    const visit = (parent, depth) => {
      const group = { space: spaceId, parent, key: JSON.stringify([spaceId, parent]) };
      for (const agent of this.orderedAgents(children.get(parent) ?? [], group.key)) {
        if (seen.has(agent.address)) continue;
        seen.add(agent.address);
        result.push({ agent, group, depth });
        visit(agent.address, depth + 1);
      }
    };
    visit(null, 0);
    for (const agent of members) if (!seen.has(agent.address)) {
      const group = { space: spaceId, parent: null, key: JSON.stringify([spaceId, null]) };
      seen.add(agent.address);
      result.push({ agent, group, depth: 0 });
    }
    return result;
  }

  moveAgent(group, from, to) {
    const members = agents().filter(a => a.space === group.space);
    const terminalsByAddress = new Map(terminals().map(t => [t.address, t]));
    const sibling = a => {
      let parent = terminalsByAddress.get(a.address)?.parent;
      while (parent && !members.some(m => m.address === parent)) parent = terminalsByAddress.get(parent)?.parent;
      return (parent ?? null) === group.parent;
    };
    const siblings = this.orderedAgents(members.filter(sibling), group.key).map(a => a.address);
    if (!siblings.includes(from) || !siblings.includes(to) || from === to) return;
    siblings.splice(siblings.indexOf(from), 1);
    siblings.splice(siblings.indexOf(to), 0, from);
    this.agentOrders[group.key] = siblings;
    localStorage.setItem("zro.agent.orders", JSON.stringify(this.agentOrders));
  }

  finishSpaceDrag() {
    const from = this.pressed, over = this.over;
    this.pressed = null;
    this.over = null;
    if (!from) return;
    if (over && over !== from) {
      const source = spaces().find(s => s.id === from);
      const target = spaces().find(s => s.id === over);
      if (source && target && (source.machine ?? null) === (target.machine ?? null)) {
        run("space.move", { id: from, index: spaces().findIndex(s => s.id === over) + 1 });
      }
    } else if (over === from) run("space.select", { id: from });
  }

  // One row per project space. The board card owns its project title; Herdr's
  // space name is used for the app UI project and as a fallback.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    return sp.map((w, i) => {
      const g = this.git[where(w, ps)] ?? null;
      const card = projectCard(w, ps, this.cards ?? []);
      const name = card?.title || (g?.linked && !w.named && g.branch !== "(detached)" ? g.branch : w.name);
      return { w: { ...w, name }, i, g, card, tree: null };
    });
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const allRows = this.ordered().filter(inProgressProject);
    const rows = allRows.map((row, i) => ({ ...row, i }));
    const visibleRows = rows;
    const children = new Map();
    this.activeParent = null;
    const navigation = [];
    const draw = (r, index) => {
      if (collapsed) return this.compact(r, t);
      const members = this.projectAgents(r.w.id, agents(), terminals());
      navigation.push(...members.map(({ agent }) => agent.address));
      const saved = r.card;
      const card = {
        ...saved,
        id: saved?.id ?? `space-${r.w.id}`,
        fromSpace: !saved,
        title: r.w.name,
        stage: "in_progress",
        spaceId: r.w.id,
        spaceName: r.w.name,
        spaceStatus: r.w.status,
        spaceActive: r.w.active,
        folder: saved?.folder ?? place(r.w, panes()),
        branch: saved?.branch ?? r.g?.branch ?? r.w.branch,
      };
      const folded = cardFolded(card);
      const attentionCount = members.filter(({ agent }) => agent.status === "blocked"
        || agent.status === "done" || agent.status === "error").length
        || (["blocked", "done"].includes(r.w.status) ? 1 : 0);
      const actions = {
        select: () => run("space.select", { id: r.w.id }),
        rename: () => run("space.rename", { id: r.w.id }),
        edit: () => openOverlay({ mod: "projects", kind: "dialog", width: 620,
          height: 580, props: { view: "editor", card, repos: shared("projects.repos") ?? [] } }),
        close: () => openProjectClose(card),
        fold: () => toggleCardFold(card),
        dragStart: (_event, cx) => {
          this.pressed = r.w.id;
          this.over = r.w.id;
          cx.notify();
        },
      };
      return v_flex().id(`worktree-card-${r.w.id}`).w_full().flex_none()
        .px(8).mt(index > 0 ? 8 : 0)
        .on_mouse_down("right", () => this.menu(r.w, saved))
        .on_mouse_move((_event, cx) => {
          if (!this.pressed) return;
          const source = spaces().find(space => space.id === this.pressed);
          const over = source && (source.machine ?? null) === (r.w.machine ?? null) ? r.w.id : null;
          if (this.over !== over) { this.over = over; cx.notify(); }
        })
        .on_window_mouse_up("left", (_event, cx) => {
          if (this.pressed === r.w.id) { this.finishSpaceDrag(); cx.notify(); }
        })
        .child(renderKanbanCard({ card, host: this,
          compact: this.sidebarWidth < 350,
          colors: columnColors("in_progress", t),
          agentRows: members.map(({ agent, group, depth }) =>
            this.agentRow(agent, t, group, depth)),
          attentionCount, folded, dragging: this.pressed === r.w.id,
          actions,
        }, t));
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set(rows.map(r => r.w.machine).filter(Boolean))].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(38).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(14).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !visibleRows.length) return [loadingRow(null)];
      this.activeAt = visibleRows.findIndex(r => r.w.active || this.activeParent === r.w.id ||
        (children.get(r.w.id) ?? []).some(child => child.w.active));
      const result = visibleRows.map(draw);
      setAgentOrder(navigation);
      return result;
    }
    const machineNames = [null, ...remote];
    const result = machineNames.flatMap((m) => {
      const mine = visibleRows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = false; // Worktree rows must stay visible for every machine.
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(36).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(13).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          // Machine sections stay expanded so no checkout disappears.

        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); newSpace(m ?? ""); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(38).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(14).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => newSpace(m ?? ""))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(13).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(13).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(13).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w.active || this.activeParent === r.w.id ||
        (children.get(r.w.id) ?? []).some(child => child.w.active));
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
    setAgentOrder(navigation);
    return result;
  }

  compact({ w, i, g, tree }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(36)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  agentRow(a, t, group, depth) {
    const customName = (shared("zro.agent.names") ?? {})[a.address];
    const label = customName || a.title || a.name || a.program?.name || a.address;
    const hp = this.usage[a.address]?.hp;
    return div().id(`nested-agent-${a.address}`).min_w(0).ml(depth * 12)
      .cursor_grab()
      .when(this.agentPressed === a.address, el => el.opacity(0.55).cursor_grabbing())
      .on_mouse_down("left", () => {
        this.agentPressed = a.address;
        this.agentOver = a.address;
        this.agentGroup = group;
      })
      .on_mouse_move((_event, cx) => {
        if (this.agentPressed && this.agentGroup?.key === group.key
          && this.agentOver !== a.address) { this.agentOver = a.address; cx.notify(); }
      })
      .on_window_mouse_up("left", (_event, cx) => {
        if (this.agentPressed !== a.address) return;
        const over = this.agentOver;
        this.agentPressed = null;
        this.agentOver = null;
        this.agentGroup = null;
        if (over && over !== a.address) this.moveAgent(group, a.address, over);
        cx.notify();
      })
      .on_mouse_down("right", (_event, cx) => {
        cx.stop_propagation();
        if (!a.dead) openOverlay({ mod: "agent-name-menu", kind: "popup", width: 180,
          height: 48, props: { agentKey: a.address, value: label } });
      })
      .on_click((_event, cx) => {
        cx.stop_propagation();
        if (a.dead) return;
        if (a.pane) run("pane.focus", { pane: a.pane });
        else run("terminal.peek", { terminal: a.address });
      })
      .child(renderAgentBar(this, {
        id: `agent-${a.address}`, label, app: a.app || a.program?.id || "codex",
        status: a.status,
        selected: a.focused, contextUsed: Number.isFinite(hp) ? 100 - hp : null,
        frame: this.faceFrame, workingSet: this.workingSet,
        attentionStopped: attentionAcknowledged(a),
        onAttentionClick: () => acknowledgeAttention(a),
      }, t));
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed);
    // Bring the active space into view when it, or its place in the list, changes; a row already in view stays put.
    const active = sp.find(p => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex().size_full().min_h(0).bg(t.background).text_size(15)
      .on_size_change((size, cx) => {
        if (this.sidebarWidth !== size.width) { this.sidebarWidth = size.width; cx.notify(); }
      })
      .child(h_flex().h(41).pl(16).pr(10).items_center().justify_between().text_size(13.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Projects"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => newSpace()).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .children(list));
  }
}
