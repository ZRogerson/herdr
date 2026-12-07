// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, image, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { appHome, checking, agents, terminals, focused, setAgentOrder, spaces, machines, panes, run, openOverlay, notify, exec, hc, theme, shared, setShared, watchFolder, window, layout } from "herdr";
import { removeWorktree } from "./worktree-removal.js";

function layerShades(t) {
  return [t.canvas, t.background, t.raised, t.popover];
}
const ACCENT_BORDER = "#008F20";
const SUNKEN_BG = "#070707";
const WORKING_SHEEN_COLOR = "#70ff50";
const WORKING_SHEEN_PEAK_ALPHA = 88;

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
const rowHeight = ({ tree }) => (tree ? 38 : 40);
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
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

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// All 42 transparent portraits in sheet order. Context usage moves from the
// healthy top row to the injured bottom row; working agents use columns 0–7.
// The extra face at the end of the first row is god mode, and the extra face
// at the end of the last row is death.
const DOOM_FACES = [
  [4, 5, 6, 7, 8, 3, 1, 2, 42],
  [11, 12, 14, 15, 16, 13, 9, 10],
  [20, 21, 22, 23, 24, 19, 17, 18],
  [28, 29, 30, 31, 32, 27, 25, 26],
  [36, 37, 38, 39, 40, 35, 33, 34, 41],
];
const DOOM_GOD = DOOM_FACES[0][8];
const DOOM_DEAD = DOOM_FACES[4][8];
const DOOM_IDLE_COLUMN = 1; // Face #2 in each health row.

function nextDoomAnimation() {
  const frames = [1]; // Start on face #2.
  const repeats = 2 + Math.floor(Math.random() * 3);
  for (let i = 0; i < repeats; i++) frames.push(2, 1, 0, 1); // 2, 3, 2, 1, 2, ...
  if (Math.random() < 0.5) {
    const first = Math.random() < 0.5 ? 3 : 4;
    const second = first === 3 ? 4 : 3;
    const switches = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < switches; i++) frames.push(first, second); // 4 and 5
  } else {
    frames.push(5 + Math.floor(Math.random() * 3)); // 6, 7, or 8 once
  }
  return { frames, index: 0, column: DOOM_IDLE_COLUMN };
}

function doomFace(status, hp, column, removing) {
  if (removing) return DOOM_DEAD;
  if (status === "blocked" || status === "done" || status === "error") return DOOM_GOD;
  const used = typeof hp === "number" && Number.isFinite(hp) ? Math.max(0, Math.min(100, 100 - hp)) : 0;
  const row = Math.min(4, Math.floor(used / 20));
  return DOOM_FACES[row][status === "working" ? (column ?? DOOM_IDLE_COLUMN) : DOOM_IDLE_COLUMN];
}

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    this.worktrees = {};
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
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
    this.faceAnimations = {};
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
        const r = await exec("python3", [`${appHome()}/mods/zro-spaces/usage.py`, JSON.stringify(list), appHome()], { timeout: 10000 });
        this.usage = r.code === 0 ? JSON.parse(r.stdout) : {};
      } catch { this.usage = {}; }
      finally { this.usageBusy = false; cx.notify(); }
    });
  }

  tickFaces(cx) {
    const currentAgents = agents();
    const working = new Set(currentAgents.filter(a => a.status === "working").map(a => a.address));
    for (const address of Object.keys(this.faceAnimations)) if (!working.has(address)) delete this.faceAnimations[address];
    if (!working.size) return;
    for (const address of working) {
      let animation = this.faceAnimations[address];
      if (!animation || animation.index >= animation.frames.length) animation = this.faceAnimations[address] = nextDoomAnimation();
      animation.column = animation.frames[animation.index++];
    }
    cx.notify();
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    this.processRemoval(cx);
    const removed = shared("zro-worktree.removed");
    if (removed && removed.at !== this.removedAt) {
      this.removedAt = removed.at;
      const repo = JSON.stringify([removed.on ?? null, `${removed.main}/.git`]);
      this.worktrees[repo] = (this.worktrees[repo] ?? []).filter(c => c.path !== removed.top);
      for (const [key, git] of Object.entries(this.git)) if (git?.repo === repo) due.add(key);
      cx.notify();
    }
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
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
        setShared("zro-worktree.removed", { top: job.repo.top, main: job.repo.main, on: job.on, at: Date.now() });
      if (error) {
        setShared("zro-worktree.remove-errors", { ...(shared("zro-worktree.remove-errors") ?? {}), [key]: error });
        notify({ title: `Could not remove ${job.repo.branch || job.repo.name}`, body: error, level: "error" });
      } else {
        notify({ title: `Removed worktree ${job.repo.branch || job.repo.name}` });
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
      const listing = await exec("git", ["worktree", "list", "--porcelain", "-z"], { cwd, on });
      if (listing.code === 0) {
        this.worktrees[info.repo] = listing.stdout.split("\0\0").flatMap(block => {
          const fields = block.split("\0");
          const path = fields.find(l => l.startsWith("worktree "))?.slice(9);
          if (!path || fields.includes("bare")) return [];
          return [{ path, branch: fields.find(l => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? "(detached)" }];
        });
      }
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

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "zro-menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderedAgents(items, group) {
    const order = this.agentOrders[group] ?? [];
    if (!Array.isArray(order)) return items;
    const ranks = new Map(order.map((address, index) => [address, index]));
    return [...items].sort((a, b) => (ranks.get(a.address) ?? Infinity) - (ranks.get(b.address) ?? Infinity));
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

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => {
      const g = this.git[where(w, ps)] ?? null;
      // Unnamed worktree spaces keep the branch label used before opening.
      const label = g?.linked && !w.named && g.branch !== "(detached)" ? g.branch : w.name;
      return { w: { ...w, name: label }, i, g };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, parent: r.w.id, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    // Unopened checkouts are display-only rows: do not create terminals or reorder
    // core spaces until the user opens one. Deduplicate against resolved checkout roots.
    const result = [];
    const added = new Set();
    for (const r of out) {
      result.push(r);
      if (!r.g || added.has(r.g.repo)) continue;
      added.add(r.g.repo);
      const known = list.filter(k => k.g?.repo === r.g.repo);
      for (const c of this.worktrees[r.g.repo] ?? []) {
        if (known.some(k => k.g.top === c.path) || sp.some(w =>
          (w.machine ?? null) === (r.w.machine ?? null) && place(w, ps) === c.path)) continue;
        result.push({ unopened: true, checkout: c, parent: r.w.id, tree: true,
          w: { id: `checkout:${r.g.repo}:${c.path}`, name: c.branch, machine: r.w.machine, active: false } });
      }
    }
    return result;
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const [, , spaceBg, worktreeBg] = layerShades(t);
    const allRows = this.ordered();
    const removing = new Set((shared("zro-worktree.remove-jobs") ?? []).map(job => JSON.stringify([job.on ?? null, job.repo.top])));
    const removeErrors = shared("zro-worktree.remove-errors") ?? {};
    const foldState = shared("zro.spaces.folded") ?? {};
    this.childCounts = new Map();
    for (const r of allRows) if (r.parent) this.childCounts.set(r.parent, (this.childCounts.get(r.parent) ?? 0) + 1);
    const rows = allRows.filter(r => !r.parent || !foldState[r.parent]);
    const children = new Map();
    if (!collapsed) for (const r of rows) if (r.parent) {
      const siblings = children.get(r.parent) ?? [];
      siblings.push(r);
      children.set(r.parent, siblings);
    }
    const visibleRows = collapsed ? rows : rows.filter(r => !r.parent);
    const topLevelCounts = new Map();
    for (const r of visibleRows) {
      const machine = r.w.machine ?? null;
      topLevelCounts.set(machine, (topLevelCounts.get(machine) ?? 0) + 1);
    }
    this.activeParent = allRows.find(r => r.w.active && r.parent && foldState[r.parent])?.parent ?? null;
    const allAgents = agents();
    const allTerminals = terminals();
    const navigation = [];
    const draw = (r, index) => {
      const path = r.unopened ? r.checkout.path : r.g?.top;
      const key = JSON.stringify([r.w.machine ?? null, path]);
      const removingRow = removing.has(key);
      const removeError = removeErrors[key];
      if (r.unopened) return div().id(r.w.id).relative().overflow_hidden().flex_none().mt(index > 0 ? 16 : 0).ml(collapsed ? 0 : 8).mr(collapsed ? 0 : 8).px(8).h(38)
        .rounded(5).bg(worktreeBg).border_1().border_color(t.border).text_color(t.muted)
        .cursor_pointer().hover(el => el.border_color(t.input))
        .on_size_change((size, cx) => {
          this.worktreeSizes ??= {};
          const old = this.worktreeSizes[r.w.id];
          if (old?.width !== size.width || old?.height !== size.height) {
            this.worktreeSizes[r.w.id] = size;
            cx.notify();
          }
        })
        .tooltip(removeError || r.checkout.path).on_click(() => {
          const existing = spaces().find(w => (w.machine ?? null) === (r.w.machine ?? null)
            && place(w, panes()) === r.checkout.path);
          if (existing) run("space.select", { id: existing.id });
          else run("space.new", { folder: r.checkout.path, machine: r.w.machine ?? "" });
        }).on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({ mod: "zro-menu", kind: "popup", width: 230, height: 120,
            props: { tab: "checkout", target: { folder: r.checkout.path, machine: r.w.machine ?? null, name: r.w.name } } });
        }).when(removingRow && this.worktreeSizes?.[r.w.id], el => el.child(this.worktreeRemovalSheen(r.w.id)))
          .child(h_flex().h_full().w_full().items_center().gap(8)
          .child(div().flex_1().min_w(0).truncate().child(collapsed ? "↗" : r.w.name))
          .when(removingRow, el => el.child(div().text_color(t.ansi1).child("Removing…")))
          .when(Boolean(removeError), el => el.child(div().text_color(t.blocked).child("Removal failed"))));

      const members = allAgents.filter(a => a.space === r.w.id);
      const memberIds = new Set(members.map(a => a.address));
      const terminalById = new Map(allTerminals.map(a => [a.address, a]));
      const nested = a => {
        let parent = terminalById.get(a.address)?.parent;
        const visited = new Set([a.address]);
        while (parent && !visited.has(parent)) {
          if (memberIds.has(parent)) return true;
          visited.add(parent);
          parent = terminalById.get(parent)?.parent;
        }
        return false;
      };
      const rows = [];
      const visit = (a, depth, parent = null, siblingCount = 1, visited = new Set()) => {
        if (visited.has(a.address)) return;
        visited.add(a.address);
        if (memberIds.has(a.address)) navigation.push(a.address);
        const group = { space: r.w.id, parent, key: JSON.stringify([r.w.id, parent]) };
        rows.push(this.agentRow(a, t, collapsed, 16 + depth * 14, removingRow, group, siblingCount > 1));
        const children = allTerminals.filter(k => k.parent === a.address && k.state === "live")
          .map(child => allAgents.find(k => k.address === child.address) ?? child);
        for (const child of this.orderedAgents(children, JSON.stringify([r.w.id, a.address]))) {
          visit(child, depth + 1, a.address, children.length, visited);
        }
      };
      const folded = !collapsed && Boolean((shared("zro.spaces.folded") ?? {})[r.w.id]);
      if (!folded) {
        const roots = this.orderedAgents(members.filter(a => !nested(a)), JSON.stringify([r.w.id, null]));
        roots.forEach(a => visit(a, 0, null, roots.length));
      }
      const worktree = Boolean(r.parent);
      const childRows = children.get(r.w.id) ?? [];
      const hasSpaceSiblings = worktree
        ? (children.get(r.parent) ?? []).filter(child => !child.unopened).length > 1
        : (topLevelCounts.get(r.w.machine ?? null) ?? 0) > 1;
      return v_flex().id(`worktree-card-${r.w.id}`).relative().flex_none().mt(index > 0 ? 16 : 0)
        .on_size_change((size, cx) => {
          this.worktreeSizes ??= {};
          const old = this.worktreeSizes[r.w.id];
          if (old?.width !== size.width || old?.height !== size.height) {
            this.worktreeSizes[r.w.id] = size;
            cx.notify();
          }
        })
        .when(!collapsed, el => el.ml(worktree ? 8 : 0).mr(8).rounded(8).overflow_hidden()
          .bg(worktree ? worktreeBg : spaceBg).border_1()
          .border_color(r.w.active || this.activeParent === r.w.id ? ACCENT_BORDER : t.border)
          .when(!r.w.active, card => card.hover(hovered => hovered.border_color(t.input)))
          .pb(rows.length || childRows.length ? 16 : 0))
        .when(!collapsed && (r.w.active || this.activeParent === r.w.id) && this.worktreeSizes?.[r.w.id], el =>
          el.child(this.worktreeBackground(r.w.id, t, worktree ? worktreeBg : spaceBg)))
        .when(!collapsed && removingRow && this.worktreeSizes?.[r.w.id], el =>
          el.child(this.worktreeRemovalSheen(r.w.id)))
        .child(collapsed ? this.compact(r, t) : this.row(r, t, hasSpaceSiblings)).children(rows)
        .children(childRows.map((child, i) => draw(child, i)));
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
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
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(38).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(14).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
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

  worktreeBackground(id, t, background) {
    const { width: w, height: h } = this.worktreeSizes[id];
    const r = Math.min(8, w / 2, h / 2);
    const x = `${100 * r / w}%`, right = `${100 * (1 - r / w)}%`;
    const y = `${100 * r / h}%`, bottom = `${100 * (1 - r / h)}%`;
    const path = PathBuilder.fill().move_to(x, "0%").line_to(right, "0%")
      .curve_to("100%", y, "100%", "0%").line_to("100%", bottom)
      .curve_to(right, "100%", "100%", "100%").line_to(x, "100%")
      .curve_to("0%", bottom, "0%", "100%").line_to("0%", y)
      .curve_to(x, "0%", "0%", "0%").close().build();
    return globalThis.window.paint_path(path,
      Background.linear_gradient(90, Background.stop(t.selected, 0), Background.stop(background, 0.3)))
      .absolute().top(0).left(0).size_full();
  }

  worktreeRemovalSheen(id) {
    const { width = 300, height = 38 } = this.worktreeSizes[id] ?? {};
    const slant = height * Math.tan(Math.PI / 6);
    const sweepWidth = 96 + slant;
    const sheen = div().id(`removing-sheen-${id}`).absolute().top(0).w(sweepWidth).h_full()
      .left(this.sheenMoving ? width : -sweepWidth)
      .transition("left", { duration: this.sheenMoving ? 2200 : 0, easing: "linear" });
    for (let i = 0; i < 48; i++) {
      const alpha = Math.round(88 * Math.pow(Math.sin(Math.PI * (i + 0.5) / 48), 2));
      const path = PathBuilder.fill().move_to(i * 2, 0).line_to((i + 1) * 2, 0)
        .line_to((i + 1) * 2 + slant, height).line_to(i * 2 + slant, height).close().build();
      sheen.child(globalThis.window.paint_path(path, `#ff5b5b${alpha.toString(16).padStart(2, "0")}`)
        .absolute().top(0).left(0).size_full());
    }
    return sheen;
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const same = (a) => a.toLowerCase() === name.toLowerCase();
    const repoName = (value) => value.toLowerCase().replace(/(?:[-_\s]+repo)$/, "").replace(/[^a-z0-9]/g, "");
    const branch = tree || same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || repoName(g.name) === repoName(name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(tree ? 12 : 13.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t, hasSiblings) {
    const [, , spaceBg, worktreeBg] = layerShades(t);
    const on = w.active || this.activeParent === w.id;
    const folded = Boolean((shared("zro.spaces.folded") ?? {})[w.id]);
    const childCount = this.childCounts?.get(w.id) ?? 0;
    const foldable = childCount > 0 || agents().some(a => a.space === w.id);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const removing = (shared("zro-worktree.remove-jobs") ?? []).some(job =>
      job.repo.top === g?.top && (job.on ?? null) === (w.machine ?? null));
    const removalError = (shared("zro-worktree.remove-errors") ?? {})[JSON.stringify([w.machine ?? null, g?.top])];
    const button = (id, icon, tip, action) => div().id(id).size(24).flex_none().flex()
      .items_center().justify_center().rounded(5).cursor_pointer().text_color(t.dim)
      .hover(el => el.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); })
      .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.pressed = null; this.over = null; })
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13));
    const close = (cx) => {
      if (g?.linked) {
        openOverlay({ mod: "zro-worktree", kind: "dialog", width: 620, height: 600,
          props: { space: w.id, action: "remove" } });
        return;
      }
      if (g) return run("space.close", { id: w.id });
      const folder = place(w, panes());
      if (!folder) return run("space.close", { id: w.id });
      cx.spawn(async () => {
        try {
          const [top, common] = await both(
            exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on: w.machine }),
            exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on: w.machine }),
          );
          if (top.code === 0 && common.code === 0 && common.stdout.trim() !== `${top.stdout.trim()}/.git`)
            openOverlay({ mod: "zro-worktree", kind: "dialog", width: 620, height: 600,
              props: { space: w.id, action: "remove" } });
          else if ((top.code === 0 && common.code === 0) || /not a git repository/i.test(top.stderr))
            run("space.close", { id: w.id });
          else notify({ title: "Could not check whether this space is a worktree", level: "error" });
        } catch { notify({ title: "Could not check whether this space is a worktree", level: "error" }); }
      });
    };
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .cursor_grab()
      .when(this.pressed === w.id, el => el.cursor_grabbing())
      .when(!on, el => el.bg(tree ? worktreeBg : spaceBg))
      .when(Boolean(tree), el => el.rounded(5))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_window_mouse_move((e, cx) => {
        if (this.pressed === w.id && e.pressed_button !== "left") {
          this.pressed = null; this.over = null; cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.pressed === w.id) { this.finishSpaceDrag(); cx.notify(); }
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(hasSiblings, el => el.child(svg("mods/zro-spaces/drag-handle.svg").size(14).flex_none()
            .text_color(t.dim).cursor_grab().tooltip("Drag to reorder space")))
          .when(!tree, el => el.child(h_flex().size(18).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(12.5).font_bold().text_color("#ffffff").child([...w.name][0]?.toUpperCase() ?? "?")))
          .when(foldable, el => el.child(div().id(`space-fold-${w.id}`).size(18).flex_none()
            .flex().items_center().justify_center().rounded(4).cursor_pointer()
            .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
            .tooltip(`${folded ? "Expand" : "Collapse"} ${childCount ? "worktrees and agents" : "agents"}`)
            .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); })
            .on_mouse_up("left", (_e, cx) => { cx.stop_propagation(); this.pressed = null; this.over = null; })
            .on_click((_e, cx) => {
              cx.stop_propagation();
              const state = { ...(shared("zro.spaces.folded") ?? {}) };
              if (state[w.id]) delete state[w.id]; else state[w.id] = true;
              setShared("zro.spaces.folded", state);
              cx.notify();
            })
            .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_size(tree ? 18 : 20)
            .text_color(t.foreground)
            .on_mouse_down("left", (e, cx) => {
              if (e.click_count !== 2) return;
              cx.stop_propagation();
              this.pressed = null; this.over = null;
              run("space.rename", { id: w.id });
            }).child(w.name))
          .when(folded && childCount > 0, el => el.child(div().flex_none().text_size(12).text_color(t.dim).child(String(childCount))))
          .when(removing, el => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child("Removing…")))
          .when(Boolean(removalError), el => el.child(div().flex_none().text_size(11).text_color(t.blocked)
            .tooltip(removalError).child("Removal failed")))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(Boolean(g), el => el.child(button(`space-new-worktree-${w.id}`, "plus", "Open or create worktree", () =>
            openOverlay({ mod: "zro-worktree", kind: "dialog", width: 560, height: 480,
              props: { space: w.id, action: "open" } }))))
          .child(button(`space-close-${w.id}`, "x", g?.linked ? "Remove worktree" : "Close space", close)),
      );
  }

  compact({ w, i }, t) {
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

  workingSheen(address) {
    const height = this.cardHeights?.[address] ?? 76;
    const slant = height * Math.tan(Math.PI / 6);
    const width = 96 + slant;
    const sheen = div().id(`working-sheen-${address}`).absolute().top(0).w(width).h_full()
      .left(this.sheenMoving ? (this.cardWidths?.[address] ?? 300) : -width)
      .transition("left", { duration: this.sheenMoving ? 2200 : 0, easing: "linear" });
    for (let i = 0; i < 48; i++) {
      const alpha = Math.round(WORKING_SHEEN_PEAK_ALPHA * Math.pow(Math.sin(Math.PI * (i + 0.5) / 48), 2));
      const path = PathBuilder.fill().move_to(i * 2, 0).line_to((i + 1) * 2, 0)
        .line_to((i + 1) * 2 + slant, height).line_to(i * 2 + slant, height).close().build();
      sheen.child(globalThis.window.paint_path(path, `${WORKING_SHEEN_COLOR}${alpha.toString(16).padStart(2, "0")}`)
        .absolute().top(0).left(0).size_full());
    }
    return sheen;
  }

  measureCard(address, size, cx) {
    this.cardWidths ??= {};
    this.cardHeights ??= {};
    if (this.cardWidths[address] !== size.width || this.cardHeights[address] !== size.height) {
      this.cardWidths[address] = size.width;
      this.cardHeights[address] = size.height;
      cx.notify();
    }
  }

  displayedAgentStatus(address, actual, now = Date.now()) {
    this.cardStatuses ??= {};
    const previous = this.cardStatuses[address];
    const needsAttention = actual === "done" || actual === "blocked";
    const finishingSheen = previous === "working" && needsAttention
      && this.sheenMoving && now < (this.sheenEndsAt ?? 0);
    const displayed = finishingSheen ? "working" : actual;
    this.cardStatuses[address] = displayed;
    return displayed;
  }

  attentionBackground(address, visible) {
    return div().id(`attention-background-${address}`).absolute().top(0).size_full()
      .left(visible ? 0 : (this.cardWidths?.[address] ?? 300) * 0.3)
      .opacity(visible ? 1 : 0)
      .transition("left", { duration: visible ? 650 : 0, easing: "ease-out" })
      .transition("opacity", { duration: visible ? 650 : 0, easing: "ease-out" })
      .when(visible, el => el.child(globalThis.window.paint_path(
        PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%")
          .line_to("100%", "100%").line_to("0%", "100%").close().build(),
        Background.linear_gradient(60, Background.stop("#333333", 0.7),
          Background.stop(`${WORKING_SHEEN_COLOR}${WORKING_SHEEN_PEAK_ALPHA.toString(16).padStart(2, "0")}`, 1))
      ).absolute().top(0).left(0).size_full()));
  }

  draggableAgent(card, a, group, t, activate) {
    const pressed = this.agentPressed;
    return card
      .cursor_grab()
      .when(pressed?.address === a.address, el => el.cursor_grabbing())
      .when(pressed?.address === a.address && this.agentOver !== a.address, el => el.opacity(0.5))
      .when(pressed && pressed.group.key === group.key && this.agentOver === a.address && pressed.address !== a.address,
        el => el.child(div().absolute().left(0).right(0).top(0).h(2).bg(t.accent)))
      .on_mouse_down("left", () => {
        this.agentPressed = { address: a.address, group };
        this.agentOver = a.address;
      })
      .on_mouse_move((_e, cx) => {
        const over = this.agentPressed?.group.key === group.key ? a.address : null;
        if (this.agentPressed && this.agentOver !== over) { this.agentOver = over; cx.notify(); }
      })
      .on_window_mouse_move((e, cx) => {
        if (this.agentPressed?.address === a.address && e.pressed_button !== "left") {
          this.agentPressed = null; this.agentOver = null; cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.agentPressed?.address !== a.address) return;
        const over = this.agentOver;
        this.agentPressed = null;
        this.agentOver = null;
        if (over && over !== a.address) this.moveAgent(group, a.address, over);
        else if (over === a.address) activate();
        cx.notify();
      });
  }

  agentRow(a, t, collapsed, indent, removing, group, hasSiblings) {
    const status = this.displayedAgentStatus(a.address, a.status === "error" ? "blocked" : a.status);
    const color = t[status] ?? t.dim;
    const attention = status === "done" || status === "blocked";
    const showGradient = attention;
    const name = a.program?.name || a.template || "Agent";
    const detail = (a.title || a.name || "").replace(/^\[ [!.] \] /, "").trim();
    const agentKey = a.address;
    const customName = (shared("zro.agent.names") ?? {})[agentKey];
    const label = customName || (detail && detail !== name && detail !== a.address ? detail : (a.name || a.address));
    const renameMenu = (_e, cx) => {
      cx.stop_propagation();
      openOverlay({ mod: "agent-name-menu", kind: "popup", width: 180, height: 48,
        props: { agentKey, value: customName || label } });
    };
    const selection = focused();
    const on = a.focused || (selection?.terminal ?? selection?.agent) === a.address;
    const activate = () => a.pane ? run("pane.focus", { pane: a.pane }) : run("terminal.peek", { terminal: a.address });
    const data = this.usage[a.address];
    const face = doomFace(a.status, data?.hp, this.faceAnimations[a.address]?.column, removing);
    const row = h_flex().h(38).flex_none().px(collapsed ? 0 : 8).gap(7).items_center()
      .when(collapsed, el => el.justify_center());
    if (!collapsed && hasSiblings) row.child(svg("mods/zro-spaces/drag-handle.svg").size(14).flex_none()
      .text_color(t.dim).cursor_grab().tooltip("Drag to reorder agent"));
    row.child(div().w(30).h(34).flex_none().flex().items_center().justify_center()
      .child(image(`mods/zro-spaces/doomguy-faces/${face}.png`).w(28).h(34)));
    if (!collapsed) row.child(div().flex_1().min_w(0).truncate().text_size(16)
      .text_color(on ? t.foreground : t.muted).child(label));
    if (!collapsed && status !== "working" && !attention) row.child(div().size(6).flex_none().rounded(3).when(status === "idle", el => el.border(1).border_color(color)).when(status !== "idle", el => el.bg(color)));
    if (collapsed) return this.draggableAgent(div().id(`nested-agent-${a.address}`).relative().overflow_hidden().rounded(4).pt(4).pb(4)
      .border(on ? 2 : 1).border_color(on ? ACCENT_BORDER : t.border).bg(SUNKEN_BG)
      .on_size_change((size, cx) => this.measureCard(a.address, size, cx))
      .when(!showGradient, el => el.hover(el => el.border_color(t.input))).on_mouse_down("right", renameMenu)
      .child(this.attentionBackground(a.address, showGradient))
      .when(status === "working", el => el.child(this.workingSheen(a.address)))
      .child(row.relative())
      .when(hasSiblings, el => el.child(svg("mods/zro-spaces/drag-handle.svg").size(9).absolute().left(2).top(2)
        .text_color(t.dim).cursor_grab().tooltip("Drag to reorder agent"))), a, group, t, activate);
    const known = typeof data?.hp === "number" && Number.isFinite(data.hp);
    const used = known ? Math.max(0, Math.min(100, 100 - data.hp)) : 0;
    const old = known && Date.now() / 1000 - data.updatedAt > 300;
    const description = known ? `Context used: ${Math.round(used)}%${old ? " · last reported value" : ""}` : "Context usage unavailable";
    return this.draggableAgent(v_flex().id(`nested-agent-${a.address}`).relative().overflow_hidden().flex_none().ml(indent).mr(8).mt(8).pt(4)
      .rounded(5).border(on ? 2 : 1).border_color(on ? ACCENT_BORDER : t.border).bg(SUNKEN_BG)
      .when(!showGradient, el => el.hover(el => el.border_color(t.input)))
      .tooltip(`${name} · ${label} — ${status || "unknown"}`).on_mouse_down("right", renameMenu)
      .child(this.attentionBackground(a.address, showGradient))
      .on_size_change((size, cx) => this.measureCard(a.address, size, cx))
      .when(status === "working", el => el.child(this.workingSheen(a.address)))
      .child(row.relative())
      .child(v_flex().relative().px(8).pb(6)
        .child(div().id(`context-${a.address}`).w_full().h(5).rounded(3).bg(t.border).overflow_hidden().tooltip(description)
          .when(known, el => el.child(div().h_full().w(`${used}%`).rounded(3).bg(t.accent))))), a, group, t, activate);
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
      .child(h_flex().h(41).pl(16).pr(10).items_center().justify_between().text_size(13.5).text_color(t.dim)
        .when(collapsed, el => el.pl(0).pr(0).justify_center())
        .when(!collapsed, el => el.child("Spaces"))
        .child(div().id("space-new").size(26).flex_none().flex().items_center().justify_center().rounded(6).hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click(() => run("space.new")).child(svg("mods/workspace-chrome/plus.svg").size(14))))
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 8).pb(14).overflow_y_scrollbar().mode("always").track_scroll(this.scroll)
        // A block above (another mod's) growing, or the window resizing, shrinks this list and can push the active space out.
        .on_size_change((_size, cx) => { if (this.activeAt >= 0) { this.scroll.scroll_to_item(this.activeAt); cx.notify(); } })
        .children(list));
  }
}
