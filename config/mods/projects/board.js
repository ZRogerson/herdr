import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents, appHome, checking, exec, home, openOverlay, panes, run,
  setShared, shared, settings, spaces, terminals, theme,
} from "herdr";
import { renderKanbanColumn } from "./column.js";
import { renderKanbanCard } from "./card.js";
import { renderAgentBar } from "./agent-bar.js";
import { openProjectClose } from "./close.js";
import { columnColors } from "./colors.js";
import { cardFolded, toggleCardFold, attentionAcknowledged, acknowledgeAttention } from "./ui-state.js";
import { boardConfig, changeCards, loadCards } from "./store.js";

const STAGES = ["backlog", "in_progress", "review", "done"];
const COLLAPSED_HEIGHT = 90;
const DEFAULT_PEEK_HEIGHT = 320;
const sizeForPosition = (position, peekHeight) => position === "open"
  ? { weight: 3 } : { px: position === "peek" ? peekHeight : COLLAPSED_HEIGHT };
const needsAttention = status => status === "blocked" || status === "error" || status === "done";
const errorText = error => String(error?.message ?? error);
const normalized = value => value?.replace(/\\/g, "/").replace(/\/+$/, "");
const inside = (point, bounds) => bounds && point.x >= bounds.x && point.x < bounds.x + bounds.width
  && point.y >= bounds.y && point.y < bounds.y + bounds.height;
const location = (space, allPanes) => {
  const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
  return allPanes.find(pane => tabs.has(pane.tab) && pane.cwd)?.cwd || space.folder;
};

// Link saved projects to their live spaces, then include spaces without a saved project.
function projectCards(cards, liveSpaces, allPanes) {
  const claimed = new Set();
  const linked = cards.map(card => {
    const space = liveSpaces.find(space => {
      if (claimed.has(space.id) || (space.machine ?? null) !== (card.machine ?? null)) return false;
      if (card.spaceId === space.id) return true;
      const target = card.checkout || (card.spaceId ? card.folder : null);
      if (!target) return false;
      const folders = allPanes.filter(pane => (space.tabs ?? []).some(tab => tab.id === pane.tab) && pane.cwd)
        .map(pane => pane.cwd);
      if (!folders.length) folders.push(space.folder);
      return folders.some(folder => normalized(folder) === normalized(target)
        || normalized(folder)?.startsWith(`${normalized(target)}/`));
    });
    if (space) claimed.add(space.id);
    return space ? { ...card, title: card.checkout || card.repo ? card.title : space.name,
      spaceId: space.id, spaceName: space.name, spaceStatus: space.status,
      spaceActive: space.active } : card;
  });
  return [...linked, ...liveSpaces.filter(space => !claimed.has(space.id)).map(space => ({
    id: `space-${space.id}`, spaceId: space.id, spaceName: space.name,
    spaceStatus: space.status, spaceActive: space.active, title: space.name,
    branch: space.branch, folder: location(space, allPanes),
    machine: space.machine ?? null, stage: "in_progress", fromSpace: true,
  }))];
}

export function hiddenAgentAttentionCount(card, allAgents) {
  if (!card.spaceId) return 0;
  const count = allAgents.filter(agent => agent.space === card.spaceId
    && needsAttention(agent.status)).length;
  return count || (needsAttention(card.spaceStatus) ? 1 : 0);
}

export function cardNeedsAttention(card, allAgents) {
  return Boolean(card.pr?.attention || hiddenAgentAttentionCount(card, allAgents));
}

export function observedAgents(seen, current) {
  const live = new Set(current.map(agent => agent.address));
  for (const agent of current) seen.set(agent.address, agent);
  const departed = [];
  for (const [address, agent] of seen) {
    if (live.has(address)) continue;
    const last = agent.dead ? agent : { ...agent, status: "dead", dead: true, since: Date.now() };
    seen.set(address, last);
    departed.push(last);
  }
  return [...current, ...departed];
}

export function sortCardsByRecentActivity(cards, allAgents) {
  const activityBySpace = new Map();
  for (const agent of allAgents) {
    if (!agent.space) continue;
    const previous = activityBySpace.get(agent.space) ?? { at: 0, seq: 0 };
    activityBySpace.set(agent.space, {
      at: Math.max(previous.at, Number.isFinite(agent.since) ? agent.since : 0),
      seq: Math.max(previous.seq, Number.isFinite(agent.seq) ? agent.seq : 0),
    });
  }
  return cards.map((card, index) => ({ card, index,
    at: Math.max(Number.isFinite(card.updatedAt) ? card.updatedAt : 0,
      activityBySpace.get(card.spaceId)?.at ?? 0),
    seq: activityBySpace.get(card.spaceId)?.seq ?? 0,
  })).sort((a, b) => b.at - a.at || b.seq - a.seq || a.index - b.index)
    .map(item => item.card);
}

export default class Projects extends View {
  init(_props, cx) {
    this.cards = [];
    this.cardWidths = {};
    this.cardHeights = {};
    this.draggedCard = null;
    this.dragOver = null;
    this.dragPointer = null;
    this.columnBounds = {};
    this.usage = {};
    this.position = localStorage.getItem("projects.position")
      || localStorage.getItem("kanban-spaces.position") || "peek";
    if (!["collapsed", "peek", "open"].includes(this.position)) this.position = "peek";
    const savedHeight = Number(localStorage.getItem("projects.peek-height"));
    this.peekHeight = Number.isFinite(savedHeight) && savedHeight >= 80 && savedHeight <= 1200
      ? savedHeight : DEFAULT_PEEK_HEIGHT;
    this.panelHeight = this.position === "peek" ? this.peekHeight
      : this.position === "collapsed" ? COLLAPSED_HEIGHT : 0;
    this.panelWidth = 0;
    this.restoringHeight = true;
    this.changedAt = shared("projects.changed");
    this.createdAt = shared("projects.worktree-created")?.at ?? null;
    this.removedAt = shared("zro-worktree.removed")?.at ?? null;
    this.repos = [];
    this.polling = false;
    this.lastPrChecks = new Map();
    this.seenAgents = new Map();
    this.faceFrame = 0;
    this.workingSet = Math.random() < 0.5 ? 0 : 1;
    this.sheenMoving = false;
    if (checking()) return;
    run("layout.resize", { id: "projects", ...sizeForPosition(this.position, this.peekHeight) });
    cx.spawn(async cx => {
      await cx.sleep(250);
      if (!this.restoringHeight) return;
      this.restoringHeight = false;
      if (this.pendingHeight) this.panelHeight = this.pendingHeight;
      cx.notify();
    });
    this.reload(cx);
    this.discoverRepos(cx);
    this.refreshUsage(cx);
    cx.timer.every(5000, cx => this.tick(cx));
    cx.timer.every(300000, cx => this.discoverRepos(cx));
    cx.timer.every(15000, cx => this.refreshUsage(cx));
    cx.timer.every(400, cx => {
      this.faceFrame = (this.faceFrame + 1) % 3;
      if (this.faceFrame === 0) this.workingSet = Math.random() < 0.5 ? 0 : 1;
      if (this.position !== "collapsed") cx.notify();
    });
    cx.timer.every(2600, cx => {
      this.sheenMoving = false;
      if (this.position !== "collapsed") cx.notify();
      cx.spawn(async cx => {
        await cx.sleep(100);
        this.sheenMoving = true;
        if (this.position !== "collapsed") cx.notify();
      });
    });
  }

  reload(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      try { this.cards = await loadCards(); this.message = ""; this.pollPrs(cx); }
      catch (error) { this.message = String(error?.message ?? error); }
      finally { this.loading = false; cx.notify(); }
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
          const folder = location(space, all);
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
        if (JSON.stringify(shared("projects.repos")) !== JSON.stringify(this.repos))
          setShared("projects.repos", this.repos);
        if (worktrees.size) {
          let changed = false;
          this.cards = await changeCards(cards => {
            changed = false;
            // A newly started idea may reach repo discovery before the board's
            // creation event. Attach its checkout before importing spaces.
            const created = shared("projects.worktree-created");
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
          if (changed) setShared("projects.changed", Date.now());
          if (changed) this.pollPrs(cx);
        }
      } catch (error) {
        this.message = errorText(error);
        cx.notify();
      } finally { this.discovering = false; }
    });
  }

  tick(cx) {
    const changed = shared("projects.changed");
    if (changed && changed !== this.changedAt) { this.changedAt = changed; this.reload(cx); }
    const created = shared("projects.worktree-created");
    if (created?.at && created.at !== this.createdAt) {
      this.createdAt = created.at;
      this.change(created.cardId, card => ["idea", "backlog"].includes(card.stage) && !card.checkout
        ? { ...card, stage: "in_progress", checkout: created.path, updatedAt: Date.now() }
        : card, cx);
    }
    const removed = shared("zro-worktree.removed");
    if (removed?.at && removed.at !== this.removedAt) {
      this.removedAt = removed.at;
      this.removeCheckoutCard(removed, cx);
    }
    this.pollPrs(cx);
  }

  removeCheckoutCard(removed, cx) {
    cx.spawn(async cx => {
      try {
        this.cards = await changeCards(cards => cards.filter(card =>
          card.id !== removed.boardCardId && !((card.machine ?? null) === (removed.on ?? null)
            && normalized(card.checkout) === normalized(removed.top))));
        setShared("projects.changed", Date.now());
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
          && Date.now() - Math.max(card.pr?.checkedAt ?? 0,
            this.lastPrChecks.get(card.id) ?? 0) >= githubPollMs).slice(0, 10);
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
          this.lastPrChecks.set(card.id, pr.checkedAt);
          const nextStage = pr.number && (pr.state === "OPEN" || pr.state === "MERGED") ? "review" : card.stage;
          const fields = ["number", "url", "state", "isDraft", "reviewDecision", "mergedAt", "mergeable", "attention", "detail"];
          const changed = nextStage !== card.stage || fields.some(field => card.pr?.[field] !== pr[field]);
          if (changed) this.cards = await changeCards(cards => cards.map(item => item.id === card.id ? {
            ...item, pr, stage: nextStage,
          } : item));
          else this.cards = this.cards.map(item => item.id === card.id ? { ...item, pr } : item);
          if (changed) {
            setShared("projects.changed", Date.now());
            cx.notify();
          }
        }
      } catch (error) { this.message = errorText(error); cx.notify(); }
      this.polling = false;
    });
  }

  refreshUsage(cx) {
    if (this.usageBusy) return;
    this.usageBusy = true;
    const current = terminals().filter(terminal => terminal.state === "live").map(terminal => ({
      address: terminal.address, title: terminal.title || "",
      app: terminal.report?.app || terminal.app || terminal.program?.id,
      cwd: terminal.foreground?.cwd || terminal.cwd, pid: terminal.foreground?.pid,
    }));
    const apps = new Map(agents().map(agent => [agent.address, agent.app]));
    for (const terminal of current) terminal.app = apps.get(terminal.address) || terminal.app;
    cx.spawn(async cx => {
      try {
        const result = await exec("python3", [
          `${appHome()}/mods/projects/usage.py`, JSON.stringify(current), appHome(),
        ], { timeout: 10000 });
        this.usage = result.code === 0 ? JSON.parse(result.stdout) : {};
      } catch { this.usage = {}; }
      finally {
        this.usageBusy = false;
        if (this.position !== "collapsed") cx.notify();
      }
    });
  }

  setPosition(position, cx) {
    this.position = position;
    localStorage.setItem("projects.position", position);
    run("layout.resize", { id: "projects", ...sizeForPosition(position, this.peekHeight) });
    cx.notify();
  }

  measure(size, cx) {
    const width = Math.round(size.width / (settings().zoom || 1));
    const height = Math.round(size.height / (settings().zoom || 1));
    if (width && width !== this.panelWidth) this.panelWidth = width;
    if (this.restoringHeight) {
      if (height !== this.panelHeight) { this.pendingHeight = height; return; }
      this.restoringHeight = false;
    }
    if (!height || height === this.panelHeight) return;
    this.panelHeight = height;
    if (this.position === "peek" && height >= 80 && height <= 1200) {
      this.peekHeight = height;
      localStorage.setItem("projects.peek-height", String(height));
    }
    cx.notify();
  }

  change(id, update, cx) {
    cx.spawn(async cx => {
      try {
        const source = projectCards(this.cards, spaces(), panes()).find(card => card.id === id);
        this.cards = await changeCards(cards => cards.some(card => card.id === id)
          ? cards.map(card => card.id === id ? update(card) : card)
          : source ? [...cards, update({ ...source, fromSpace: undefined })] : cards);
        setShared("projects.changed", Date.now());
        this.message = "";
      } catch (error) { this.message = String(error?.message ?? error); }
      cx.notify();
    });
  }

  startCardDrag(card, _event, cx) {
    this.draggedCard = card;
    this.dragOver = null;
    this.dragPointer = null;
    cx.stop_propagation();
    cx.notify();
  }

  trackColumn(stage, event, cx) {
    this.columnBounds[stage] = event.bounds;
    if (!this.draggedCard || event.pressed_button !== "left") return;
    const over = inside(event.position, event.bounds) ? stage : null;
    if (over && this.dragOver !== over) {
      this.dragOver = over;
      cx.notify();
    } else if (!over && this.dragOver === stage) {
      this.dragOver = null;
      cx.notify();
    }
  }

  finishCardDrag(point, cx) {
    const card = this.draggedCard;
    const stage = STAGES.find(stage => inside(point, this.columnBounds[stage]));
    this.draggedCard = null;
    this.dragOver = null;
    this.dragPointer = null;
    if (card && stage && stage !== (card.stage === "idea" ? "backlog" : card.stage)) {
      this.change(card.id, current => ({ ...current, stage, updatedAt: Date.now() }), cx);
    }
    cx.notify();
  }

  edit(card) {
    openOverlay({ mod: "projects", kind: "dialog", width: 620, height: 580,
      props: { view: "editor", card, repos: shared("projects.repos") ?? [] } });
  }

  selectCheckout(card, cx) {
    const { checkout, machine } = card;
    const allPanes = panes();
    const space = spaces().find(space => (space.machine ?? null) === (machine ?? null)
      && (() => {
        const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
        const folders = allPanes.filter(pane => tabs.has(pane.tab) && pane.cwd).map(pane => pane.cwd);
        if (!folders.length) folders.push(space.folder);
        return folders.some(folder => normalized(folder) === normalized(checkout)
          || normalized(folder)?.startsWith(`${normalized(checkout)}/`));
      })());
    if (space) run("space.select", { id: space.id });
    else cx.spawn(async () => {
      try {
        const result = await exec("test", ["-d", checkout], { on: machine ?? null, timeout: 10000 });
        if (result.code === 0) run("space.new", { folder: checkout, machine: machine ?? "" });
        else {
          this.message = `Checkout no longer exists for ${card.title}.`;
          cx.notify();
        }
      } catch (error) {
        this.message = errorText(error);
        cx.notify();
      }
    });
  }

  select(card, cx) {
    if (card.spaceId) run("space.select", { id: card.spaceId });
    else if (card.checkout) this.selectCheckout(card, cx);
  }

  start(card, cx) {
    if (card.spaceId && !card.checkout) {
      this.change(card.id, current => ({ ...current, stage: "in_progress", updatedAt: Date.now() }), cx);
      run("space.select", { id: card.spaceId });
    } else openOverlay({ mod: "zro-worktree", kind: "dialog", width: 560, height: 480,
      props: { folder: card.repo, machine: card.machine, branch: card.branch,
        cardId: card.id, action: "new" } });
  }

  renderAgent(agent, compact, t) {
    const customName = (shared("zro.agent.names") ?? {})[agent.address];
    const label = customName || agent.title || agent.name || agent.program?.name || agent.address;
    const hp = this.usage[agent.address]?.hp;
    return div().w_full().on_click((_event, cx) => {
      cx.stop_propagation();
      if (agent.dead) return;
      if (agent.pane) run("pane.focus", { pane: agent.pane });
      else run("terminal.peek", { terminal: agent.address });
    }).child(renderAgentBar(this, {
      id: `agent-${agent.address}`, label, app: agent.app || agent.program?.id || "codex",
      status: agent.status,
      selected: agent.focused, contextUsed: Number.isFinite(hp) ? 100 - hp : null,
      frame: this.faceFrame, workingSet: this.workingSet, compact,
      attentionStopped: attentionAcknowledged(agent),
      onAttentionClick: () => acknowledgeAttention(agent),
    }, t));
  }

  renderCard(card, colors, cardCompact, agentCompact, allAgents, t) {
    const members = card.spaceId ? allAgents.filter(agent => agent.space === card.spaceId && !agent.dead) : [];
    const agentRows = members.map(agent => this.renderAgent(agent, agentCompact, t));
    const attentionCount = hiddenAgentAttentionCount(card, allAgents);
    return renderKanbanCard({
      card, colors, host: this, compact: cardCompact, agentRows, attentionCount,
      dragging: this.draggedCard?.id === card.id,
      folded: cardFolded(card),
      actions: {
        select: card.checkout || card.spaceId ? cx => this.select(card, cx) : null,
        edit: () => this.edit(card),
        rename: card.spaceId ? () => run("space.rename", { id: card.spaceId }) : null,
        start: cx => this.start(card, cx),
        close: () => openProjectClose(card),
        fold: () => toggleCardFold(card),
        dragStart: (event, cx) => this.startCardDrag(card, event, cx),
      },
    }, t);
  }

  renderColumn(stage, cards, allAgents, cardCompact, agentCompact, t) {
    const stageCards = cards.filter(card => (card.stage === "idea" ? "backlog" : card.stage) === stage);
    const collapsed = this.position === "collapsed";
    return renderKanbanColumn({
      stage, id: stage, minWidth: 230, horizontal: true,
      collapsed, cardCount: stageCards.length,
      attentionCount: collapsed ? stageCards.filter(card => cardNeedsAttention(card, allAgents)).length : 0,
      over: this.dragOver === stage,
      onDragMove: (event, cx) => this.trackColumn(stage, event, cx),
      cards: collapsed ? [] : colors => stageCards.map(card => this.renderCard(
        card, colors, cardCompact, agentCompact, allAgents, t)),
      onNew: () => run("space.new", { name: "Name Me", folder: `${home()}/dev`, machine: "" }),
    }, t);
  }

  renderDragGhost(allAgents, cardCompact, agentCompact, t) {
    const card = this.draggedCard;
    if (!card || !this.dragPointer) return null;
    const width = Math.max(180, Math.min(this.cardWidths[card.id] ?? 260, 340));
    const x = Math.max(0, Math.min(this.dragPointer.x + 12, this.panelWidth - width));
    const y = Math.max(0, this.dragPointer.y + 12);
    const members = card.spaceId ? allAgents.filter(agent => agent.space === card.spaceId && !agent.dead) : [];
    const agentRows = members.map(agent => {
      const name = (shared("zro.agent.names") ?? {})[agent.address]
        || agent.title || agent.name || agent.program?.name || agent.address;
      const hp = this.usage[agent.address]?.hp;
      return renderAgentBar(this, {
        id: `drag-preview-${agent.address}`, label: name,
        app: agent.app || agent.program?.id || "codex",
        status: agent.status,
        contextUsed: Number.isFinite(hp) ? 100 - hp : null,
        frame: this.faceFrame, workingSet: this.workingSet, compact: agentCompact,
        attentionStopped: attentionAcknowledged(agent),
        onAttentionClick: () => {},
      }, t);
    });
    return div().id("projects-drag-ghost").absolute().left(x).top(y).w(width)
      .opacity(0.82).child(renderKanbanCard({
        card: { ...card, id: `drag-preview-${card.id}` },
        colors: columnColors(card.stage === "idea" ? "backlog" : card.stage, t),
        compact: cardCompact, agentRows, folded: cardFolded(card),
        attentionCount: hiddenAgentAttentionCount(card, allAgents),
      }, t));
  }

  render() {
    const t = theme();
    const allAgents = observedAgents(this.seenAgents, agents());
    const cards = sortCardsByRecentActivity(projectCards(this.cards, spaces(), panes()), allAgents);
    const cardCompact = this.position === "collapsed"
      || (this.panelWidth - 48) / STAGES.length < 300;
    const agentCompact = this.position === "collapsed";
    const compactControls = this.panelWidth < 220;
    const columns = STAGES.map(stage => this.renderColumn(
      stage, cards, allAgents, cardCompact, agentCompact, t));
    const root = v_flex().id("projects-root").relative().size_full().bg(t.background)
      .border_t(1).border_color(t.border)
      .on_size_change((size, cx) => this.measure(size, cx))
      .on_window_mouse_move((event, cx) => {
        if (!this.draggedCard) return;
        if (event.pressed_button !== "left") {
          this.finishCardDrag({ x: -1, y: -1 }, cx);
          return;
        }
        const zoom = settings().zoom || 1;
        this.dragPointer = { x: event.local_position.x / zoom, y: event.local_position.y / zoom };
        cx.notify();
      })
      .on_window_mouse_up("left", (event, cx) => {
        if (this.draggedCard) this.finishCardDrag(event.position, cx);
      })
      .child(h_flex().flex_none().items_center().px(8).py(6).gap(5)
        .border_b(1).border_color(t.border)
        .child(div().size(7).flex_none().rounded_full().bg(t.accent))
        .child(div().flex_1().min_w(0).truncate().font_semibold().text_size(12)
          .text_color(t.foreground).child("Projects"))
        .when(!compactControls, el => el.child(div().px(5).py(2).rounded(4)
          .bg(t.raised).text_size(9).text_color(t.muted).child(String(cards.length))))
        .child(h_flex().flex_none().gap(3).children(["collapsed", "peek", "open"].map(position => {
          const label = position === "collapsed" ? "Collapse" : position === "peek" ? "Peek" : "Open";
          return div().id(`projects-${position}`).flex_none().h(20)
            .when(compactControls, el => el.w(20))
            .when(!compactControls, el => el.px(6))
            .flex().items_center().justify_center().rounded(4)
            .bg(this.position === position ? t.selected : t.raised)
            .text_size(8).font_semibold()
            .text_color(this.position === position ? t.accent : t.muted)
            .tooltip(label).cursor_pointer()
            .hover(el => el.bg(t.hover).text_color(t.foreground))
            .on_click((_event, cx) => this.setPosition(position, cx))
            .child(compactControls ? label[0] : label);
        }))))
      .when(Boolean(this.message), el => el.child(div().px(9).py(5).text_size(10)
        .text_color(t.blocked).child(this.message)));
    root.child(h_flex().flex_1().min_w(0).min_h(0).overflow_x_scrollbar()
      .p(8).gap(8).children(columns));
    const ghost = this.renderDragGhost(allAgents, cardCompact, agentCompact, t);
    if (ghost) root.child(ghost);
    return root;
  }
}
