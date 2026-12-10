import { appHome, exec, readTextFile, writeTextFile } from "herdr";

const configFile = () => `${appHome()}/data/projects-config.json`;
const legacyConfigFile = () => `${appHome()}/data/zro-board-config.json`;
const cardsDirectory = () => `${appHome()}/mods/projects/data`;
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
  const raw = await readTextFile(configFile()) ?? await readTextFile(legacyConfigFile());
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
  if (!Array.isArray(cards)) throw new Error("Projects cards.json must contain an array.");
  return cards;
}

export async function changeCards(change) {
  const { directory } = await boardConfig();
  await ensureDirectory(directory);
  const file = `${directory}/cards.json`;
  for (let attempt = 0; attempt < 4; attempt++) {
    const previous = await readTextFile(file);
    const cards = previous ? JSON.parse(previous) : [];
    if (!Array.isArray(cards)) throw new Error("Projects cards.json must contain an array.");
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

export function projectNotePath(card) {
  const folder = card.checkout || card.previousCheckouts?.at(-1);
  const name = (folder ? folder.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() : card.id)
    ?.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (!name || name === "." || name === "..") throw new Error("The project needs a name for its note.");
  return `${appHome()}/data/zro-notes/projects/${name}.md`;
}

export async function cardNote(card) {
  return (await readTextFile(projectNotePath(card))) ?? "";
}

export async function trashCardNote(card) {
  if (!/^[-\w]+$/.test(card.id)) throw new Error("Invalid card ID.");
  const source = projectNotePath(card);
  if (await readTextFile(source) == null) return;
  const trash = `${appHome()}/data/zro-notes/projects/.trash`;
  await ensureDirectory(trash);
  const moved = await exec("mv", [source, `${trash}/${card.id}-${Date.now()}.md`]);
  if (moved.code !== 0) throw new Error((moved.stderr || moved.stdout).trim() || "Could not move project note to trash.");
}

export async function saveCardNote(card, text) {
  const file = projectNotePath(card);
  await ensureDirectory(`${appHome()}/data/zro-notes/projects`);
  const previous = await readTextFile(file);
  if (previous === text) return;
  await writeTextFile(file, text, previous);
}
