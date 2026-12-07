import * as fs from "fs/promises";
import { appHome, readTextFile, writeTextFile } from "herdr";

const directory = () => `${appHome()}/data/worktree-notes`;

export function notePath(worktree) {
  const path = worktree.replace(/\\/g, "/").replace(/\/+$/, "").normalize("NFC");
  let hash = 0xcbf29ce484222325n;
  for (const char of path) {
    hash = BigInt.asIntN(64, (hash ^ BigInt(char.codePointAt(0))) * 0x100000001b3n);
  }
  const name = path.split("/").pop().replace(/[^\p{L}\p{N}._-]/gu, "-").slice(0, 64) || "worktree";
  return `${directory()}/${name}-${hash.toString(16).padStart(16, "0")}.md`;
}

export async function createNote(worktree) {
  const path = notePath(worktree);
  await fs.mkdir(directory(), { recursive: true });
  if (await readTextFile(path) !== null) return;
  try { await writeTextFile(path, "", null); }
  catch (error) { if (await readTextFile(path) === null) throw error; }
}

export async function deleteNote(worktree) {
  try { await fs.unlink(notePath(worktree)); }
  catch (error) { if (error?.code !== "ENOENT") throw error; }
}
