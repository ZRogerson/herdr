import * as fs from "fs/promises";
import { appHome, exec, readTextFile, writeTextFile } from "herdr";

const noteFile = id => {
  if (!/^sp[a-z0-9]+$/i.test(id)) throw new Error("Invalid space ID.");
  return `${appHome()}/data/zro-notes/projects/space-${id}.md`;
};

export async function createSpaceNote(id, name) {
  const file = noteFile(id);
  await fs.mkdir(`${appHome()}/data/zro-notes/projects`, { recursive: true });
  if (await readTextFile(file) !== null) return;
  const content = `# ${name}\n\n## Current state\n\n## Completed\n\n## Next steps\n`;
  try { await writeTextFile(file, content, null); }
  catch (error) { if (await readTextFile(file) === null) throw error; }
}

export async function renameSpaceNote(id, previousName, name) {
  if (previousName === name) return;
  const file = noteFile(id);
  const content = await readTextFile(file);
  if (content === null || !content.startsWith(`# ${previousName}\n`)) return;
  await writeTextFile(file, `# ${name}\n${content.slice(previousName.length + 3)}`, content);
}

export async function trashSpaceNote(id) {
  const file = noteFile(id);
  if (await readTextFile(file) === null) return;
  const trash = `${appHome()}/data/zro-notes/projects/.trash`;
  await fs.mkdir(trash, { recursive: true });
  const destination = `${trash}/space-${id}-${Date.now()}.md`;
  const moved = await exec("python3", ["-c", "import os, sys; os.rename(sys.argv[1], sys.argv[2])", file, destination]);
  if (moved.code !== 0) throw new Error((moved.stderr || moved.stdout).trim() || "Could not move the project note to trash.");
}
