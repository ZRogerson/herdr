import { shared, setShared } from "herdr";

const FOLDS = "projects.card-folded";
const ACKNOWLEDGED = "projects.agent-attention-acknowledged";

export function cardFolded(card) {
  const folds = shared(FOLDS) ?? {};
  if (Object.prototype.hasOwnProperty.call(folds, card.id)) return Boolean(folds[card.id]);
  return Boolean(card.spaceId && (shared("zro.spaces.folded") ?? {})[card.spaceId]);
}

export function toggleCardFold(card) {
  setShared(FOLDS, { ...(shared(FOLDS) ?? {}), [card.id]: !cardFolded(card) });
}

const attentionEvent = agent => `${agent.status}:${agent.since ?? "unknown"}:${agent.seq ?? ""}`;

export function attentionAcknowledged(agent) {
  return (shared(ACKNOWLEDGED) ?? {})[agent.address] === attentionEvent(agent);
}

export function acknowledgeAttention(agent) {
  setShared(ACKNOWLEDGED, {
    ...(shared(ACKNOWLEDGED) ?? {}), [agent.address]: attentionEvent(agent),
  });
}
