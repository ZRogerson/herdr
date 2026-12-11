import * as fs from "fs/promises";
import * as path from "path";
import { appHome, readTextFile, writeTextFile } from "herdr";

export const projectsDirectory = () => `${appHome()}/data/zro-notes/projects`;
const previousProjectsDirectory = () => `${appHome()}/mods/zro-notes/projects`;

export function projectName(folder) {
  return path.basename(folder.replace(/\\/g, "/").replace(/\/+$/, ""));
}

export function projectNotePath(folder) {
  const name = projectName(folder).normalize("NFC")
    .replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (!name || name === "." || name === "..") throw new Error("The project folder needs a name.");
  return `${projectsDirectory()}/${name}.md`;
}

export function spaceNotePath(id) {
  if (!/^sp[a-z0-9]+$/i.test(id)) throw new Error("Invalid space ID.");
  return `${projectsDirectory()}/space-${id}.md`;
}

export async function createSpaceNote(id, name) {
  const file = spaceNotePath(id);
  await fs.mkdir(projectsDirectory(), { recursive: true });
  if (await readTextFile(file) !== null) return file;
  const content = `# ${name}\n\n## Current state\n\n## Completed\n\n## Next steps\n`;
  try { await writeTextFile(file, content, null); }
  catch (error) { if (await readTextFile(file) === null) throw error; }
  return file;
}

function previousProjectNotePath(folder) {
  return projectNotePath(folder).replace(projectsDirectory(), previousProjectsDirectory());
}

// Old notes were stored by worktree path. Read them once when creating the
// project note; leave the originals in place as a recovery copy.
export function legacyNotePath(worktree) {
  const normalized = worktree.replace(/\\/g, "/").replace(/\/+$/, "").normalize("NFC");
  let hash = 0xcbf29ce484222325n;
  for (const char of normalized)
    hash = BigInt.asIntN(64, (hash ^ BigInt(char.codePointAt(0))) * 0x100000001b3n);
  const name = normalized.split("/").pop().replace(/[^\p{L}\p{N}._-]/gu, "-").slice(0, 64) || "worktree";
  return `${appHome()}/data/worktree-notes/${name}-${hash.toString(16).padStart(16, "0")}.md`;
}

export async function createProjectNote(folder) {
  const file = projectNotePath(folder);
  await fs.mkdir(projectsDirectory(), { recursive: true });
  if (await readTextFile(file) !== null) return file;
  const previousProjectNote = await readTextFile(previousProjectNotePath(folder));
  if (previousProjectNote !== null) {
    try { await writeTextFile(file, previousProjectNote, null); }
    catch (error) { if (await readTextFile(file) === null) throw error; }
    return file;
  }
  const previous = [];
  const direct = (await readTextFile(legacyNotePath(folder)))?.trim();
  if (direct) previous.push(direct);
  let children = [];
  try { children = await fs.readdir(folder, { withFileTypes: true }); } catch {}
  for (const child of children) {
    if (!child.isDirectory()) continue;
    const root = path.join(folder, child.name);
    try { if (!(await fs.stat(path.join(root, ".git"))).isFile()) continue; } catch { continue; }
    const old = ((await readTextFile(projectNotePath(root))) || (await readTextFile(previousProjectNotePath(root))) || (await readTextFile(legacyNotePath(root))))?.trim();
    if (old) previous.push(`## ${child.name}\n\n${old}`);
  }
  const content = previous.length
    ? `# ${projectName(folder)}\n\n${previous.join("\n\n")}\n`
    : `# ${projectName(folder)}\n\n## Current state\n\n## Completed\n\n## Next steps\n`;
  try { await writeTextFile(file, content, null); }
  catch (error) { if (await readTextFile(file) === null) throw error; }
  return file;
}
