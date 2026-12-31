/**
 * social-explainer-model-calls.mjs — how long the article script may take.
 *
 * Dry runs on 17 December 2026:
 * - 50142356111: Codex Luna Max completed calls in 2:12, 3:22, 3:38 and 4:28.
 *   One call reached the broker's 600 s timeout. The article script took 30 min.
 * - 50163636937: the writer hit the 6 min caller deadline (358143 ms logged).
 *   Reserves failed four rounds and the 22 min script cap stopped the article.
 *   The job video completed in 7 min while the writer was running.
 *
 * Codex Luna Max stays first. The absolute deadline (deadlineMs) allows up to
 * 10 min for one call, bounded by the broker's 600 s cap, and up to 32 min
 * across calls. On timeout or exhaustion the free reserves take over.
 * Writing and review can take up to six calls and share a 40 min wall-clock
 * cap. If Codex uses all 32 min, reserves have at most 8 min (40 minus 32)
 * across writing and review. This is a time limit, with no minimum number of reserve calls.
 */

export const MODEL_CALL_LIMITS = Object.freeze({
  codexCallMs: 10 * 60_000,
  codexTotalMs: 32 * 60_000,
  reserveCallMs: 5 * 60_000,
  /** What one request to a reserve provider may take (their own timeouts apply inside the chain walk). */
  reserveRequestMs: 150_000,
  scriptTotalMs: 40 * 60_000,
});

export class ScriptTimeError extends Error {
  constructor(limits = MODEL_CALL_LIMITS) {
    super(`tetto di tempo del copione raggiunto (${Math.round(limits.scriptTotalMs / 60_000)} minuti): nessuna altra chiamata al modello`);
    this.name = 'ScriptTimeError';
  }
}

const TIMEOUT_LIKE = /time(?:d)?[ -]?out|deadline|aborted|hard cap/i;
export const isTimeoutLike = (error) => TIMEOUT_LIKE.test(String(error?.message ?? error));

/**
 * @param {{ callLLM: Function, codexModel: string, codexAllowed?: () => boolean, now?: () => number,
 *   limits?: typeof MODEL_CALL_LIMITS, log?: Function }} deps
 * @returns {((messages: object[], meta?: { slug?: string, round?: number, purpose?: string }) => Promise<string>) & { state: object }}
 */
export function createModelCaller({ callLLM, codexModel, codexAllowed = () => true, now = Date.now, limits = MODEL_CALL_LIMITS, log = () => {} }) {
  const state = { startedAt: null, codexSpentMs: 0, codexOff: false, calls: [] };

  async function ask(messages, meta = {}) {
    state.startedAt ??= now();
    const left = limits.scriptTotalMs - (now() - state.startedAt);
    if (left <= 0) throw new ScriptTimeError(limits);
    const screening = meta.purpose === 'freshness';
    const reviewing = screening || meta.purpose === 'verify';
    const common = {
      temperature: reviewing ? 0 : 0.3,
      maxTokens: reviewing ? 6000 : 3500,
      jsonMode: true,
      maxRetriesPerModel: 1,
    };
    const describe = (ref, ms) => {
      const model = ref.model ?? 'modello sconosciuto';
      state.calls.push({ slug: meta.slug ?? null, round: meta.round ?? 0, purpose: meta.purpose ?? 'write', model, ms });
      log(`🤖 ${meta.slug ?? ''} giro ${meta.round ?? 0}${screening ? ' (attualità)' : reviewing ? ' (revisione del senso)' : meta.purpose === 'patch' ? ' (correzione di poche scene)' : ''}: ${model} (${Math.round(ms / 1000)} s)`);
    };

    // 1) Codex first, inside its per-call and total time
    if (!state.codexOff && codexAllowed() && state.codexSpentMs < limits.codexTotalMs) {
      const cap = Math.min(limits.codexCallMs, limits.codexTotalMs - state.codexSpentMs, left);
      const started = now();
      const modelUsedRef = {};
      try {
        const text = await callLLM(messages, { ...common, modelUsedRef, timeout: cap, deadlineMs: started + cap });
        const spent = now() - started;
        if (String(modelUsedRef.model ?? '').startsWith('codex')) state.codexSpentMs += spent;
        describe(modelUsedRef, spent);
        return text;
      } catch (error) {
        const spent = now() - started;
        state.codexSpentMs += spent;
        if (!isTimeoutLike(error)) throw error; // a real failure of the whole chain: the caller decides
        state.codexOff = true;
        log(`⏱️  Codex oltre il tetto (${Math.round(spent / 1000)} s su ${Math.round(cap / 1000)}): da qui rispondono le riserve del router`);
      }
    }

    // 2) the reserves, each call inside its own time (and the script's)
    const budget = Math.min(limits.reserveCallMs, limits.scriptTotalMs - (now() - state.startedAt));
    if (budget <= 0) throw new ScriptTimeError(limits);
    const started = now();
    const modelUsedRef = {};
    const text = await callLLM(messages, { ...common, modelUsedRef, timeout: limits.reserveRequestMs, excludeModels: [codexModel], deadlineMs: started + budget });
    describe(modelUsedRef, now() - started);
    return text;
  }
  ask.state = state;
  return ask;
}
