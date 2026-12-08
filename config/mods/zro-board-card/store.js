import { appHome, exec, readTextFile, writeTextFile } from "herdr";

const configFile = () => `${appHome()}/data/zro-board-config.json`;
const cardsDirectory = () => `${appHome()}/mods/zro-board/data`;
async function ensureDirectory(directory) {
  try {
    const made = await exec("mkdir", ["-p", directory]);
    if (made.code === 0) return;
  } catch { /* Windows may not have a mkdir executable. */ }
  const made = await exec("powershell.exe", ["-NoProfile", "-Command",
    "New-Item -ItemType Directory -Force -LiteralPath $args[0] | Out-Null", directory]);
  if (made.code !== 0) throw new Error((made.stderr || made.stdout).trim() || `Could not create ${directory}`);
}

export async function boardConfig() {
  const raw = await readTextFile(configFile());
  const saved = raw ? JSON.parse(raw) : {};
  const minutes = Number(saved.github_poll_minutes ?? 10);
  return {
    directory: cardsDirectory(),
    githubPollMs: Math.max(5, Math.min(60, Number.isFinite(minutes) ? minutes : 5)) * 60_000,
  };
}

export async function loadCards() {
  const { directory } = await boardConfig();
  const raw = await readTextFile(`${directory}/cards.json`);
  const cards = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(cards)) throw new Error("Kanban cards.json must contain an array.");
  return cards;
}

export async function changeCards(change) {
  const { directory } = await boardConfig();
  await ensureDirectory(directory);
  const file = `${directory}/cards.json`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const previous = await readTextFile(file);
    const cards = previous ? JSON.parse(previous) : [];
    if (!Array.isArray(cards)) throw new Error("Kanban cards.json must contain an array.");
    const next = change(cards);
    const serialized = JSON.stringify(next, null, 2) + "\n";
    if (serialized === previous) return next;
    try {
      await writeTextFile(file, serialized, previous);
      return next;
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

export async function cardNote(id) {
  const { directory } = await boardConfig();
  return (await readTextFile(`${directory}/notes/${id}.md`)) ?? "";
}

export async function trashCardNote(id) {
  if (!/^[-\w]+$/.test(id)) throw new Error("Invalid card ID.");
  const { directory } = await boardConfig();
  const source = `${directory}/notes/${id}.md`;
  if (await readTextFile(source) == null) return;
  const trash = `${directory}/notes/.trash`;
  await ensureDirectory(trash);
  const moved = await exec("mv", [source, `${trash}/${id}-${Date.now()}.md`]);
  if (moved.code !== 0) throw new Error((moved.stderr || moved.stdout).trim() || "Could not move idea note to trash.");
}

export async function saveCardNote(id, text) {
  const { directory } = await boardConfig();
  await ensureDirectory(`${directory}/notes`);
  const file = `${directory}/notes/${id}.md`;
  const previous = await readTextFile(file);
  if (previous === text) return;
  await writeTextFile(file, text, previous);
}
