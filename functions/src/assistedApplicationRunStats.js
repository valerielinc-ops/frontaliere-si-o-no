/**
 * The compact cost of one runner phase, `runStats {phase, ms, inputTokens, outputTokens, provider}`.
 *
 * The runner (scripts/assisted-application/agent.mjs) puts it on the event it already sends; the flow keeps the last
 * few next to the transition that event causes (assistedApplicationAutomation.js handleRunnerEvent), so the owner's
 * send statistics sum them without another write or another read. Tokens are stored only when the provider
 * reports them: the Codex broker returns the parsed answer alone, so for now a phase is its milliseconds.
 */

export const RUN_STATS_PHASES = Object.freeze(['draft', 'submit']);
export const RUN_STATS_KEPT = 12;
const MAX_MS = 6 * 60 * 60 * 1000;
const MAX_TOKENS = 50_000_000;

function count(value, max) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.min(Math.round(number), max) : null;
}

/** A run's stats as the server keeps them, or null when there is nothing trustworthy to keep. */
export function sanitizeRunStats(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const phase = String(raw.phase || '');
  const ms = count(raw.ms, MAX_MS);
  if (!RUN_STATS_PHASES.includes(phase) || ms === null) return null;
  const inputTokens = count(raw.inputTokens, MAX_TOKENS);
  const outputTokens = count(raw.outputTokens, MAX_TOKENS);
  const provider = String(raw.provider || '').replace(/[^a-z0-9._-]/gi, '').slice(0, 24);
  return {
    phase,
    ms,
    ...(inputTokens !== null && outputTokens !== null ? { inputTokens, outputTokens } : {}),
    ...(provider ? { provider } : {}),
  };
}

/** The flow's `runStats` after one more phase: the last RUN_STATS_KEPT, oldest dropped. */
export function appendRunStats(flow, raw) {
  const stat = sanitizeRunStats(raw);
  if (!stat) return null;
  const previous = Array.isArray(flow?.runStats) ? flow.runStats : [];
  return [...previous, stat].slice(-RUN_STATS_KEPT);
}

/** Total milliseconds and tokens of the phases a flow recorded. */
export function totalRunStats(flow) {
  const phases = (Array.isArray(flow?.runStats) ? flow.runStats : []).map(sanitizeRunStats).filter(Boolean);
  const withTokens = phases.filter((stat) => stat.inputTokens !== undefined);
  return {
    phases: phases.length,
    ms: phases.reduce((sum, stat) => sum + stat.ms, 0),
    inputTokens: withTokens.reduce((sum, stat) => sum + stat.inputTokens, 0),
    outputTokens: withTokens.reduce((sum, stat) => sum + stat.outputTokens, 0),
    tokenPhases: withTokens.length,
  };
}
