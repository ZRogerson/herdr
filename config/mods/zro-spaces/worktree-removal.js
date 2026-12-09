// Runs confirmed worktree removals from the layout-owned Spaces mod, so closing
// the confirmation dialog does not cancel the Git operation.
import { appHome, exec, panes, readTextFile, run, spaces } from "herdr";
import * as fs from "fs/promises";

const archiveHook = () => `${appHome()}/mods/zro-notes/archive.py`;
const git = async (cwd, args, on, timeout) => {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
};
const required = async (cwd, args, on, timeout) => {
  const r = await git(cwd, args, on, timeout);
  if (!r.ok) throw new Error(r.err || `git ${args[0]} failed`);
  return r.out;
};

async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out;
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue;
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok)
      await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
  }
  return out;
}
async function submodules(top, on) {
  const gitDir = await required(top, ["rev-parse", "--absolute-git-dir"], on);
  const mods = await modules(gitDir, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await required(gitDir, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (local) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

const inside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
function matchingSpaces(top, on, checkouts) {
  const ps = panes();
  return spaces().filter(space => {
    if ((space.machine ?? null) !== (on ?? null)) return false;
    const tabs = new Set((space.tabs ?? []).map(tab => tab.id));
    const at = (ps.find(p => tabs.has(p.tab) && p.cwd)?.cwd || space.folder)?.replace(/\\/g, "/");
    return at && inside(at, top) && !checkouts.some(path => path !== top && path.length > top.length && inside(at, path));
  });
}

export async function removeWorktree(job) {
  const { repo, on, archive, summary, statusSnapshot, noteSnapshot, unpushed, dirty } = job;
  const noteFile = job.noteFile || `${appHome()}/data/zro-notes/projects/${repo.top.split("/").pop()}.md`;
  const branch = await git(repo.top, ["symbolic-ref", "--quiet", "--short", "HEAD"], on);
  if (!branch.ok && branch.err) throw new Error(branch.err);
  const currentBranch = branch.ok ? branch.out : null;
  if (currentBranch !== repo.branch) throw new Error("The checkout branch changed since review. Review it again before removing.");
  const status = await required(repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], on);
  const { mods, unpushed: nowUnpushed } = await submodules(repo.top, on);
  if (status !== statusSnapshot || nowUnpushed.some(name => !unpushed.includes(name)))
    throw new Error("The worktree changed since review. Review its changes and try again.");
  if (((await readTextFile(noteFile))?.trim() ?? "") !== noteSnapshot)
    throw new Error("The Herdr note changed since review. Review it and try again.");
  if (archive) {
    if (!summary?.trim() || summary.includes("Describe what this worktree accomplished."))
      throw new Error("Add a completed work summary before removing this worktree.");
    const result = await exec("python3", [archiveHook(), "archive", JSON.stringify({ repo, summary,
      note_path: noteFile, note_snapshot: noteSnapshot, retain_note: Boolean(job.noteShared) })], { timeout: 30000 });
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "Could not archive completed work.");
  }
  const checkoutList = await required(repo.main, ["worktree", "list", "--porcelain", "-z"], on);
  const paths = checkoutList.split("\0\0").map(block => block.split("\0").find(line => line.startsWith("worktree "))?.slice(9)).filter(Boolean);
  const matching = matchingSpaces(repo.top, on, paths);
  await required(repo.main, ["worktree", "remove", ...(dirty || status || mods.length ? ["--force"] : []), repo.top], on, 600_000);
  try {
    for (const space of matching) run("space.close", { id: space.id, confirmed: true });
    if (currentBranch) {
      const deleted = await git(repo.main, ["branch", "-D", "--", currentBranch], on);
      if (!deleted.ok) throw new Error(`Worktree removed, but local branch ${currentBranch} could not be deleted: ${deleted.err || "git branch failed"}`);
    }
    if (!job.noteShared && await readTextFile(noteFile) !== null) {
      const trash = `${appHome()}/data/zro-notes/projects/.trash`;
      await fs.mkdir(trash, { recursive: true });
      const destination = `${trash}/${noteFile.split("/").pop().replace(/\.md$/, "")}-${Date.now()}.md`;
      const moved = await exec("python3", ["-c", "import os, sys; os.rename(sys.argv[1], sys.argv[2])", noteFile, destination]);
      if (moved.code !== 0) throw new Error((moved.stderr || moved.stdout).trim() || "Could not move the project note to trash.");
    }
  } catch (error) {
    error.removed = true;
    throw error;
  }
}
