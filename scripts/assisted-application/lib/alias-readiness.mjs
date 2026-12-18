export function aliasPropagationWait(order, flow, mode, {
  nowMs = Date.now(),
  minutes = process.env.ASSISTED_APPLICATION_ALIAS_READY_MINUTES,
} = {}) {
  const alias = order.candidateAlias;
  if (alias?.active !== true || !Number.isSafeInteger(alias.ruleCreatedAt) || alias.ruleCreatedAt <= 0) return null;
  const configuredMs = Number(minutes) * 60_000;
  const windowMs = Number.isSafeInteger(configuredMs) && configuredMs > 0 ? configuredMs : 15 * 60_000;
  const readyAt = alias.ruleCreatedAt + windowMs;
  if (readyAt <= nowMs) return null;
  return { type: 'alias_propagating', mode, readyAt, dispatchRequestedAt: Number(flow.dispatch?.requestedAt) || 0 };
}
