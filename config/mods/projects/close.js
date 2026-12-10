import { openOverlay } from "herdr";

export function openProjectClose(card) {
  if (card.checkout) {
    openOverlay({ mod: "zro-worktree", kind: "dialog", width: 620, height: 720,
      props: { folder: card.checkout, machine: card.machine, action: "remove", cardId: card.id } });
    return;
  }
  openOverlay({ mod: "projects", kind: "dialog", width: 520, height: 280,
    props: { view: "editor", deleteCard: card } });
}
